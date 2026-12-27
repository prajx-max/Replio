import { crc32, deflateRawSync } from 'node:zlib';

// Generate small OOXML packages using an independent ZIP encoder and Node's
// zlib so tests exercise native browser decompression, checksums and XML parsing.
export function xlsx(
  parts: Record<string, string>,
  method = 8,
  reportedSize?: number,
) {
  const records: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(parts)) {
    const body = Buffer.from(content);
    const compressed = method === 8 ? deflateRawSync(body) : body;
    const path = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(body), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(reportedSize ?? body.length, 22);
    local.writeUInt16LE(path.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    local.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    records.push(local, path, compressed);
    index.push(entry, path);
    offset += local.length + path.length + compressed.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(index.length / 2, 8);
  end.writeUInt16LE(index.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new File(
    [new Uint8Array(Buffer.concat([...records, directory, end]))],
    'orders.xlsx',
  );
}

export const workbook =
  '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Orders" r:id="rId1"/></sheets></workbook>';
export const relationships =
  '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>';
