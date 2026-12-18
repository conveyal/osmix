import { zipSync } from "fflate";
import { describe, expect, test } from "vitest";

import { fromGtfs, GtfsArchive } from "../src";
import { BytesZipSource, openZipEntry, readZipEntriesSync } from "../src/zip";

const encoder = new TextEncoder();
const STOPS = "stop_id,stop_name,stop_lat,stop_lon\ns1,One,1,2\ns2,Two,3,4\n";

async function readText(stream: ReadableStream<Uint8Array<ArrayBuffer>>) {
  return new Response(stream).text();
}

async function stopNames(archive: GtfsArchive) {
  const names: string[] = [];
  for await (const stop of archive.iter("stops.txt")) names.push(stop.stop_name);
  return names;
}

/** Set a 16-bit field of the first central directory header. */
function patchCentralDirectory(zip: Uint8Array, offset: number, value: number) {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const eocd = zip.length - 22;
  const directory = view.getUint32(eocd + 16, true);
  view.setUint16(directory + offset, value, true);
  return zip;
}

describe("ZIP reader", () => {
  test("reads stored and deflated entries", async () => {
    for (const level of [0, 6] as const) {
      const zip = zipSync({ "stops.txt": encoder.encode(STOPS) }, { level });
      const source = new BytesZipSource(zip);
      const [entry] = readZipEntriesSync(source);
      expect(entry?.method).toBe(level === 0 ? 0 : 8);
      expect(await readText(await openZipEntry(source, entry!))).toBe(STOPS);
    }
  });

  test("finds files inside a directory", async () => {
    const zip = zipSync({ "feed/stops.txt": encoder.encode(STOPS) });
    expect(await stopNames(GtfsArchive.fromZip(zip))).toEqual(["One", "Two"]);
  });

  test("reads bytes backed by a SharedArrayBuffer", async () => {
    const zip = zipSync({ "stops.txt": encoder.encode(STOPS) }, { level: 0 });
    const shared = new Uint8Array(new SharedArrayBuffer(zip.length));
    shared.set(zip);
    expect(await stopNames(GtfsArchive.fromZip(shared))).toEqual(["One", "Two"]);
  });

  test("reads a file larger than one stream chunk", async () => {
    const rows = Array.from({ length: 20_000 }, (_, i) => `s${i},Stop ${i},1,2`).join("\n");
    const zip = zipSync({
      "stops.txt": encoder.encode(`stop_id,stop_name,stop_lat,stop_lon\n${rows}`),
    });
    const names = await stopNames(GtfsArchive.fromZip(zip));
    expect(names).toHaveLength(20_000);
    expect(names.at(-1)).toBe("Stop 19999");
  });

  test("can stop reading early and read the file again", async () => {
    const zip = zipSync({ "stops.txt": encoder.encode(STOPS) });
    const archive = GtfsArchive.fromZip(zip);
    for await (const stop of archive.iter("stops.txt")) {
      expect(stop.stop_name).toBe("One");
      break;
    }
    expect(await stopNames(archive)).toEqual(["One", "Two"]);
  });

  test("rejects data that is not a ZIP archive", () => {
    expect(() => GtfsArchive.fromZip(encoder.encode("stop_id,stop_name"))).toThrow(
      "Not a ZIP archive",
    );
  });

  test("rejects ZIP64 archives", () => {
    const zip = zipSync({ "stops.txt": encoder.encode(STOPS) });
    const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    view.setUint32(zip.length - 22 + 16, 0xffffffff, true);
    expect(() => GtfsArchive.fromZip(zip)).toThrow("ZIP64 archives are not supported");
  });

  test("rejects unsupported compression methods and encrypted entries when read", async () => {
    const method = patchCentralDirectory(zipSync({ "stops.txt": encoder.encode(STOPS) }), 10, 12);
    await expect(stopNames(GtfsArchive.fromZip(method))).rejects.toThrow(
      "stops.txt uses ZIP compression method 12, which is not supported",
    );
    const encrypted = patchCentralDirectory(zipSync({ "stops.txt": encoder.encode(STOPS) }), 8, 1);
    await expect(stopNames(GtfsArchive.fromZip(encrypted))).rejects.toThrow(
      "stops.txt is encrypted, which is not supported",
    );
  });

  test("reads a Blob in slices, never whole", async () => {
    // Larger than the 64 KiB read from the end of the archive, stored so it stays large.
    const notes = encoder.encode("x".repeat(200_000));
    const zip = zipSync({ "notes.txt": notes, "stops.txt": encoder.encode(STOPS) }, { level: 0 });
    const slices: [number, number][] = [];
    class SliceOnlyBlob extends Blob {
      override slice(start?: number, end?: number, contentType?: string) {
        slices.push([start ?? 0, end ?? this.size]);
        return super.slice(start, end, contentType);
      }
      override arrayBuffer(): Promise<ArrayBuffer> {
        throw Error("read the whole blob");
      }
      override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
        throw Error("streamed the whole blob");
      }
    }

    const archive = await GtfsArchive.open(new SliceOnlyBlob([zip]));
    expect(archive.listFiles()).toEqual(["notes.txt", "stops.txt"]);
    expect(await stopNames(archive)).toEqual(["One", "Two"]);
    expect(slices.every(([start, end]) => end - start < zip.length)).toBe(true);
  });

  test("converts a Blob or File the same as bytes", async () => {
    const zip = zipSync({
      "stops.txt": encoder.encode(STOPS),
      "routes.txt": encoder.encode("route_id,route_type\nr,3"),
      "trips.txt": encoder.encode("trip_id,route_id,service_id\nt,r,daily"),
      "stop_times.txt": encoder.encode("trip_id,stop_id,stop_sequence\nt,s1,1\nt,s2,2"),
    });
    const fromBytes = await fromGtfs(zip, { id: "bytes" });
    for (const input of [new Blob([zip]), new File([zip], "feed.zip")]) {
      const osm = await fromGtfs(input, { id: "blob" });
      expect(osm.nodes.size).toBe(fromBytes.nodes.size);
      expect(osm.ways.size).toBe(fromBytes.ways.size);
    }
  });

  test("rejects a Blob that is not a ZIP archive", async () => {
    await expect(GtfsArchive.open(new Blob(["stop_id,stop_name"]))).rejects.toThrow(
      "Not a ZIP archive",
    );
  });
});
