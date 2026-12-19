import { describe, expect, it } from "vitest";

import { Osm } from "../src/osm.ts";

// Regressions for adds that threw after changing state, found by a TLA-ts model of @osmix/core:
// a rejected entity must leave no partial entity behind.
function osmWithNodes() {
  const osm = new Osm({ id: "rejected-adds" });
  osm.nodes.addNode({ id: 1, lon: 1, lat: 1 });
  osm.nodes.addNode({ id: 2, lon: 2, lat: 2 });
  osm.nodes.buildIndex();
  return osm;
}

const resolver = (osm: Osm) => (nodeId: number) => osm.nodes.ids.getIndexFromId(nodeId);

describe("rejected way adds", () => {
  it("leaves no partial way when addWay follows resolver-indexed ways", () => {
    const osm = osmWithNodes();
    osm.ways.addWays(
      [{ id: 10, refs: [1, 1], keys: [], vals: [] }],
      new Uint32Array(0),
      undefined,
      resolver(osm),
    );

    expect(() => osm.ways.addWay({ id: 11, refs: [1, 2] })).toThrow(
      "Directly indexed way references require a node ID resolver.",
    );
    expect(osm.ways.size).toBe(1);

    osm.ways.buildIndex();
    expect(osm.ways.getById(10)?.refs).toEqual([1, 2]);
    expect(osm.ways.getById(11)).toBeNull();
  });

  it("leaves no partial way when resolver-indexed ways follow addWay", () => {
    const osm = osmWithNodes();
    osm.ways.addWay({ id: 10, refs: [1, 2] });

    expect(() =>
      osm.ways.addWays(
        [{ id: 11, refs: [1, 1], keys: [], vals: [] }],
        new Uint32Array(0),
        undefined,
        resolver(osm),
      ),
    ).toThrow("Cannot mix unresolved and directly indexed way references.");
    expect(osm.ways.size).toBe(1);

    osm.ways.buildIndex();
    expect(osm.ways.getById(10)?.refs).toEqual([1, 2]);
  });
});

describe("rejected entity adds", () => {
  it("leaves no ID behind when tag keys and values differ in length", () => {
    const osm = new Osm({ id: "mismatched-tags" });

    expect(() => osm.nodes.addEntity(1, [0, 1], [0])).toThrow(
      "Tag keys and values must have equal length.",
    );
    expect(osm.nodes.size).toBe(0);
  });
});
