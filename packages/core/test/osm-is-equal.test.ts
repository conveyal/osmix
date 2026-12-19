import { describe, expect, it } from "vitest";

import { Osm } from "../src/osm.ts";

function osmWithNode(id: string, nodeId: number) {
  const osm = new Osm({ id });
  osm.nodes.addNode({ id: nodeId, lon: 0, lat: 0 });
  return osm;
}

// Regression found by a TLA-ts model of @osmix/core: unbuilt datasets share an empty hash.
describe("Osm.isEqual", () => {
  it("refuses to compare a dataset that is not built", () => {
    const unbuilt = osmWithNode("unbuilt", 1);
    const empty = new Osm({ id: "empty" });

    expect(() => unbuilt.isEqual(empty)).toThrow("Osm.isEqual requires built datasets");
  });

  it("compares built datasets by content", () => {
    const a = osmWithNode("a", 1);
    const b = osmWithNode("b", 1);
    const c = osmWithNode("c", 2);
    for (const osm of [a, b, c]) osm.buildIndexes();

    expect(a.isEqual(b)).toBe(true);
    expect(a.isEqual(c)).toBe(false);
    expect(a.isEqual(null)).toBe(false);
  });
});
