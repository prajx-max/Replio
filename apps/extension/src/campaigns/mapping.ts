import {
  CampaignContentSchema,
  CampaignPhoneSchema,
  templateSlots,
  type CampaignEntry,
  type CampaignTemplate,
  type CampaignResult,
} from '@assistant/contracts';
import type { Sheet } from './spreadsheet.js';

export type Mapping = {
  phone: number;
  message: number;
  consent: number;
  india: boolean;
  mode: 'column' | 'compose' | 'template';
  pattern: string;
  template: CampaignTemplate | null;
  variables: number[];
};
export type PreviewRow = {
  row: number;
  phone: string;
  text: string;
  problem: string;
  entry?: CampaignEntry;
};
export const outcomes: Record<CampaignResult, string> = {
  ACCEPTED: 'Accepted by Meta',
  WEB_SENT: 'Sent in WhatsApp Web',
  WEB_PAUSED: 'Chat paused',
  WEB_UNVERIFIED: 'Unverified number',
  WEB_NO_NUMBER: 'Contact number unavailable',
  WEB_BLOCKED: 'Web send blocked',
  WEB_LOADING: 'Chat loading timed out',
  WEB_DRAFT: 'Existing draft',
  WEB_TAB: 'WhatsApp tab unavailable',
  WEB_STOPPED: 'Interrupted',
  WEB_INTERACTION: 'WhatsApp tab used',
  WEB_CHANGED: 'Chat changed',
  WEB_INSERT: 'Draft could not be verified',
  WEB_CONTROL: 'Send button unavailable',
  REJECTED: 'Rejected',
  UNKNOWN: 'Unconfirmed',
  AUTH_ERROR: 'Check sender',
  RATE_LIMITED: 'Rate limited',
  WINDOW_CLOSED: 'Window closed',
  TEMPLATE_ERROR: 'Check template',
  OPTED_OUT: 'Opted out',
  PREVIOUS_ATTEMPT: 'Prior attempt',
};

// Review exclusions and skips discovered during a run share the same map.
// Neither failed requests nor unconfirmed clicks count as skipped.
export function countSkipped(results: ReadonlyMap<number, CampaignResult>) {
  let skipped = 0;
  for (const outcome of results.values()) {
    if (
      outcome === 'OPTED_OUT' ||
      outcome === 'PREVIOUS_ATTEMPT' ||
      outcome === 'WEB_PAUSED' ||
      outcome === 'WEB_UNVERIFIED' ||
      outcome === 'WEB_NO_NUMBER'
    )
      skipped++;
  }
  return skipped;
}

const heading = (value: string) =>
  value.toLowerCase().replace(/[\s_.-]+/gu, '');
export function initialMapping(headers: string[]): Mapping {
  const keys = headers.map(heading);
  const unique = (pattern: RegExp) => {
    const matches = keys.flatMap((key, i) => (pattern.test(key) ? [i] : []));
    return matches.length === 1 ? (matches[0] ?? -1) : -1;
  };
  return {
    phone: unique(
      /^(?:phone|mobile|whatsapp|contact|recipient)(?:number|no)?$/,
    ),
    message: unique(/^(?:message|messagetext|text|body|content|reply)$/),
    consent: keys.findIndex((k) =>
      /^(?:whatsapp)?(?:consent|optin|optedin|permission)$/.test(k),
    ),
    india: false,
    mode: 'column',
    pattern: '',
    template: null,
    variables: [],
  };
}

function parsePhone(raw: string) {
  const value = raw.trim();
  if (value.length > 40 || !/^\+?[\d() -]+$/.test(value)) return;
  const digits = value.replace(/\D/g, '');
  if (!value.startsWith('+')) {
    // A national number (optionally dialled with the trunk zero) is only
    // a candidate. It is not a destination until the operator selects India.
    if (/^0?[6-9]\d{9}$/.test(digits))
      return { local: true, digits: '91' + digits.slice(-10) };
    if (digits.length <= 10) return;
  }
  if (digits.startsWith('91') && digits.length !== 12) return;
  if (CampaignPhoneSchema.safeParse(digits).success)
    return { local: false, digits };
}

export function normalizePhone(raw: string, india: boolean) {
  const parsed = parsePhone(raw);
  return parsed && (!parsed.local || india) ? parsed.digits : '';
}

export const needsCountryCode = 'Needs country code';

export function templatePreview(
  template: CampaignTemplate,
  body = template.body,
) {
  return [template.header, body, template.footer].filter(Boolean).join('\n');
}

function makeText(cells: string[], headers: string[], map: Mapping) {
  const value = (index: number) => cells[index] ?? '';
  if (map.mode === 'template') {
    const template = map.template;
    if (!template || map.variables.length !== templateSlots(template.body))
      return;
    const parameters = map.variables.map(value);
    if (parameters.some((v) => v.length > 1024)) return;
    const text = template.body.replace(
      /\{\{(\d+)\}\}/g,
      (_, index: string) => parameters[Number(index) - 1] ?? '',
    );
    if (text.length > 1024) return;
    return {
      text: templatePreview(template, text),
      content: { type: 'template', template, parameters },
    };
  }
  let text = value(map.message);
  if (map.mode === 'compose') {
    let valid = true;
    let length = 0;
    if (/[{}]/.test(map.pattern.replace(/\{\{[^{}]+\}\}/g, ''))) return;
    text = map.pattern.replace(/\{\{([^{}]+)\}\}/g, (_, key: string) => {
      const v = value(headers.indexOf(key.trim()));
      length += v.length;
      if (!v.trim() || length > 4096) {
        valid = false;
        return '';
      }
      return v;
    });
    if (!valid) return;
  }
  text = text.replace(/\r\n?/g, '\n');
  return { text, content: { type: 'text', text } };
}

export function previewRows(
  sheet: Sheet,
  map: Mapping,
  excluded: ReadonlySet<number>,
  web = false,
): PreviewRow[] {
  const groups = new Map<string, PreviewRow[]>();
  const denied = new Set<string>();
  // A second consent field or a negative flag must not silently disappear
  // when the operator picks a different column in the mapping form.
  const positive = new Set(
    sheet.headers.flatMap((h, i) =>
      /^(?:whatsapp)?(?:consent|optin|optedin|permission)$/.test(heading(h))
        ? [i]
        : [],
    ),
  );
  if (map.consent >= 0) positive.add(map.consent);
  const negative = sheet.headers.flatMap((h, i) =>
    /^(?:whatsapp)?(?:optout|optedout|donotcontact|donotmessage|unsubscribe|unsubscribed|blocked|dnc)$/.test(
      heading(h),
    )
      ? [i]
      : [],
  );
  const result = sheet.rows.map(({ row, cells }): PreviewRow => {
    const raw = cells[map.phone] ?? '';
    const parsed = parsePhone(raw);
    const phone = parsed && (!parsed.local || map.india) ? parsed.digits : '';
    const yes =
      [...positive].every((index) =>
        /^(1|true|y|yes|opted[ _-]?in|consent(ed)?)$/i.test(
          cells[index]?.trim() ?? '',
        ),
      ) &&
      negative.every((index) =>
        /^(?:0|no|n|false)?$/i.test(cells[index]?.trim() ?? ''),
      );
    const rendered = makeText(cells, sheet.headers, map);
    const content = CampaignContentSchema.safeParse(rendered?.content);
    // A local opt-out also protects its international copy in mixed files,
    // even before the operator resolves the country for the local row.
    if (!yes && parsed) denied.add(parsed.digits);
    let problem = '';
    if (map.phone < 0) problem = 'Choose phone column';
    else if (!phone)
      problem = parsed?.local ? needsCountryCode : 'Invalid number';
    else if (!yes) problem = 'No consent';
    else if (
      map.phone === map.consent ||
      (map.mode === 'column' && [map.phone, map.consent].includes(map.message))
    )
      problem = 'Check columns';
    else if (web && map.mode !== 'column') problem = 'Choose message column';
    // WhatsApp's composer strips outer whitespace and converts nonbreaking spaces.
    // Exclude affected cells instead of rewriting the operator's message.
    else if (web && rendered && rendered.text !== rendered.text.trim())
      problem = 'Remove leading or trailing whitespace';
    else if (web && rendered?.text.includes('\u00a0'))
      problem = 'Replace nonbreaking spaces';
    else if (map.mode === 'template' && !map.template)
      problem = 'Choose template';
    else if (!content.success)
      problem = map.mode === 'template' ? 'Check parameters' : 'Check message';
    const item: PreviewRow = {
      row,
      phone: phone ? '+' + phone : raw.slice(0, 45),
      text: rendered?.text.slice(0, 4096) ?? '',
      problem,
    };
    if (!problem && content.success)
      item.entry = { row, phone, content: content.data };
    if (phone) {
      const group = groups.get(phone) ?? [];
      group.push(item);
      groups.set(phone, group);
    }
    return item;
  });
  function skip(item: PreviewRow, problem: string) {
    item.problem = problem;
    delete item.entry;
  }
  for (const [phone, rows] of groups) {
    const optedOut = denied.has(phone);
    const conflict = new Set(rows.map((r) => r.text)).size > 1;
    for (const [index, item] of rows.entries()) {
      if (optedOut) skip(item, 'No consent');
      else if (conflict) skip(item, 'Conflicting duplicate');
      else if (index) skip(item, 'Duplicate');
      else if (excluded.has(item.row)) skip(item, 'Excluded');
    }
  }
  return result;
}

// Reports contain no raw message text. Use the original sheet row as the join key.
export function report(
  rows: PreviewRow[],
  results: ReadonlyMap<number, CampaignResult>,
) {
  return (
    '\ufeffRow,Phone ending,Status\r\n' +
    rows
      .map((row) => {
        const result = results.get(row.row);
        return [
          row.row,
          '****' + row.phone.replace(/\D/g, '').slice(-4),
          result ? outcomes[result] : row.problem || 'Not sent',
        ].join(',');
      })
      .join('\r\n')
  );
}

export function downloadCsv(filename: string, contents: string) {
  const url = URL.createObjectURL(
    new Blob([contents], { type: 'text/csv;charset=utf-8' }),
  );
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
