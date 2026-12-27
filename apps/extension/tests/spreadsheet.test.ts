// @vitest-environment jsdom
import { xlsx, workbook, relationships } from './xlsx-fixture.js';
import { describe, expect, it, vi } from 'vitest';
import { readSpreadsheet } from '../src/campaigns/spreadsheet.js';

const csv = (text: string) => readSpreadsheet(new File([text], 'campaign.CSV'));

describe('campaign CSV import', () => {
  it('preserves quoted commas, quotes, multiline Unicode, blank fields, and source row numbers', async () => {
    expect(
      await csv(
        '\ufeff\r\n Phone ,Name,Message,Extra\r\n+14155550101,,"Hello, ""ಮಿತ್ರ""\r\nYour order is ready ☕",\r\n\r\n00123,Lee,Approved\r\n',
      ),
    ).toEqual([
      {
        name: 'CSV',
        headers: ['Phone', 'Name', 'Message', 'Extra'],
        rows: [
          {
            row: 3,
            cells: [
              '+14155550101',
              '',
              'Hello, "ಮಿತ್ರ"\nYour order is ready ☕',
              '',
            ],
          },
          { row: 5, cells: ['00123', 'Lee', 'Approved', ''] },
        ],
      },
    ]);
  });
  it.each([
    ['Phone,Phone\n1,2', /heading/],
    ['Phone, phone\n1,2', /heading/],
    ['Phone,,Text\n1,2,3', /heading/],
    ['Phone,Text\n1,Hi,extra', /heading/],
    ['Phone,Text\n1,"Hi"good', /quoting/],
    ['Phone,Text\n1,broken"quote', /quoting/],
    ['Phone,Text\n1,"incomplete', /quoting/],
    ['Phone,Text\n1, =A3', /formula/],
    ['Phone,Text\n1,Hi\u0000', /control/],
    ['Phone,Text\n,', /header/],
    ['Phone\n' + '1\n'.repeat(2001), /2,000/],
    ['x,'.repeat(50) + 'y', /50 columns/],
  ] as const)(
    'rejects malformed or ambiguous rows (%#)',
    async (source, error) => {
      await expect(csv(source)).rejects.toThrow(error);
    },
  );
  it('rejects oversized files, unsupported formats, and invalid encodings without disclosing personal data', async () => {
    const oversized = new File(
      [new Uint8Array(5 * 1024 * 1024 + 1)],
      'private.csv',
    );
    const read = vi.spyOn(oversized, 'arrayBuffer');
    await expect(readSpreadsheet(oversized)).rejects.toThrow(/5 MB/);
    expect(read).not.toHaveBeenCalled();
    await expect(
      readSpreadsheet(new File(['private'], 'private.xlsm')),
    ).rejects.toThrow(/xlsx/);
    await expect(
      readSpreadsheet(new File([new Uint8Array([255])], 'private.csv')),
    ).rejects.toThrow(/UTF-8/);
    await expect(csv('private,private\nprivate,private')).rejects.not.toThrow(
      /private/,
    );
  });
});

const shared =
  '<sst><si><t>Phone</t></si><si><t>Name</t></si><si><r><t>Hi </t></r><r><t>ಮಿತ್ರ</t></r><rPh><t>phonetic</t></rPh></si></sst>';
const worksheet =
  '<worksheet><sheetData><row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" t="inlineStr"><is><t>Message</t></is></c></row><row r="4"><c r="A4" t="inlineStr"><is><t>00123</t></is></c><c r="C4" t="s"><v>2</v></c></row><row r="5"><c r="A5"><v>14155550101.0</v></c><c r="B5" t="inlineStr"><is><t>Jill &amp; Jo</t></is></c></row></sheetData></worksheet>';
const parts = {
  'xl/workbook.xml': workbook,
  'xl/_rels/workbook.xml.rels': relationships,
  'xl/sharedStrings.xml': shared,
  'xl/worksheets/sheet1.xml': worksheet,
};

describe('campaign XLSX import', () => {
  it('decodes Excel line breaks once and preserves an escaped underscore', async () => {
    const sheets = await readSpreadsheet(
      xlsx({
        ...parts,
        'xl/sharedStrings.xml': shared.replace(
          'Hi ',
          'Hi_x000D_&#10;_x005F_x000A_',
        ),
      }),
    );
    expect(sheets[0]?.rows[0]?.cells[2]).toBe('Hi\n_x000A_ಮಿತ್ರ');
  });
  it.each([0, 8])(
    'reads sparse columns, leading zeros and formatted runs from ZIP method %i',
    async (method) => {
      expect(await readSpreadsheet(xlsx(parts, method))).toEqual([
        {
          name: 'Orders',
          headers: ['Phone', 'Name', 'Message'],
          rows: [
            { row: 4, cells: ['00123', '', 'Hi ಮಿತ್ರ'] },
            { row: 5, cells: ['14155550101', 'Jill & Jo', ''] },
          ],
        },
      ]);
    },
  );
  it('resolves sheet order via relationships including absolute package paths', async () => {
    const file = xlsx({
      ...parts,
      'xl/workbook.xml': workbook.replace(
        '<sheets>',
        '<sheets><sheet name="First" r:id="rId2"/>',
      ),
      'xl/_rels/workbook.xml.rels': relationships.replace(
        '</Relationships>',
        '<Relationship Id="rId2" Type="urn:example/worksheet" Target="/xl/worksheets/sheet3.xml"/></Relationships>',
      ),
      'xl/worksheets/sheet3.xml': worksheet.replace('00123', '00456'),
    });
    const sheets = await readSpreadsheet(file);
    expect(sheets.map((s) => [s.name, s.rows[0]?.cells[0]])).toEqual([
      ['First', '00456'],
      ['Orders', '00123'],
    ]);
  });
  it.each([
    [worksheet.replace('r="4"', 'r="4" hidden="1"'), /hidden/],
    [
      worksheet.replace(
        '<sheetData>',
        '<cols><col hidden="true"/></cols><sheetData>',
      ),
      /hidden/,
    ],
    [worksheet.replace('<v>2', '<f>CONCAT(A1)</f><v>2'), /formula/],
    [worksheet.replace('r="C4"', 'r="XFD4"'), /50 columns/],
    [worksheet.replace('r="C4"', 'r="B5"'), /Cannot read/],
    [worksheet.replace('r="C4"', 'r="A4"'), /Cannot read/],
    [worksheet.replace('<v>2</v>', '<v>99</v>'), /Cannot read/],
    [worksheet.replace('14155550101.0', '912345678901234567'), /as text/],
    [worksheet.replace('14155550101.0', '9.1E11'), /as text/],
    [worksheet.replace('</sheetData>', ''), /Cannot read/],
    ['<!DOCTYPE x [<!ENTITY fake "private">]>' + worksheet, /Cannot read/],
  ] as const)(
    'rejects hidden, corrupt or ambiguous cell data (%#)',
    async (source, error) => {
      await expect(
        readSpreadsheet(xlsx({ ...parts, 'xl/worksheets/sheet1.xml': source })),
      ).rejects.toThrow(error);
    },
  );
  it('refuses custom number formats, hidden sheets and external worksheet references', async () => {
    await expect(
      readSpreadsheet(
        xlsx({
          ...parts,
          'xl/styles.xml':
            '<styleSheet><cellXfs><xf numFmtId="14"/></cellXfs></styleSheet>',
        }),
      ),
    ).rejects.toThrow(/as text/);
    await expect(
      readSpreadsheet(
        xlsx({
          ...parts,
          'xl/workbook.xml': workbook.replace(
            'name=',
            'state="veryHidden" name=',
          ),
        }),
      ),
    ).rejects.toThrow(/hidden/);
    await expect(
      readSpreadsheet(
        xlsx({
          ...parts,
          'xl/_rels/workbook.xml.rels': relationships.replace(
            'worksheets/sheet1.xml',
            'https://example.com/private',
          ),
        }),
      ),
    ).rejects.toThrow(/Cannot read/);
  });
  it('rejects corrupted ZIP packages including wrong CRC, understated and oversized output', async () => {
    const bytes = new Uint8Array(await xlsx(parts, 0).arrayBuffer());
    bytes[55] = 65;
    await expect(
      readSpreadsheet(new File([bytes], 'private.xlsx')),
    ).rejects.toThrow(/Cannot read/);
    await expect(
      readSpreadsheet(new File(['private'], 'private.xlsx')),
    ).rejects.toThrow(/Cannot read/);
    await expect(readSpreadsheet(xlsx(parts, 8, 10))).rejects.toThrow(
      /Cannot read/,
    );
    await expect(
      readSpreadsheet(xlsx(parts, 8, 20 * 1024 * 1024)),
    ).rejects.toThrow(/too complex/);
  });
});
