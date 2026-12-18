import type { OsmNode, OsmRelation, OsmWay } from "@osmix/types";
import { describe, expect, it } from "vitest";

import { nodeToFeature, relationToFeature, wayToFeature } from "../src/entity-to-feature";

describe("geojson helpers", () => {
  const node0: OsmNode = { id: 1, lat: 0, lon: 0, tags: { amenity: "cafe" } };
  const node1: OsmNode = { id: 2, lat: 1, lon: 1 };
  const nodes: OsmNode[] = [node0, node1];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const refToPosition = (id: number) => {
    const node = nodeMap.get(id);
    if (!node) throw new Error(`Node ${id} not found`);
    return [node.lon, node.lat] as [number, number];
  };

  it("converts node to GeoJSON Point", () => {
    const feature = nodeToFeature(node0);
    expect(feature.type).toBe("Feature");
    expect(feature.geometry.type).toBe("Point");
    expect(feature.geometry.coordinates).toEqual([node0.lon, node0.lat]);
    expect(feature.properties).toEqual({
      id: node0.id,
      type: "node",
      ...node0.tags,
      ...node0.info,
    });
  });

  it("creates polygon for closed ways", () => {
    const way: OsmWay = {
      id: 10,
      refs: [1, 2, 1],
      tags: { area: "yes" },
    };
    const feature = wayToFeature(way, refToPosition);
    expect(feature.geometry.type).toBe("Polygon");
  });

  it("builds relation geometry collection", () => {
    // Create a way that forms a closed ring
    const way: OsmWay = {
      id: 10,
      refs: [1, 2, 1], // Closed way
      tags: { area: "yes" },
    };
    const wayMap = new Map([[way.id, way]]);
    const getWay = (wayId: number) => wayMap.get(wayId) ?? null;

    const relation: OsmRelation = {
      id: 20,
      members: [{ type: "way", ref: 10, role: "outer" }],
      tags: { type: "multipolygon" },
    };
    const feature = relationToFeature(relation, refToPosition, getWay);
    expect(feature.geometry.type).toBe("Polygon");
    if (feature.geometry.type === "Polygon") {
      expect(feature.geometry.coordinates?.[0]).toBeDefined();
      expect(feature.geometry.coordinates[0]).toHaveLength(3); // Should have 3 coordinates (closed ring)
    }
  });

  it("keeps the entity id and type when tags use those keys", () => {
    const way: OsmWay = { id: 10, refs: [1, 2, 1], tags: { area: "yes" } };
    const getWay = (wayId: number) => (wayId === way.id ? way : null);
    const relation: OsmRelation = {
      id: 20,
      members: [{ type: "way", ref: 10, role: "outer" }],
      tags: { type: "multipolygon", id: "other" },
    };
    const feature = relationToFeature(relation, refToPosition, getWay);
    expect(feature.properties.type).toBe("relation");
    expect(feature.properties.id).toBe(20);
  });

  it("types flattened tags as readable properties", () => {
    const feature = nodeToFeature({
      id: 1,
      lon: 0,
      lat: 0,
      tags: { "ref:gtfs:route_id": "agency:100" },
    });
    const routeId: string | number | boolean | undefined = feature.properties["ref:gtfs:route_id"];
    expect(routeId).toBe("agency:100");
  });
});
