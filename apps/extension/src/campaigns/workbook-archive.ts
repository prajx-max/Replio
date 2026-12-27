// Excel stores worksheets in a ZIP package. Read only the parts used by the
// importer. Untrusted sizes limit work and never determine an unbounded allocation.
export class ImportError extends Error {}

const invalid =
  'Cannot read this workbook. Save a fresh .xlsx or UTF-8 CSV copy.';
const tooLarge =
  'This workbook is too complex. Export just the campaign columns as CSV.';
const maxExpanded = 16 * 1024 * 1024;

export function utf8(data: Uint8Array) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new ImportError('Use a UTF-8 CSV or a standard Excel .xlsx file.');
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let i = 0; i < 8; i++)
    value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
  return value;
});

function checksum(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return (crc ^ 0xffffffff) >>> 0;
}

async function inflate(bytes: Uint8Array<ArrayBuffer>, size: number) {
  // Feeding the entire file in one write could inflate a forged length
  // before the first read. Backpressure limits each input chunk instead.
  let position = 0;
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (position >= bytes.length) return controller.close();
      controller.enqueue(bytes.subarray(position, position + 4096));
      position += 4096;
    },
  });
  const reader = input
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const output = new Uint8Array(size);
  let offset = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (offset + value.length > size) {
      await reader.cancel();
      throw new ImportError(invalid);
    }
    output.set(value, offset);
    offset += value.length;
  }
  if (offset !== size) throw new ImportError(invalid);
  return output;
}

type Member = {
  offset: number;
  method: number;
  length: number;
  size: number;
  crc: number;
};

export function openWorkbook(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (offset: number) => view.getUint16(offset, true);
  const u32 = (offset: number) => view.getUint32(offset, true);
  // Standard single-volume ZIP. Locate the end record even with a ZIP comment.
  let end = bytes.length - 22;
  const minEnd = Math.max(0, end - 65535);
  while (
    end >= minEnd &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)
  )
    end--;
  if (end < minEnd || u32(end + 4) !== 0 || u16(end + 8) !== u16(end + 10))
    throw new ImportError(invalid);
  const count = u16(end + 10);
  const directory = u32(end + 16);
  if (count > 256) throw new ImportError(tooLarge);
  if (directory + u32(end + 12) !== end) throw new ImportError(invalid);

  const members = new Map<string, Member>();
  let cursor = directory;
  for (let i = 0; i < count; i++) {
    if (
      cursor + 46 > end ||
      u32(cursor) !== 0x02014b50 ||
      u16(cursor + 8) & 1 ||
      u16(cursor + 34) !== 0
    )
      throw new ImportError(invalid);
    const nameEnd = cursor + 46 + u16(cursor + 28);
    const next = nameEnd + u16(cursor + 30) + u16(cursor + 32);
    if (next > end) throw new ImportError(invalid);
    const name = utf8(bytes.subarray(cursor + 46, nameEnd));
    if (
      members.has(name) ||
      name.includes('\\') ||
      name.split('/').includes('..') ||
      name.toLowerCase().endsWith('vbaproject.bin')
    )
      throw new ImportError(invalid);
    members.set(name, {
      offset: u32(cursor + 42),
      method: u16(cursor + 10),
      length: u32(cursor + 20),
      size: u32(cursor + 24),
      crc: u32(cursor + 16),
    });
    cursor = next;
  }
  if (cursor !== end) throw new ImportError(invalid);

  let remaining = maxExpanded;
  let remainingTags = 650000;
  return {
    has: (name: string) => members.has(name),
    async xml(name: string, root: string) {
      const member = members.get(name);
      if (!member) throw new ImportError(invalid);
      const { offset, length, size, method, crc } = member;
      if (size > remaining) throw new ImportError(tooLarge);
      remaining -= size;
      if (
        offset + 30 > directory ||
        u32(offset) !== 0x04034b50 ||
        u16(offset + 6) & 1 ||
        u16(offset + 8) !== method ||
        (method !== 0 && method !== 8)
      )
        throw new ImportError(invalid);
      const nameEnd = offset + 30 + u16(offset + 26);
      const start = nameEnd + u16(offset + 28);
      if (
        start + length > directory ||
        utf8(bytes.subarray(offset + 30, nameEnd)) !== name
      )
        throw new ImportError(invalid);
      const packed = bytes.subarray(start, start + length);
      const data = method === 8 ? await inflate(packed, size) : packed;
      if (data.length !== size || checksum(data) !== crc)
        throw new ImportError(invalid);
      const source = utf8(data);
      // Never resolve XML entities, document types or stylesheet instructions.
      if (/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(source))
        throw new ImportError(invalid);
      for (let i = source.indexOf('<'); i >= 0; i = source.indexOf('<', i + 1))
        if (--remainingTags < 0) throw new ImportError(tooLarge);
      const document = new DOMParser().parseFromString(
        source,
        'application/xml',
      );
      if (
        document.documentElement.localName !== root ||
        document.getElementsByTagNameNS('*', 'parsererror').length
      )
        throw new ImportError(invalid);
      return document.documentElement;
    },
  };
}
