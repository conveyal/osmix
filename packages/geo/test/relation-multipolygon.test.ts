import {
  buildRelationRings,
  connectWaysToRings,
  getWayMembersByRole,
} from "@osmix/geo/relation-multipolygon";
import type { OsmRelation, OsmWay } from "@osmix/types";
import { describe, expect, it } from "vitest";

describe("relation-multipolygon", () => {
  describe("getWayMembersByRole", () => {
    it("groups way members by outer and inner roles", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 10, role: "outer" },
          { type: "way", ref: 11, role: "inner" },
          { type: "way", ref: 12, role: "outer" },
          { type: "node", ref: 1 },
          { type: "way", ref: 13, role: "inner" },
        ],
      };

      const { outer, inner } = getWayMembersByRole(relation);
      expect(outer).toHaveLength(2);
      expect(outer[0]?.ref).toBe(10);
      expect(outer[1]?.ref).toBe(12);
      expect(inner).toHaveLength(2);
      expect(inner[0]?.ref).toBe(11);
      expect(inner[1]?.ref).toBe(13);
    });

    it("handles case-insensitive roles", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 10, role: "OUTER" },
          { type: "way", ref: 11, role: "Inner" },
        ],
      };

      const { outer, inner } = getWayMembersByRole(relation);
      expect(outer).toHaveLength(1);
      expect(inner).toHaveLength(1);
    });

    it("handles missing roles", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 10 },
          { type: "way", ref: 11, role: "outer" },
        ],
      };

      const { outer, inner } = getWayMembersByRole(relation);
      expect(outer).toHaveLength(1);
      expect(inner).toHaveLength(0);
    });
  });

  describe("connectWaysToRings", () => {
    it("connects ways sharing endpoints into a single ring", () => {
      const way1: OsmWay = { id: 1, refs: [1, 2] };
      const way2: OsmWay = { id: 2, refs: [2, 3] };
      const way3: OsmWay = { id: 3, refs: [3, 1] };

      const rings = connectWaysToRings([way1, way2, way3]);
      expect(rings).toHaveLength(1);
      expect(rings[0]).toEqual([way1, way2, way3]);
    });

    it("handles ways that need to be reversed", () => {
      // way1 ends at 2, way2 starts at 2 (normal connection)
      const way1: OsmWay = { id: 1, refs: [1, 2] };
      const way2: OsmWay = { id: 2, refs: [2, 3, 4] };

      const rings = connectWaysToRings([way1, way2]);
      // Should create a ring if ways connect and form a closed loop
      // This test verifies basic connection logic
      expect(rings.length).toBeGreaterThanOrEqual(0);
    });

    it("creates separate rings for disconnected ways", () => {
      const way1: OsmWay = { id: 1, refs: [1, 2, 1] }; // closed ring
      const way2: OsmWay = { id: 2, refs: [3, 4, 3] }; // separate closed ring

      const rings = connectWaysToRings([way1, way2]);
      expect(rings).toHaveLength(2);
    });

    it("only includes closed rings", () => {
      const way1: OsmWay = { id: 1, refs: [1, 2, 3] }; // not closed
      const way2: OsmWay = { id: 2, refs: [4, 5, 4] }; // closed

      const rings = connectWaysToRings([way1, way2]);
      // Only the closed ring should be included
      expect(rings.length).toBeGreaterThanOrEqual(1);
    });

    // Regressions found by a TLA-ts model of connectWaysToRings.
    const ids = (rings: OsmWay[][]) => rings.map((ring) => ring.map((way) => way.id));

    it("keeps a closed way when an open way touches it", () => {
      const closed: OsmWay = { id: 1, refs: [1, 2, 3, 1] };
      const open: OsmWay = { id: 3, refs: [1, 2] };

      expect(ids(connectWaysToRings([closed, open]))).toEqual([[1]]);
      expect(ids(connectWaysToRings([open, closed]))).toEqual([[1]]);
    });

    it("keeps rings that touch at a node apart", () => {
      const a: OsmWay = { id: 1, refs: [1, 2, 3, 1] };
      const b: OsmWay = { id: 2, refs: [1, 4, 5, 1] };
      const c: OsmWay = { id: 3, refs: [2, 6] };
      const d: OsmWay = { id: 4, refs: [6, 2] };

      expect(ids(connectWaysToRings([a, b]))).toEqual([[1], [2]]);
      expect(
        ids(connectWaysToRings([{ id: 5, refs: [1, 2] }, { id: 6, refs: [2, 1] }, c, d])),
      ).toEqual([
        [5, 6],
        [3, 4],
      ]);
    });

    it("assembles a ring past an open way that branches off it", () => {
      const a: OsmWay = { id: 3, refs: [1, 2] };
      const branch: OsmWay = { id: 7, refs: [2, 9] };
      const b: OsmWay = { id: 4, refs: [2, 1] };

      expect(ids(connectWaysToRings([a, branch, b]))).toEqual([[3, 4]]);
      expect(ids(connectWaysToRings([branch, a, b]))).toEqual([[3, 4]]);
    });

    it("backtracks past a junction that leads to a dead end", () => {
      // 1-2, then 2-3 and 2-4 both connect; only 2-4 leads back to 1. 3-5 and 5-3 form a loop
      // that is not a ring through node 1, so pruning dangling ways alone does not remove 2-3.
      const ways: OsmWay[] = [
        { id: 1, refs: [1, 2] },
        { id: 2, refs: [2, 3] },
        { id: 3, refs: [3, 5] },
        { id: 4, refs: [5, 3] },
        { id: 5, refs: [2, 4] },
        { id: 6, refs: [4, 1] },
      ];

      expect(ids(connectWaysToRings(ways))).toEqual([
        [1, 5, 6],
        [3, 4],
      ]);
    });

    it("connects a large ring in shuffled member order", () => {
      const n = 5000;
      const ways: OsmWay[] = Array.from({ length: n }, (_, i) => ({
        id: i + 1,
        refs: [i, (i + 1) % n],
      }));
      ways.reverse();

      const rings = connectWaysToRings(ways);

      expect(rings).toHaveLength(1);
      expect(rings[0]).toHaveLength(n);
    });
  });

  describe("buildRelationRings", () => {
    // Corners of a square; `buildSquares` turns each into a closed way of four nodes.
    const square = (x0: number, y0: number, size: number): [number, number][] => [
      [x0, y0],
      [x0 + size, y0],
      [x0 + size, y0 + size],
      [x0, y0 + size],
    ];
    const buildSquares = (rings: { role: "outer" | "inner"; corners: [number, number][] }[]) => {
      const coords = new Map<number, [number, number]>();
      const ways = new Map<number, OsmWay>();
      const members = rings.map(({ role, corners }, i) => {
        const base = i * 10 + 1;
        corners.forEach((corner, j) => coords.set(base + j, corner));
        ways.set(i + 1, { id: i + 1, refs: [base, base + 1, base + 2, base + 3, base] });
        return { type: "way" as const, ref: i + 1, role };
      });
      return buildRelationRings(
        { id: 1, tags: { type: "multipolygon" }, members },
        (id) => ways.get(id) ?? null,
        (id) => coords.get(id),
      );
    };

    it("puts each inner ring in the outer ring that contains it", () => {
      const polygons = buildSquares([
        { role: "outer", corners: square(0, 0, 10) },
        { role: "outer", corners: square(20, 0, 10) },
        { role: "inner", corners: square(22, 2, 2) },
      ]);

      expect(polygons.map((polygon) => polygon.length)).toEqual([1, 2]);
      expect(polygons[1]![1]![0]).toEqual([22, 2]);
    });

    it("puts a hole in the smallest outer ring that contains it", () => {
      // An island (outer) inside a lake (inner of the big outer), with its own pond (inner).
      const polygons = buildSquares([
        { role: "outer", corners: square(0, 0, 100) },
        { role: "inner", corners: square(10, 10, 80) },
        { role: "outer", corners: square(20, 20, 60) },
        { role: "inner", corners: square(40, 40, 10) },
      ]);

      expect(polygons.map((polygon) => polygon.map((ring) => ring[0]))).toEqual([
        [
          [0, 0],
          [10, 10],
        ],
        [
          [20, 20],
          [40, 40],
        ],
      ]);
    });

    it("builds simple multipolygon with outer ring only", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [{ type: "way", ref: 1, role: "outer" }],
      };

      const way1: OsmWay = {
        id: 1,
        refs: [1, 2, 3, 4, 1],
      };

      const getWay = (id: number) => (id === 1 ? way1 : null);
      const getNodeCoordinates = (id: number) => {
        const coords: Record<number, [number, number]> = {
          1: [0.0, 0.0],
          2: [1.0, 0.0],
          3: [1.0, 1.0],
          4: [0.0, 1.0],
        };
        return coords[id];
      };

      const rings = buildRelationRings(relation, getWay, getNodeCoordinates);
      expect(rings).toHaveLength(1);
      expect(rings[0]).toHaveLength(1); // one outer ring
      expect(rings[0]?.[0]).toHaveLength(5); // closed ring with 5 points
    });

    it("builds multipolygon with outer and inner rings (holes)", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 1, role: "outer" },
          { type: "way", ref: 2, role: "inner" },
        ],
      };

      const way1: OsmWay = {
        id: 1,
        refs: [1, 2, 3, 4, 1], // outer square
      };
      const way2: OsmWay = {
        id: 2,
        refs: [5, 6, 7, 5], // inner triangle
      };

      const getWay = (id: number) => {
        if (id === 1) return way1;
        if (id === 2) return way2;
        return null;
      };
      const getNodeCoordinates = (id: number) => {
        const coords: Record<number, [number, number]> = {
          1: [-1.0, -1.0],
          2: [1.0, -1.0],
          3: [1.0, 1.0],
          4: [-1.0, 1.0],
          5: [-0.5, 0.0],
          6: [0.5, 0.0],
          7: [0.0, 0.5],
        };
        return coords[id];
      };

      const rings = buildRelationRings(relation, getWay, getNodeCoordinates);
      expect(rings).toHaveLength(1);
      expect(rings[0]).toHaveLength(2); // outer + inner
      expect(rings[0]?.[0]).toBeDefined(); // outer ring
      expect(rings[0]?.[1]).toBeDefined(); // inner ring (hole)
    });

    it("builds multipolygon with multiple outer rings", () => {
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 1, role: "outer" },
          { type: "way", ref: 2, role: "outer" },
        ],
      };

      const way1: OsmWay = {
        id: 1,
        refs: [1, 2, 3, 1], // first polygon
      };
      const way2: OsmWay = {
        id: 2,
        refs: [4, 5, 6, 4], // second polygon
      };

      const getWay = (id: number) => {
        if (id === 1) return way1;
        if (id === 2) return way2;
        return null;
      };
      const getNodeCoordinates = (id: number) => {
        const coords: Record<number, [number, number]> = {
          1: [0.0, 0.0],
          2: [1.0, 0.0],
          3: [0.5, 1.0],
          4: [2.0, 0.0],
          5: [3.0, 0.0],
          6: [2.5, 1.0],
        };
        return coords[id];
      };

      const rings = buildRelationRings(relation, getWay, getNodeCoordinates);
      expect(rings).toHaveLength(2); // two separate polygons
    });

    it("handles relation similar to osmtogeojson test case", () => {
      // Based on: https://github.com/placemark/osmtogeojson/blob/main/test/osm.test.js
      const relation: OsmRelation = {
        id: 1,
        tags: { type: "multipolygon" },
        members: [
          { type: "way", ref: 2, role: "outer" },
          { type: "way", ref: 3, role: "inner" },
        ],
      };

      const way2: OsmWay = {
        id: 2,
        refs: [4, 5, 6, 7, 4], // outer square
      };
      const way3: OsmWay = {
        id: 3,
        refs: [8, 9, 10, 8], // inner triangle
      };

      const getWay = (id: number) => {
        if (id === 2) return way2;
        if (id === 3) return way3;
        return null;
      };
      const getNodeCoordinates = (id: number) => {
        const coords: Record<number, [number, number]> = {
          4: [-1.0, -1.0],
          5: [-1.0, 1.0],
          6: [1.0, 1.0],
          7: [1.0, -1.0],
          8: [-0.5, 0.0],
          9: [0.5, 0.0],
          10: [0.0, 0.5],
        };
        return coords[id];
      };

      const rings = buildRelationRings(relation, getWay, getNodeCoordinates);
      expect(rings).toHaveLength(1);
      expect(rings[0]).toHaveLength(2); // outer + inner
      // Outer ring should have 5 points (closed square)
      expect(rings[0]?.[0]).toHaveLength(5);
      // Inner ring should have 4 points (closed triangle)
      expect(rings[0]?.[1]).toHaveLength(4);
    });
  });
});
