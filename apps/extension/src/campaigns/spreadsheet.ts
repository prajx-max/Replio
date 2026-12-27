import { z } from 'zod';
import { ImportError, openWorkbook, utf8 } from './workbook-archive.js';

const maxFile = 5 * 1024 * 1024;
const maxRows = 2000;
const maxColumns = 50;
const maxCell = 32767;
const limits =
  'Use up to 2,000 data rows across the file and up to 50 columns per sheet.';
const invalid = 'Cannot read this file. Save a fresh .xlsx or UTF-8 CSV copy.';
const formula = 'Replace formulas with their values before importing.';
const hidden =
  'This workbook contains hidden data. Export only the visible campaign rows and columns into a new file.';
const formatted =
  'Format phone numbers, IDs and dates as text before importing.';

const SheetSchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  headers: z.array(z.string().min(1).max(128)).min(1).max(maxColumns),
  rows: z
    .array(
      z.strictObject({
        row: z.number().int().positive(),
        cells: z.array(z.string().max(maxCell)).max(maxColumns),
      }),
    )
    .max(maxRows),
});
export type Sheet = z.infer<typeof SheetSchema>;
type Append = (row: number, cells: string[]) => void;

// Use logical CSV records, so a quoted multiline message occupies one row.
function csv(text: string, append: Append) {
  const malformed =
    'Invalid CSV quoting. Export the spreadsheet as UTF-8 CSV again.';
  const source = text.replace(/\r\n?/g, '\n');
  let i = 0;
  let row = 0;
  while (i < source.length) {
    const cells: string[] = [];
    while (true) {
      if (cells.length >= maxColumns) throw new ImportError(limits);
      let value = '';
      if (source[i] === '"') {
        i++;
        while (true) {
          const quote = source.indexOf('"', i);
          if (quote === -1) throw new ImportError(malformed);
          value += source.slice(i, quote);
          i = quote + 1;
          if (source[i] !== '"') break;
          value += '"';
          i++;
          if (value.length > maxCell) throw new ImportError(limits);
        }
        if (i < source.length && source[i] !== ',' && source[i] !== '\n')
          throw new ImportError(malformed);
      } else {
        const start = i;
        while (i < source.length && source[i] !== ',' && source[i] !== '\n') {
          if (source[i] === '"') throw new ImportError(malformed);
          i++;
        }
        value = source.slice(start, i);
      }
      cells.push(value);
      if (source[i++] !== ',') break;
    }
    append(++row, cells);
  }
}

function children(node: Element, tag: string) {
  return Array.from(node.children).filter((child) => child.localName === tag);
}

function child(node: Element, tag: string) {
  const matches = children(node, tag);
  if (matches.length > 1) throw new ImportError(invalid);
  return matches[0];
}

function richText(value: Element) {
  // Concatenate only visible runs. A phonetic annotation can contain its
  // own text, which must never be appended to a phone number or a message.
  const plain = child(value, 't');
  const runs = children(value, 'r');
  if (plain && runs.length) throw new ImportError(invalid);
  const text =
    plain?.textContent ??
    runs.map((run) => child(run, 't')?.textContent ?? '').join('');
  // Excel escapes control characters and literal escape sequences in OOXML.
  // Decode once so an escaped underscore stays literal.
  return text
    .replace(/_x([a-fA-F0-9]{4})_/g, (_, digits: string) =>
      String.fromCharCode(parseInt(digits, 16)),
    )
    .replace(/\r\n?/g, '\n');
}

function cellText(cell: Element, shared: string[], formats: string[]) {
  const type = cell.getAttribute('t') ?? 'n';
  const value = child(cell, 'v')?.textContent ?? '';
  const inline = child(cell, 'is');
  if (type === 'inlineStr' && !value) return inline ? richText(inline) : '';
  if (inline) throw new ImportError(invalid);
  if (!value) return '';
  if (type === 's' && /^\d+$/.test(value)) {
    const text = shared[Number(value)];
    if (text !== undefined) return text;
    throw new ImportError(invalid);
  }
  if (type === 'str') return value;
  if (type === 'b' && /^[01]$/.test(value))
    return value === '1' ? 'TRUE' : 'FALSE';
  if (type !== 'n')
    throw new ImportError(
      'Remove cell errors and convert dates to plain text before importing.',
    );
  const style = Number(cell.getAttribute('s') ?? '0');
  const format = formats[style] ?? (style === 0 ? '0' : '');
  // A date serial or a zero-padded custom number format can display entirely
  // different digits. Ask for literal text instead of guessing at the result.
  if (
    !['0', '1', '49'].includes(format) ||
    !/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
  )
    throw new ImportError(formatted);
  if (/^-?\d{1,15}(?:\.0+)?$/.test(value)) return value.split('.')[0]!;
  const numeric = Number(value);
  if (
    !Number.isFinite(numeric) ||
    Math.abs(numeric) >= 1e15 ||
    /e/i.test(value)
  )
    throw new ImportError(formatted);
  return value;
}

function isHidden(node: Element, attribute = 'hidden') {
  return !['0', 'false'].includes(node.getAttribute(attribute) ?? '0');
}

function worksheet(
  root: Element,
  shared: string[],
  formats: string[],
  append: Append,
) {
  const data = child(root, 'sheetData');
  if (!data) throw new ImportError(invalid);
  const defaults = child(root, 'sheetFormatPr');
  if (
    (defaults && isHidden(defaults, 'zeroHeight')) ||
    Array.from(root.getElementsByTagNameNS('*', 'col')).some(
      (col) => isHidden(col) || Number(col.getAttribute('width') ?? 1) === 0,
    )
  )
    throw new ImportError(hidden);
  if (root.getElementsByTagNameNS('*', 'f').length)
    throw new ImportError(formula);
  let previous = 0;
  for (const record of children(data, 'row')) {
    const row = Number(record.getAttribute('r') ?? previous + 1);
    if (!Number.isInteger(row) || row <= previous)
      throw new ImportError(invalid);
    if (isHidden(record) || Number(record.getAttribute('ht') ?? 1) === 0)
      throw new ImportError(hidden);
    previous = row;
    const cells: string[] = [];
    for (const cell of children(record, 'c')) {
      const address = cell.getAttribute('r');
      if (address !== null) {
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(address);
        if (!ref || Number(ref[2]) !== row) throw new ImportError(invalid);
        const col = Array.from(ref[1]!).reduce(
          (n, c) => n * 26 + c.charCodeAt(0) - 64,
          0,
        );
        if (col <= cells.length) throw new ImportError(invalid);
        if (col > maxColumns) throw new ImportError(limits);
        while (cells.length < col - 1) cells.push('');
      }
      if (cells.length >= maxColumns) throw new ImportError(limits);
      cells.push(cellText(cell, shared, formats));
    }
    append(row, cells);
  }
}

async function xlsx(
  bytes: Uint8Array<ArrayBuffer>,
  startSheet: (name: string) => Append,
) {
  const archive = openWorkbook(bytes);
  const workbook = await archive.xml('xl/workbook.xml', 'workbook');
  const sheets = child(workbook, 'sheets');
  if (!sheets) throw new ImportError(invalid);
  const relationships = await archive.xml(
    'xl/_rels/workbook.xml.rels',
    'Relationships',
  );
  const targets = new Map<string, string>();
  for (const rel of children(relationships, 'Relationship')) {
    if (!rel.getAttribute('Type')?.endsWith('/worksheet')) continue;
    const id = rel.getAttribute('Id');
    const target = rel.getAttribute('Target') ?? '';
    if (
      !id ||
      targets.has(id) ||
      rel.getAttribute('TargetMode') === 'External' ||
      !/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)
    )
      throw new ImportError(invalid);
    targets.set(id, target.startsWith('/') ? target.slice(1) : 'xl/' + target);
  }
  const shared = archive.has('xl/sharedStrings.xml')
    ? children(await archive.xml('xl/sharedStrings.xml', 'sst'), 'si').map(
        richText,
      )
    : [];
  const styles = archive.has('xl/styles.xml')
    ? child(await archive.xml('xl/styles.xml', 'styleSheet'), 'cellXfs')
    : undefined;
  const formats = styles
    ? children(styles, 'xf').map((xf) => xf.getAttribute('numFmtId') ?? '0')
    : [];
  const seen = new Set<string>();
  for (const sheet of children(sheets, 'sheet')) {
    if ((sheet.getAttribute('state') ?? 'visible') !== 'visible')
      throw new ImportError(hidden);
    const id = Array.from(sheet.attributes).find(
      (attr) => attr.localName === 'id',
    )?.value;
    const target = id && targets.get(id);
    if (!target || seen.has(target)) throw new ImportError(invalid);
    seen.add(target);
    worksheet(
      await archive.xml(target, 'worksheet'),
      shared,
      formats,
      startSheet(sheet.getAttribute('name') ?? ''),
    );
  }
}

export async function readSpreadsheet(file: File): Promise<Sheet[]> {
  if (!/\.(csv|xlsx)$/i.test(file.name))
    throw new ImportError('Choose an Excel .xlsx or UTF-8 .csv file.');
  if (file.size > maxFile)
    throw new ImportError('Choose a spreadsheet up to 5 MB.');
  const sheets: Sheet[] = [];
  let remaining = maxFile;
  let count = 0;
  const names = new Set<string>();
  function startSheet(name: string): Append {
    const label = name.trim().toLowerCase();
    if (!label || names.has(label))
      throw new ImportError('Give each worksheet a distinct name.');
    names.add(label);
    const sheet: Sheet = { name, headers: [], rows: [] };
    sheets.push(sheet);
    return (row, cells) => {
      if (row > 10000)
        throw new ImportError(
          'Remove empty spreadsheet rows before importing.',
        );
      for (const text of cells) {
        remaining -= text.length;
        if (remaining < 0 || text.length > maxCell)
          throw new ImportError(
            'The sheet contains too much text. Split it into smaller files.',
          );
        if (/^\s*=/.test(text)) throw new ImportError(formula);
        if (/\p{Cc}/u.test(text.replace(/[\r\n\t]/g, '')))
          throw new ImportError('Remove control characters before importing.');
      }
      while (cells.length && !cells.at(-1)?.trim()) cells.pop();
      if (!cells.length) return;
      if (!sheet.headers.length) {
        const headers = cells.map((cell) => cell.trim());
        if (
          headers.some(
            (header) =>
              !header || header.length > 128 || /[\n\r\t]/.test(header),
          ) ||
          new Set(headers.map((header) => header.toLowerCase())).size !==
            headers.length
        )
          throw new ImportError(
            'Use distinct, nonempty column headings up to 128 characters.',
          );
        sheet.headers = headers;
        return;
      }
      if (++count > maxRows) throw new ImportError(limits);
      if (cells.length > sheet.headers.length)
        throw new ImportError(
          'Some values have no column heading. Check the header row and CSV quoting.',
        );
      while (cells.length < sheet.headers.length) cells.push('');
      sheet.rows.push({ row, cells });
    };
  }
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.csv$/i.test(file.name)) csv(utf8(bytes), startSheet('CSV'));
    else await xlsx(bytes, startSheet);
    if (!count)
      throw new ImportError('Add a header row and at least one data row.');
    return z
      .array(SheetSchema)
      .parse(sheets.filter((sheet) => sheet.rows.length));
  } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError(invalid);
  }
}
