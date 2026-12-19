import { describe, expect, it } from "vitest";

import { osmBlockToPbfBlobBytes } from "../src/blocks-to-pbf";
import { readOsmPbf } from "../src/pbf-to-blocks";
import type { OsmPbfBlock } from "../src/proto/osmformat";
import { concatUint8 } from "../src/utils";

const header = { required_features: ["OsmSchema-V0.6"], optional_features: [] };

/** Write a header and one primitive block, then read the block back. */
async function roundTripBlock(block: OsmPbfBlock): Promise<OsmPbfBlock> {
  const bytes = concatUint8(
    await osmBlockToPbfBlobBytes(header),
    await osmBlockToPbfBlobBytes(block),
  );
  const { blocks } = await readOsmPbf(bytes);
  const read = await blocks.next();
  if (read.done) throw Error("No primitive block was read");
  return read.value;
}

describe("encode round trip", () => {
  it("reads back the header bbox that was written", async () => {
    // Each of these degrees * 1e9 lands just below a whole number.
    const bbox = { left: 136.8517226, right: 137.2595974, top: 43.7247, bottom: -137.2595974 };
    const bytes = await osmBlockToPbfBlobBytes({
      required_features: ["OsmSchema-V0.6"],
      optional_features: [],
      bbox,
    });
    const { header } = await readOsmPbf(bytes);
    expect(header.bbox).toEqual(bbox);
  });

  it.each([31, 62, -31, -1_000_000_031])(
    "reads back a lat_offset and lon_offset of %i nanodegrees",
    async (nano) => {
      const read = await roundTripBlock({
        stringtable: [],
        primitivegroup: [],
        lat_offset: nano * 1e-9,
        lon_offset: nano * 1e-9,
      });
      expect(Math.round((read.lat_offset ?? 0) / 1e-9)).toBe(nano);
      expect(Math.round((read.lon_offset ?? 0) / 1e-9)).toBe(nano);
    },
  );

  it.each([55, 57, 100])("reads back a granularity of %i nanodegrees", async (granularity) => {
    const read = await roundTripBlock({
      stringtable: [],
      primitivegroup: [],
      granularity: 1e9 / granularity,
    });
    expect(1e9 / (read.granularity ?? 1e7)).toBeCloseTo(granularity, 9);
  });

  it("reads back a deleted way's visible: false", async () => {
    const read = await roundTripBlock({
      stringtable: [],
      primitivegroup: [
        {
          nodes: [],
          ways: [{ id: 1, keys: [], vals: [], refs: [1, 1], info: { version: 2, visible: false } }],
          relations: [],
        },
      ],
    });
    expect(read.primitivegroup[0]?.ways[0]?.info?.visible).toBe(false);
  });
});
