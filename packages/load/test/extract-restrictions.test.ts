import { Osm } from "@osmix/core";
import type { GeoBbox2D, OsmRelation } from "@osmix/types";
import { describe, expect, it } from "vitest";

import { createExtract, type ExtractStrategy } from "../src/extract.ts";

const bbox: GeoBbox2D = [0, 0, 1, 1];
const quiet = () => {};

/** Node 1 inside the bbox, node 2 outside; ways 10 and 11 both run from 1 to 2. */
function buildOsm(relations: OsmRelation[]) {
  const osm = new Osm({ id: "source" });
  osm.nodes.addNode({ id: 1, lon: 0.5, lat: 0.5 });
  osm.nodes.addNode({ id: 2, lon: 2, lat: 2 });
  osm.ways.addWay({ id: 10, refs: [1, 2], tags: { highway: "residential" } });
  osm.ways.addWay({ id: 11, refs: [1, 2], tags: { highway: "residential" } });
  for (const relation of [...relations].sort((a, b) => a.id - b.id)) {
    osm.relations.addRelation(relation);
  }
  osm.buildIndexes();
  osm.buildSpatialIndexes();
  return osm;
}

const relationIds = (osm: Osm) => [...osm.relations.osmSorted()].map((relation) => relation.id);

describe("createExtract turn restrictions", () => {
  it.each<ExtractStrategy>(["simple", "complete_ways"])(
    "drops a restriction with a relation member whatever the relation IDs (%s)",
    (strategy) => {
      const multipolygon = (id: number): OsmRelation => ({
        id,
        tags: { type: "multipolygon" },
        members: [{ type: "way", ref: 10, role: "outer" }],
      });
      const restriction = (id: number, memberId: number): OsmRelation => ({
        id,
        tags: { type: "restriction", restriction: "no_left_turn" },
        members: [{ type: "relation", ref: memberId, role: "" }],
      });

      // The member relation comes before the restriction, then after it.
      const before = createExtract(
        buildOsm([multipolygon(20), restriction(21, 20)]),
        bbox,
        strategy,
        quiet,
      );
      const after = createExtract(
        buildOsm([multipolygon(21), restriction(20, 21)]),
        bbox,
        strategy,
        quiet,
      );

      expect(relationIds(before)).toEqual([20]);
      expect(relationIds(after)).toEqual([21]);
    },
  );

  it("leaves out a restriction nested in a multipolygon when the source lacks one of its members (smart)", () => {
    const osm = buildOsm([
      {
        id: 20,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 10, role: "outer" },
          { type: "relation", ref: 21, role: "" },
        ],
      },
      {
        id: 21,
        tags: { type: "restriction", restriction: "no_left_turn" },
        members: [
          { type: "way", ref: 11, role: "from" },
          { type: "way", ref: 98, role: "to" },
        ],
      },
    ]);

    const extract = createExtract(osm, bbox, "smart", quiet);

    expect(relationIds(extract)).toEqual([20]);
    expect(extract.relations.getById(20)?.members).toEqual([
      { type: "way", ref: 10, role: "outer" },
    ]);
  });

  it("drops a smart restriction whose member is a relation instead of emptying it", () => {
    const osm = buildOsm([
      {
        id: 20,
        tags: { type: "restriction", restriction: "no_left_turn" },
        members: [{ type: "relation", ref: 21, role: "" }],
      },
      {
        id: 21,
        tags: { type: "restriction", restriction: "no_left_turn" },
        members: [
          { type: "way", ref: 11, role: "from" },
          { type: "way", ref: 98, role: "to" },
        ],
      },
    ]);

    expect(relationIds(createExtract(osm, bbox, "smart", quiet))).toEqual([]);
  });
});
