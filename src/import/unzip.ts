/**
 * import/unzip.ts - read one file out of a zip, in the browser, without loading the whole
 * archive: an export with images can be gigabytes, and all the import needs is the
 * conversations.json inside it. Reads the central directory from the end of the Blob, then
 * only the bytes of the entry it wants. Stored and deflated entries; no zip64, no encryption.
 * Pure and dependency-free (Blob and DecompressionStream exist in browsers and Workers).
 */

export interface ZipEntry { name: string; method: number; compressedSize: number; size: number; offset: number }

const EOCD = 0x06054b50, CENTRAL = 0x02014b50, LOCAL = 0x04034b50;

async function bytes(blob: Blob, start: number, end: number): Promise<DataView> {
  return new DataView(await blob.slice(start, end).arrayBuffer());
}

/** Every entry in the zip's central directory. Throws if the Blob isn't a zip this can read. */
export async function listZip(zip: Blob): Promise<ZipEntry[]> {
  // The end record is 22 bytes plus a comment of up to 64 KB.
  const tailStart = Math.max(0, zip.size - 22 - 65_535);
  const tail = await bytes(zip, tailStart, zip.size);
  let at = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === EOCD) { at = i; break; }
  if (at < 0) throw new Error('not a zip file');
  const count = tail.getUint16(at + 10, true);
  const dirSize = tail.getUint32(at + 12, true);
  const dirOffset = tail.getUint32(at + 16, true);
  if (dirOffset === 0xffffffff || count === 0xffff) throw new Error('this zip is too large to read here (zip64)');
  const dir = await bytes(zip, dirOffset, dirOffset + dirSize);
  const names = new TextDecoder();
  const out: ZipEntry[] = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= dir.byteLength; n++) {
    if (dir.getUint32(p, true) !== CENTRAL) throw new Error('damaged zip directory');
    const nameLen = dir.getUint16(p + 28, true), extraLen = dir.getUint16(p + 30, true), commentLen = dir.getUint16(p + 32, true);
    out.push({
      method: dir.getUint16(p + 10, true),
      compressedSize: dir.getUint32(p + 20, true),
      size: dir.getUint32(p + 24, true),
      offset: dir.getUint32(p + 42, true),
      name: names.decode(new Uint8Array(dir.buffer, dir.byteOffset + p + 46, nameLen)),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The text of one entry. */
export async function readZipText(zip: Blob, entry: ZipEntry): Promise<string> {
  const head = await bytes(zip, entry.offset, entry.offset + 30);
  if (head.getUint32(0, true) !== LOCAL) throw new Error('damaged zip entry');
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const data = zip.slice(start, start + entry.compressedSize);
  if (entry.method === 0) return await data.text();
  if (entry.method !== 8) throw new Error(`unsupported compression in ${entry.name}`);
  const stream = data.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return await new Response(stream).text();
}

/** The conversations.json in an export zip (ChatGPT's or Claude's), or null if there's none. */
export async function conversationsFromZip(zip: Blob): Promise<string | null> {
  const entries = await listZip(zip);
  const hit = entries
    .filter((e) => /(^|\/)conversations\.json$/i.test(e.name))
    .sort((a, b) => a.name.split('/').length - b.name.split('/').length)[0];
  return hit ? await readZipText(zip, hit) : null;
}
