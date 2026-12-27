import { describe, expect, it } from 'vitest';
import { CampaignEntrySchema } from '@assistant/contracts';
import {
  countSkipped,
  initialMapping,
  normalizePhone,
  previewRows,
  report,
  type Mapping,
} from '../src/campaigns/mapping.js';
import type { Sheet } from '../src/campaigns/spreadsheet.js';

const headers = [
  'Name',
  'Mobile No.',
  'Message text',
  'WhatsApp opt-in',
  'Order ID',
];
const defaults = initialMapping(headers);
const first = [
  'Asha',
  '+1 (415) 555-0101',
  'Your order is here.',
  'yes',
  '00041',
];
const second = ['Jay', '14155550102', 'Your order has shipped.', '1', '00042'];
const template = {
  name: 'order_update',
  language: 'en_US',
  body: 'Hello {{1}}, order {{2}} is ready.',
};
function preview(
  data: string[][],
  options: Partial<Mapping> = {},
  excluded: number[] = [],
) {
  const sheet: Sheet = {
    name: 'Orders',
    headers,
    rows: data.map((cells, i) => ({ row: 3 + i * 2, cells })),
  };
  const rows = previewRows(
    sheet,
    { ...defaults, ...options },
    new Set(excluded),
  );
  for (const row of rows) {
    if (row.problem) expect(row.entry).toBeUndefined();
    else expect(CampaignEntrySchema.parse(row.entry)).toEqual(row.entry);
  }
  return rows;
}

describe('campaign column mapping and destinations', () => {
  it('keeps Web text literal and skips cells that cannot be verified unchanged', () => {
    const text = 'Hi {{Name}},\nOrder  00041 is ready. 📬';
    const sheet: Sheet = {
      name: 'Orders',
      headers,
      rows: [text, ' ' + text, text + '\n', 'Hello\u00a0there'].map(
        (value, i) => ({
          row: i + 2,
          cells: ['Asha', '1415555010' + i, value, 'yes', '00041'],
        }),
      ),
    };
    const rows = previewRows(sheet, defaults, new Set(), true);
    expect(rows[0]?.entry?.content).toEqual({ type: 'text', text });
    expect(rows.map((row) => row.problem)).toEqual([
      '',
      'Remove leading or trailing whitespace',
      'Remove leading or trailing whitespace',
      'Replace nonbreaking spaces',
    ]);
    expect(rows.filter((row) => row.entry)).toHaveLength(1);
    expect(
      previewRows(sheet, defaults, new Set()).every((row) => row.entry),
    ).toBe(true);
  });
  it('requires a choice when more than one destination or message is plausible', () => {
    expect(
      initialMapping(['Phone', 'Mobile', 'Message', 'Content']),
    ).toMatchObject({ phone: -1, message: -1 });
  });
  it('rejects an overlong rendered body even for a direct request', () => {
    const entry = {
      row: 2,
      phone: '14155550101',
      content: {
        type: 'template',
        template,
        parameters: ['x'.repeat(1000), '12'],
      },
    };
    expect(CampaignEntrySchema.safeParse(entry).success).toBe(false);
  });
  it('shows static headers and footers without assigning them template parameters', () => {
    const selected = { ...template, header: 'Pickup', footer: 'Reply STOP' };
    const [row] = preview([first], {
      mode: 'template',
      template: selected,
      variables: [0, 4],
    });
    expect(row?.text).toBe(
      'Pickup\nHello Asha, order 00041 is ready.\nReply STOP',
    );
    expect(row?.entry?.content).toEqual({
      type: 'template',
      template: selected,
      parameters: ['Asha', '00041'],
    });
  });
  it('honors explicit opt-outs and consent columns even when manual confirmation is selected', () => {
    const sheet = {
      name: 'Contacts',
      headers: [...headers, 'Do not contact'],
      rows: [
        { row: 2, cells: [...first, 'yes'] },
        { row: 3, cells: ['Jay', '14155550102', 'Hi', 'no', '00042', 'no'] },
      ],
    };
    expect(
      previewRows(sheet, { ...defaults, consent: -1 }, new Set()).map(
        (r) => r.problem,
      ),
    ).toEqual(['No consent', 'No consent']);
  });
  it('suggests the matching headings and leaves unknown columns unassigned', () => {
    expect(defaults).toMatchObject({
      phone: 1,
      message: 2,
      consent: 3,
      mode: 'column',
      india: false,
    });
    expect(initialMapping(['unrelated', 'region'])).toMatchObject({
      phone: -1,
      message: -1,
      consent: -1,
    });
  });
  it.each([
    ['+1 (415) 555-0101', false, '14155550101'],
    [' 14155550101 ', true, '14155550101'],
    ['+91 98765 43210', true, '919876543210'],
    ['91 98765 43210', true, '919876543210'],
    ['09123456789', false, ''],
    ['0 91234-56789', true, '919123456789'],
    ['9123456789', true, '919123456789'],
    ['+91 91234 56789', true, '919123456789'],
    ['+91 91234 56789', false, '919123456789'],
    ['+9123456789', true, ''],
    ['+1 415 555 0101', true, '14155550101'],
    ['919876543210', false, '919876543210'],
    ['98765 43210', true, '919876543210'],
    ['9876543210', false, ''],
    ['1234567890', true, ''],
    ['+91987654', true, ''],
    ['+1 415.555.0101', false, ''],
    ['14155550101 ext 2', false, ''],
    ['1.4155550101E10', true, ''],
    ['+0014155550101', false, ''],
    ['+14155550101\n+14155550102', false, ''],
    ['+1415555010112345', false, ''],
    ['', true, ''],
  ] as const)(
    'normalizes phone data without guessing a destination (%#)',
    (input, india, expected) => {
      expect(normalizePhone(input, india)).toBe(expected);
    },
  );
  it('offers India only for supported local formats and never guesses the country', () => {
    const data = [
      '9876543210',
      '91234 56789',
      '0 87654-32109',
      '7654321098',
      '6543210987',
      '1234567890',
      '98X7654321',
      '+91987654',
    ].map((phone) => ['Asha', phone, 'Hi', 'yes']);
    const rows = preview(data);
    expect(rows.map((row) => row.problem)).toEqual([
      ...Array<string>(5).fill('Needs country code'),
      'Invalid number',
      'Invalid number',
      'Invalid number',
    ]);
    expect(rows.every((row) => !row.entry)).toBe(true);
    const fixed = preview(data, { india: true });
    expect(fixed.map((row) => row.entry?.phone)).toEqual([
      '919876543210',
      '919123456789',
      '918765432109',
      '917654321098',
      '916543210987',
      undefined,
      undefined,
      undefined,
    ]);
  });
  it('protects the international copy when its local-format duplicate declined consent', () => {
    const data = [
      ['Asha', '+91 98765 43210', 'Hi', 'yes'],
      ['Asha', '9876543210', 'Hi', 'no'],
    ];
    expect(preview(data).map((row) => row.problem)).toEqual([
      'No consent',
      'Needs country code',
    ]);
    expect(preview(data, { india: true }).map((row) => row.problem)).toEqual([
      'No consent',
      'No consent',
    ]);
  });
  it('uses the selected approved template for a first contact and deduplicates normalized phone aliases', () => {
    const data = ['9123456789', '+91 91234 56789', '919123456789'].map(
      (phone) => ['Asha', phone, 'Arbitrary text', 'yes', '00041'],
    );
    const setup = { india: true, mode: 'template' } as const;
    const pending = preview(data, setup);
    expect(pending[0]?.problem).toBe('Choose template');
    expect(pending.every((row) => !row.entry && !row.text)).toBe(true);
    const rows = preview(data, { ...setup, template, variables: [0, 4] });
    expect(rows.map((r) => r.problem)).toEqual(['', 'Duplicate', 'Duplicate']);
    expect(rows[0]?.entry).toEqual({
      row: 3,
      phone: '919123456789',
      content: { type: 'template', template, parameters: ['Asha', '00041'] },
    });
  });
  it('keeps each exact message bound to its normalized number and original source row', () => {
    const rows = preview([first, ['Lee', 'invalid', 'Hi', '1'], second]);
    expect(rows.map((r) => r.entry)).toEqual([
      {
        row: 3,
        phone: '14155550101',
        content: { type: 'text', text: first[2] },
      },
      undefined,
      {
        row: 7,
        phone: '14155550102',
        content: { type: 'text', text: second[2] },
      },
    ]);
    expect(rows[1]?.problem).toBe('Invalid number');
    expect(preview([first], { message: 1 })[0]?.problem).toBe('Check columns');
    expect(preview([first], { message: 3 })[0]?.problem).toBe('Check columns');
  });
  it.each(['no', 'false', '0', 'opted out', '', 'unknown'])(
    'withholds every copy if even one duplicate lacks consent (%#)',
    (value) => {
      const rows = preview(
        [first, ['Lee', '14155550101', 'Different text', value]],
        {},
        [5],
      );
      expect(rows.map((r) => r.problem)).toEqual(['No consent', 'No consent']);
    },
  );
  it('reserves the first identical number once and never reactivates an excluded duplicate', () => {
    const identical = [
      'Asha',
      '14155550101',
      'Your order is here.',
      'Opted-in',
    ];
    expect(preview([first, identical]).map((r) => r.problem)).toEqual([
      '',
      'Duplicate',
    ]);
    expect(preview([first, identical], {}, [3]).every((r) => !r.entry)).toBe(
      true,
    );
    const conflict = preview([
      first,
      ['Asha', '14155550101', 'Different order', 'yes'],
    ]);
    expect(conflict.map((r) => r.problem)).toEqual([
      'Conflicting duplicate',
      'Conflicting duplicate',
    ]);
  });
});

describe('campaign message rendering', () => {
  it('supports a shared message and interpolates each row exactly once without interpreting substitution syntax', () => {
    const mode = 'compose';
    expect(
      preview([first, second], { mode, pattern: 'Ready.' }).map((r) => r.text),
    ).toEqual(['Ready.', 'Ready.']);
    const unusual = [
      '$& $1 {{Order ID}} ☕',
      '14155550101',
      'ignored',
      ' Y ',
      '00041',
    ];
    const rows = preview([unusual, second], {
      mode,
      pattern: 'Hi {{ Name }}\r\nOrder {{Order ID}}',
    });
    expect(rows.map((r) => r.text)).toEqual([
      'Hi $& $1 {{Order ID}} ☕\nOrder 00041',
      'Hi Jay\nOrder 00042',
    ]);
    for (const row of rows)
      expect(row.entry?.content).toEqual({ type: 'text', text: row.text });
  });
  it.each([
    '{{Unknown}}',
    '{{Name}',
    '{{}}',
    '{{ Order ID }}',
    '   ',
    'x'.repeat(4097),
    'bad\u202e',
  ])('omits invalid, incomplete and oversized messages (%#)', (pattern) => {
    const data = [['Jay', '14155550102', 'ignored', '1', '']];
    expect(preview(data, { mode: 'compose', pattern })[0]?.problem).toBe(
      'Check message',
    );
  });
  it('renders the approved template with positional values and preserves literal cell data', () => {
    const row = preview(
      [['$& {{2}}', '14155550101', 'ignored', 'yes', '00041']],
      { mode: 'template', template, variables: [0, 4] },
    )[0];
    expect(row?.text).toBe('Hello $& {{2}}, order 00041 is ready.');
    expect(row?.entry?.content).toEqual({
      type: 'template',
      template,
      parameters: ['$& {{2}}', '00041'],
    });
  });
  it('rejects missing template slots and unsafe parameters before review', () => {
    const config = { mode: 'template', template, variables: [0, 4] } as const;
    expect(preview([first], { ...config, variables: [0] })[0]?.problem).toBe(
      'Check parameters',
    );
    for (const value of ['', 'two\nlines', 'tab\there', 'x'.repeat(1024)]) {
      const rows = preview(
        [[value, '14155550101', 'ignored', 'true', '00041']],
        { ...config, variables: [0, 4] },
      );
      expect(rows[0]?.problem).toBe('Check parameters');
    }
  });
  it('counts each protected or unverified row once, leaving failures and sends out of the skipped count', () => {
    expect(
      countSkipped(
        new Map([
          [2, 'PREVIOUS_ATTEMPT'],
          [3, 'OPTED_OUT'],
          [4, 'WEB_PAUSED'],
          [5, 'WEB_UNVERIFIED'],
          [6, 'WEB_NO_NUMBER'],
          [7, 'WEB_SENT'],
          [8, 'UNKNOWN'],
          [9, 'WEB_BLOCKED'],
          [10, 'REJECTED'],
        ]),
      ),
    ).toBe(5);
  });
  it('reports a skipped paused chat without exposing names, full phone numbers or text', () => {
    expect(
      report(
        preview([first, second]),
        new Map([
          [3, 'WEB_PAUSED'],
          [5, 'WEB_SENT'],
        ]),
      ),
    ).toBe(
      '\ufeffRow,Phone ending,Status\r\n3,****0101,Chat paused\r\n5,****0102,Sent in WhatsApp Web',
    );
  });
  it('exports only source rows, masked phone endings, and results including unsent rows', () => {
    const rows = preview([
      first,
      second,
      ['Lee', '=private', 'Private\ntext', 'yes'],
      ['Lee', '14155550104', 'Private', 'true'],
    ]);
    const output = report(
      rows,
      new Map([
        [3, 'ACCEPTED'],
        [5, 'UNKNOWN'],
      ]),
    );
    expect(output).toBe(
      '\ufeffRow,Phone ending,Status\r\n3,****0101,Accepted by Meta\r\n5,****0102,Unconfirmed\r\n7,****,Invalid number\r\n9,****0104,Not sent',
    );
    expect(output).not.toMatch(/private|order|1415555/i);
  });
});
