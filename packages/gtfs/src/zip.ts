/**
 * Minimal ZIP reader for GTFS archives.
 *
 * Lists entries from the central directory and streams one entry at a time, inflating it as
 * it is read, so a large file such as stop_times.txt is never held in memory whole. Reads from
 * bytes already in memory or from a `Blob`/`File`, which is read in slices. Supports stored
 * and deflated entries. ZIP64 archives, encrypted entries and other compression methods throw.
 *
 * @module
 */

/** One file listed in a ZIP archive's central directory. */
export interface ZipEntry {
  /** Path of the file inside the archive. */
  name: string;
  /** Compression method: 0 = stored, 8 = deflate. */
  method: number;
  /** Whether the entry is encrypted. */
  encrypted: boolean;
  /** Size of the entry's data in the archive, in bytes. */
  compressedSize: number;
  /** Offset of the entry's local file header in the archive. */
  localHeaderOffset: number;
}

/** Random access to the bytes of a ZIP archive. */
export interface ZipSource {
  /** Archive size in bytes. */
  readonly size: number;
  /** Read the bytes from `start` up to `end`. */
  read(start: number, end: number): Promise<Uint8Array>;
  /** Stream the bytes from `start` up to `end`. */
  stream(start: number, end: number): ReadableStream<Uint8Array<ArrayBuffer>>;
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const END_OF_CENTRAL_DIRECTORY_SIZE = 22;
const LOCAL_FILE_HEADER_SIZE = 30;
const MAX_COMMENT_SIZE = 0xffff;
const STREAM_CHUNK_SIZE = 64 * 1024;

/**
 * A `ZipSource` over bytes already in memory. Streams views of the bytes without copying,
 * unless they are backed by a `SharedArrayBuffer`, which decoders do not accept.
 */
export class BytesZipSource implements ZipSource {
  readonly bytes: Uint8Array;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }

  get size() {
    return this.bytes.length;
  }

  async read(start: number, end: number) {
    return this.readSync(start, end);
  }

  /** Read the bytes from `start` up to `end` without waiting. */
  readSync(start: number, end: number) {
    if (end > this.bytes.length) throw Error("ZIP data ends before the expected end of a record");
    return this.bytes.subarray(start, end);
  }

  stream(start: number, end: number) {
    const bytes = this.readSync(start, end);
    const shared = !(bytes.buffer instanceof ArrayBuffer);
    let offset = 0;
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const chunkEnd = Math.min(offset + STREAM_CHUNK_SIZE, bytes.length);
        const chunk = shared ? bytes.slice(offset, chunkEnd) : bytes.subarray(offset, chunkEnd);
        controller.enqueue(chunk as Uint8Array<ArrayBuffer>);
        offset = chunkEnd;
      },
    });
  }
}

/** A `ZipSource` over a `Blob` or `File`. Only the slices that are read are loaded. */
export class BlobZipSource implements ZipSource {
  readonly blob: Blob;

  constructor(blob: Blob) {
    this.blob = blob;
  }

  get size() {
    return this.blob.size;
  }

  async read(start: number, end: number) {
    if (end > this.blob.size) throw Error("ZIP data ends before the expected end of a record");
    return new Uint8Array(await this.blob.slice(start, end).arrayBuffer());
  }

  stream(start: number, end: number) {
    return this.blob.slice(start, end).stream();
  }
}

/** List the entries of a ZIP archive held in memory. */
export function readZipEntriesSync(source: BytesZipSource): ZipEntry[] {
  const tailStart = Math.max(0, source.size - END_OF_CENTRAL_DIRECTORY_SIZE - MAX_COMMENT_SIZE);
  const directory = findCentralDirectory(source.readSync(tailStart, source.size));
  const records = source.readSync(directory.offset, directory.offset + directory.size);
  return parseCentralDirectory(records, directory.count);
}

/** List the entries of a ZIP archive. Reads only the archive's end and central directory. */
export async function readZipEntries(source: ZipSource): Promise<ZipEntry[]> {
  if (source instanceof BytesZipSource) return readZipEntriesSync(source);
  const tailStart = Math.max(0, source.size - END_OF_CENTRAL_DIRECTORY_SIZE - MAX_COMMENT_SIZE);
  const directory = findCentralDirectory(await source.read(tailStart, source.size));
  const records = await source.read(directory.offset, directory.offset + directory.size);
  return parseCentralDirectory(records, directory.count);
}

/**
 * Stream an entry's uncompressed contents.
 *
 * @throws If the entry is encrypted or uses a compression method other than stored or deflate.
 */
export async function openZipEntry(
  source: ZipSource,
  entry: ZipEntry,
): Promise<ReadableStream<Uint8Array<ArrayBuffer>>> {
  if (entry.encrypted) throw Error(`${entry.name} is encrypted, which is not supported`);
  if (entry.method !== 0 && entry.method !== 8) {
    throw Error(
      `${entry.name} uses ZIP compression method ${entry.method}, which is not supported`,
    );
  }

  const header = await source.read(
    entry.localHeaderOffset,
    entry.localHeaderOffset + LOCAL_FILE_HEADER_SIZE,
  );
  const view = dataView(header);
  if (view.getUint32(0, true) !== LOCAL_FILE_HEADER) {
    throw Error(`Corrupt ZIP archive: no local file header for ${entry.name}`);
  }
  const dataStart =
    entry.localHeaderOffset +
    LOCAL_FILE_HEADER_SIZE +
    view.getUint16(26, true) +
    view.getUint16(28, true);

  const data = source.stream(dataStart, dataStart + entry.compressedSize);
  if (entry.method === 0) return data;
  return data.pipeThrough(new DecompressionStream("deflate-raw"));
}

/** Find the end of central directory record in the last bytes of an archive. */
function findCentralDirectory(tail: Uint8Array): { offset: number; size: number; count: number } {
  const view = dataView(tail);
  for (let i = tail.length - END_OF_CENTRAL_DIRECTORY_SIZE; i >= 0; i--) {
    if (view.getUint32(i, true) !== END_OF_CENTRAL_DIRECTORY) continue;
    const count = view.getUint16(i + 10, true);
    const size = view.getUint32(i + 12, true);
    const offset = view.getUint32(i + 16, true);
    if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
      throw Error("ZIP64 archives are not supported");
    }
    return { offset, size, count };
  }
  throw Error("Not a ZIP archive: no end of central directory record");
}

/** Parse `count` central directory file headers. */
function parseCentralDirectory(records: Uint8Array, count: number): ZipEntry[] {
  const view = dataView(records);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let position = 0;
  for (let i = 0; i < count; i++) {
    if (position + 46 > records.length || view.getUint32(position, true) !== CENTRAL_FILE_HEADER) {
      throw Error("Corrupt ZIP archive: bad central directory");
    }
    const nameLength = view.getUint16(position + 28, true);
    const extraLength = view.getUint16(position + 30, true);
    const commentLength = view.getUint16(position + 32, true);
    entries.push({
      name: decoder.decode(records.subarray(position + 46, position + 46 + nameLength)),
      method: view.getUint16(position + 10, true),
      encrypted: (view.getUint16(position + 8, true) & 1) === 1,
      compressedSize: view.getUint32(position + 20, true),
      localHeaderOffset: view.getUint32(position + 42, true),
    });
    position += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

function dataView(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}
