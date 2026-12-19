import { describe, expect, it } from "vitest";

import { osmBlockToPbfBlobBytes } from "../src/blocks-to-pbf";
import { readOsmPbf } from "../src/pbf-to-blocks";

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
});
