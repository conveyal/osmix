/**
 * Lazy GTFS archive parser with streaming CSV support.
 *
 * Only parses CSV files when they are accessed, not upfront. Each file is inflated as it is
 * read and parsed row by row, so even a large stop_times.txt is never held in memory whole.
 *
 * @module
 */

import { CsvParseStream } from "./csv-parse-stream.ts";
import type {
  GtfsAgency,
  GtfsRoute,
  GtfsShapePoint,
  GtfsStop,
  GtfsStopTime,
  GtfsTrip,
} from "./types.ts";
import {
  BytesZipSource,
  openZipEntry,
  readZipEntriesSync,
  type ZipEntry,
  type ZipSource,
} from "./zip.ts";

/**
 * Map of GTFS filenames to their record types.
 */
export interface GtfsFileTypeMap {
  "agency.txt": GtfsAgency;
  "stops.txt": GtfsStop;
  "routes.txt": GtfsRoute;
  "trips.txt": GtfsTrip;
  "stop_times.txt": GtfsStopTime;
  "shapes.txt": GtfsShapePoint;
}

/** Valid GTFS filenames that can be parsed. */
export type GtfsFileName = keyof GtfsFileTypeMap;

/**
 * Lazy GTFS archive that only parses files on demand.
 *
 * Files are read from the zip and parsed only when their
 * corresponding iterator is called for the first time.
 * Iterators yield typed rows one record at a time.
 */
const REQUIRED_GTFS_FILES = [
  "agency.txt",
  "stops.txt",
  "routes.txt",
  "trips.txt",
  "stop_times.txt",
];

export class GtfsArchive {
  private source: ZipSource;
  private entries: Map<string, ZipEntry>;

  private constructor(source: ZipSource, entries: ZipEntry[]) {
    this.source = source;
    this.entries = new Map();
    for (const entry of entries) {
      // Remove directory prefix and store by filename
      const name = entry.name.replace(/^.*\//, "");
      if (name.endsWith(".txt")) this.entries.set(name, entry);
    }
  }

  /**
   * Create a GtfsArchive from zip data.
   *
   * @throws If the data is not a ZIP archive, or is a ZIP64 archive.
   */
  static fromZip(zipData: ArrayBuffer | Uint8Array): GtfsArchive {
    const bytes = zipData instanceof Uint8Array ? zipData : new Uint8Array(zipData);
    const source = new BytesZipSource(bytes);
    return new GtfsArchive(source, readZipEntriesSync(source));
  }

  /**
   * Check if a file exists in the archive.
   */
  hasFile(filename: string): boolean {
    return this.entries.has(filename);
  }

  /**
   * Whether the archive has every file the GTFS specification requires: agency.txt,
   * stops.txt, routes.txt, trips.txt and stop_times.txt. Names are compared without case.
   */
  hasRequiredFiles(): boolean {
    const names = new Set(this.listFiles().map((name) => name.toLowerCase()));
    return REQUIRED_GTFS_FILES.every((name) => names.has(name));
  }

  /**
   * List all files in the archive.
   */
  listFiles(): string[] {
    return Array.from(this.entries.keys());
  }

  /**
   * Stream parse a CSV file, yielding typed records one at a time.
   *
   * The return type is automatically inferred based on the filename:
   * - `"stops.txt"` → `AsyncGenerator<GtfsStop>`
   * - `"routes.txt"` → `AsyncGenerator<GtfsRoute>`
   * - `"shapes.txt"` → `AsyncGenerator<GtfsShapePoint>`
   * - etc.
   *
   * @param filename - The GTFS filename to parse (e.g., "stops.txt")
   * @returns An async generator yielding typed records
   *
   * @example
   * ```ts
   * for await (const stop of archive.iter("stops.txt")) {
   *   console.log(stop.stop_name) // TypeScript knows this is GtfsStop
   * }
   * ```
   */
  async *iter<F extends GtfsFileName>(
    filename: F,
  ): AsyncGenerator<GtfsFileTypeMap[F], void, unknown> {
    const entry = this.entries.get(filename);
    if (!entry) return;

    const bytes = await openZipEntry(this.source, entry);
    const csvStream = bytes
      .pipeThrough(new TextDecoderStream())
      .pipeThrough(new CsvParseStream({ skipFirstRow: true }));

    const reader = csvStream.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        yield value as unknown as GtfsFileTypeMap[F];
      }
    } finally {
      // Stop inflating and parsing when the caller stops early.
      await reader.cancel();
      reader.releaseLock();
    }
  }
}
