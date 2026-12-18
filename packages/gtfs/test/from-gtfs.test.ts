import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { ProgressEvent } from "@osmix/shared/progress";
import { describe, expect, test } from "vitest";

import {
  fromGtfs,
  GtfsArchive,
  type GtfsConversionOptions,
  GtfsOsmBuilder,
  isGtfsZip,
  routeTypeToOsmRoute,
  wheelchairBoardingToOsm,
} from "../src";
import { routeToTags, stopToTags } from "../src/utils";
import {
  createColonIdGtfsZip,
  createGtfsZip,
  createSharedShapeGtfsZip,
  createTestGtfsZip,
} from "./helpers";

const MONACO_GTFS_PATH = fileURLToPath(
  new URL("../../../fixtures/monaco-gtfs.zip", import.meta.url),
);
const readMonacoGtfs = () => readFile(MONACO_GTFS_PATH);

describe("routeTypeToOsmRoute", () => {
  test("maps GTFS route types to OSM route values", () => {
    expect(routeTypeToOsmRoute("0")).toBe("tram");
    expect(routeTypeToOsmRoute("1")).toBe("subway");
    expect(routeTypeToOsmRoute("2")).toBe("train");
    expect(routeTypeToOsmRoute("3")).toBe("bus");
    expect(routeTypeToOsmRoute("4")).toBe("ferry");
    expect(routeTypeToOsmRoute("5")).toBe("tram");
    expect(routeTypeToOsmRoute("6")).toBe("aerialway");
    expect(routeTypeToOsmRoute("7")).toBe("funicular");
    expect(routeTypeToOsmRoute("11")).toBe("trolleybus");
    expect(routeTypeToOsmRoute("12")).toBe("train");
  });

  test("defaults to bus for unknown types", () => {
    expect(routeTypeToOsmRoute("99")).toBe("bus");
    expect(routeTypeToOsmRoute("")).toBe("bus");
  });
});

describe("wheelchairBoardingToOsm", () => {
  test("maps wheelchair boarding values", () => {
    expect(wheelchairBoardingToOsm("1")).toBe("yes");
    expect(wheelchairBoardingToOsm("2")).toBe("no");
    expect(wheelchairBoardingToOsm("0")).toBeUndefined();
    expect(wheelchairBoardingToOsm(undefined)).toBeUndefined();
  });
});

describe("stopToTags", () => {
  test("tags regular stops as platforms", () => {
    const tags = stopToTags({
      stop_id: "stop1",
      stop_name: "Main St",
      stop_lat: "40.7128",
      stop_lon: "-74.0060",
      location_type: "0",
    });

    expect(tags["public_transport"]).toBe("platform");
    expect(tags["name"]).toBe("Main St");
  });

  test("tags stations correctly", () => {
    const tags = stopToTags({
      stop_id: "station1",
      stop_name: "Central Station",
      stop_lat: "40.7128",
      stop_lon: "-74.0060",
      location_type: "1",
    });

    expect(tags["public_transport"]).toBe("station");
  });

  test("tags entrances without public_transport tag", () => {
    const tags = stopToTags({
      stop_id: "entrance1",
      stop_name: "Station Entrance A",
      stop_lat: "40.7128",
      stop_lon: "-74.0060",
      location_type: "2",
    });

    // Entrances should have railway=subway_entrance but NOT public_transport
    expect(tags["railway"]).toBe("subway_entrance");
    expect(tags["public_transport"]).toBeUndefined();
    expect(tags["name"]).toBe("Station Entrance A");
  });

  test("tags boarding areas as platforms", () => {
    const tags = stopToTags({
      stop_id: "boarding1",
      stop_name: "Platform A",
      stop_lat: "40.7128",
      stop_lon: "-74.0060",
      location_type: "4",
    });

    expect(tags["public_transport"]).toBe("platform");
  });
});

describe("routeToTags", () => {
  test("keeps route_sort_order", () => {
    const tags = routeToTags({ route_id: "r", route_type: "3", route_sort_order: "7" });
    expect(tags["gtfs:route_sort_order"]).toBe("7");
    expect(
      routeToTags({ route_id: "r", route_type: "3" })["gtfs:route_sort_order"],
    ).toBeUndefined();
  });

  test("normalizes valid hex colors", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "1",
      route_type: "3",
      route_color: "ff0000",
      route_text_color: "FFFFFF",
    });

    expect(tags["color"]).toBe("#FF0000");
    expect(tags["text_color"]).toBe("#FFFFFF");
  });

  test("accepts colors with # prefix", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "1",
      route_type: "3",
      route_color: "#00FF00",
    });

    expect(tags["color"]).toBe("#00FF00");
  });

  test("accepts 3-character shorthand colors", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "1",
      route_type: "3",
      route_color: "F00",
    });

    expect(tags["color"]).toBe("#FF0000");
  });

  test("rejects invalid hex colors", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "1",
      route_type: "3",
      route_color: "ZZZZZZ",
      route_text_color: "not-a-color",
    });

    // Invalid colors should not be added to tags
    expect(tags["color"]).toBeUndefined();
    expect(tags["text_color"]).toBeUndefined();
  });

  test("handles missing colors", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "1",
      route_type: "3",
    });

    expect(tags["color"]).toBeUndefined();
    expect(tags["text_color"]).toBeUndefined();
  });

  test("sets route type and name correctly", () => {
    const tags = routeToTags({
      route_id: "route1",
      route_short_name: "R1",
      route_long_name: "Red Line",
      route_type: "1",
    });

    expect(tags["route"]).toBe("subway");
    expect(tags["name"]).toBe("Red Line");
    expect(tags["ref"]).toBe("R1");
  });
});

describe("GtfsArchive", () => {
  test("parses a GTFS zip file lazily", async () => {
    const zipData = await createTestGtfsZip();
    const archive = GtfsArchive.fromZip(zipData);

    // Check files are listed
    const files = archive.listFiles();
    expect(files).toContain("agency.txt");
    expect(files).toContain("stops.txt");
    expect(files).toContain("routes.txt");

    // Parse agencies on demand
    const agencies = await Array.fromAsync(archive.iter("agency.txt"));
    expect(agencies.length).toBe(1);
    expect(agencies[0]?.agency_name).toBe("Test Transit");

    // Parse stops on demand
    const stops = await Array.fromAsync(archive.iter("stops.txt"));
    expect(stops.length).toBe(3);
    expect(stops[0]?.stop_name).toBe("Main St Station");

    // Parse routes on demand
    const routes = await Array.fromAsync(archive.iter("routes.txt"));
    expect(routes.length).toBe(1);
    expect(routes[0]?.route_short_name).toBe("1");
  });

  test("parses quoted CSV fields", async () => {
    const { zipSync } = await import("fflate");
    const encoder = new TextEncoder();
    const zipData = zipSync({
      "stops.txt": encoder.encode(`stop_id,stop_name,stop_lat,stop_lon
stop1,"Main ""Central"", Downtown",40.7128,-74.0060`),
    });

    const archive = GtfsArchive.fromZip(zipData);
    const stops = await Array.fromAsync(archive.iter("stops.txt"));

    expect(stops.length).toBe(1);
    expect(stops[0]?.stop_name).toBe('Main "Central", Downtown');
  });

  test("iterates stops without loading all at once", async () => {
    const zipData = await createTestGtfsZip();
    const archive = GtfsArchive.fromZip(zipData);

    const stops = [];
    for await (const stop of archive.iter("stops.txt")) {
      stops.push(stop);
    }

    expect(stops.length).toBe(3);
    expect(stops[0]?.stop_name).toBe("Main St Station");
  });

  test("iter() returns correctly typed records", async () => {
    const zipData = await createTestGtfsZip();
    const archive = GtfsArchive.fromZip(zipData);

    // TypeScript should infer the correct type for each file
    for await (const stop of archive.iter("stops.txt")) {
      // stop is GtfsStop
      expect(stop.stop_id).toBeDefined();
      expect(stop.stop_lat).toBeDefined();
      break;
    }

    for await (const route of archive.iter("routes.txt")) {
      // route is GtfsRoute
      expect(route.route_id).toBeDefined();
      expect(route.route_type).toBeDefined();
      break;
    }

    for await (const shape of archive.iter("shapes.txt")) {
      // shape is GtfsShapePoint
      expect(shape.shape_id).toBeDefined();
      expect(shape.shape_pt_lat).toBeDefined();
      break;
    }
  });
});

describe("isGtfsZip", () => {
  test("detects GTFS zip created in tests", async () => {
    const zipData = await createTestGtfsZip();
    expect(isGtfsZip(zipData)).toBe(true);
  });

  test("detects Monaco GTFS fixture as GTFS", async () => {
    const zipData = new Uint8Array(await readMonacoGtfs());
    expect(isGtfsZip(zipData)).toBe(true);
  });

  test("returns false for non-GTFS zip", async () => {
    const encoder = new TextEncoder();
    const { zipSync } = await import("fflate");

    const bytes = zipSync({
      "readme.txt": encoder.encode("not a gtfs feed"),
      "data.csv": encoder.encode("col1,col2\n1,2\n"),
    });

    expect(isGtfsZip(bytes)).toBe(false);
  });
});

describe("fromGtfs", () => {
  test("converts GTFS to OSM with shapes", async () => {
    const zipData = await createTestGtfsZip();
    const osm = await fromGtfs(zipData, { id: "test-transit" });

    // Should have stops as nodes
    expect(osm.nodes.size).toBeGreaterThanOrEqual(3);

    // Should have route as way
    expect(osm.ways.size).toBe(1);

    // Check node tags
    const stopNodes = [];
    for (let i = 0; i < osm.nodes.size; i++) {
      const tags = osm.nodes.tags.getTags(i);
      if (tags?.["public_transport"]) {
        stopNodes.push({ index: i, tags });
      }
    }
    expect(stopNodes.length).toBe(3);

    // First stop should have correct tags
    const firstStop = stopNodes.find((n) => n.tags?.["name"] === "Main St Station");
    expect(firstStop).toBeDefined();
    expect(firstStop?.tags?.["ref"]).toBe("stop1");
    expect(firstStop?.tags?.["wheelchair"]).toBe("yes");

    // Check way tags
    const wayTags = osm.ways.tags.getTags(0);
    expect(wayTags?.["route"]).toBe("bus");
    expect(wayTags?.["ref"]).toBe("1");
    expect(wayTags?.["name"]).toBe("Downtown Express");
  });

  test("can exclude stops entirely", async () => {
    const zipData = await createTestGtfsZip();
    const osm = await fromGtfs(zipData, { id: "routes-only" }, { includeStops: false });

    // Should have only shape nodes, no stop nodes
    let stopCount = 0;
    for (let i = 0; i < osm.nodes.size; i++) {
      const tags = osm.nodes.tags.getTags(i);
      if (tags?.["public_transport"]) {
        stopCount++;
      }
    }
    expect(stopCount).toBe(0);

    // Should still have the route
    expect(osm.ways.size).toBe(1);
  });

  test("can exclude routes entirely", async () => {
    const zipData = await createTestGtfsZip();
    const osm = await fromGtfs(zipData, { id: "stops-only" }, { includeRoutes: false });

    // Should have stops
    let stopCount = 0;
    for (let i = 0; i < osm.nodes.size; i++) {
      const tags = osm.nodes.tags.getTags(i);
      if (tags?.["public_transport"]) {
        stopCount++;
      }
    }
    expect(stopCount).toBe(3);

    // Should have no routes
    expect(osm.ways.size).toBe(0);
  });

  test("creates separate ways for routes sharing the same shape", async () => {
    const zipData = await createSharedShapeGtfsZip();
    const osm = await fromGtfs(
      zipData,
      { id: "shared-shape" },
      { includeStops: false, includeTripIds: true },
    );

    // Should have 2 ways - one for each route, even though they share a shape
    expect(osm.ways.size).toBe(2);

    // Collect way tags
    const wayTagsList: Record<string, unknown>[] = [];
    for (let i = 0; i < osm.ways.size; i++) {
      const tags = osm.ways.tags.getTags(i);
      if (tags) wayTagsList.push(tags);
    }

    // Find the Red Line (route1) way
    const redLineWay = wayTagsList.find((tags) => tags["ref"] === "R1");
    expect(redLineWay).toBeDefined();
    expect(redLineWay?.["name"]).toBe("Red Line");
    expect(redLineWay?.["route"]).toBe("subway");
    expect(redLineWay?.["color"]).toBe("#FF0000");
    // Should have 2 trips (trip1 and trip2)
    expect(Number(redLineWay?.["gtfs:trip_count"])).toBe(2);
    expect(redLineWay?.["gtfs:trip_ids"]).toBe("trip1;trip2");

    // Find the Blue Express (route2) way
    const blueExpressWay = wayTagsList.find((tags) => tags["ref"] === "B2");
    expect(blueExpressWay).toBeDefined();
    expect(blueExpressWay?.["name"]).toBe("Blue Express");
    expect(blueExpressWay?.["route"]).toBe("bus");
    expect(blueExpressWay?.["color"]).toBe("#0000FF");
    // Should have 1 trip (trip3)
    expect(Number(blueExpressWay?.["gtfs:trip_count"])).toBe(1);
    expect(blueExpressWay?.["gtfs:trip_ids"]).toBe("trip3");

    // Both should reference the same shape
    expect(redLineWay?.["gtfs:shape_id"]).toBe("shared_shape");
    expect(blueExpressWay?.["gtfs:shape_id"]).toBe("shared_shape");
  });

  test("keeps routes and shapes whose ids contain colons", async () => {
    const events: ProgressEvent[] = [];
    const osm = await fromGtfs(
      createColonIdGtfsZip(),
      { id: "colon-ids" },
      { includeStops: false },
      (event) => events.push(event),
    );

    const wayTags = Array.from({ length: osm.ways.size }, (_, i) => osm.ways.tags.getTags(i));
    expect(wayTags.map((tags) => tags?.["ref:gtfs:route_id"])).toEqual(
      expect.arrayContaining(["agency:100", "plain"]),
    );
    expect(wayTags).toHaveLength(2);
    expect(wayTags.every((tags) => tags?.["gtfs:shape_id"] === "agency:shape:1")).toBe(true);
    expect(events.filter((event) => event.detail.level === "error")).toEqual([]);
  });

  test("leaves out gtfs:trip_ids unless asked", async () => {
    const osm = await fromGtfs(await createSharedShapeGtfsZip(), { id: "no-trip-ids" });
    for (let i = 0; i < osm.ways.size; i++) {
      const tags = osm.ways.tags.getTags(i);
      expect(tags?.["gtfs:trip_ids"]).toBeUndefined();
      expect(Number(tags?.["gtfs:trip_count"])).toBeGreaterThan(0);
    }
  });

  test("shares a shape's nodes across the routes that run on it", async () => {
    const osm = await fromGtfs(
      await createSharedShapeGtfsZip(),
      { id: "shared-nodes" },
      { includeStops: false },
    );
    expect(osm.ways.size).toBe(2);
    expect(osm.nodes.size).toBe(3);
    expect(Array.from(osm.ways.getByIndex(0).refs)).toEqual(
      Array.from(osm.ways.getByIndex(1).refs),
    );
  });

  test("orders shape points by shape_pt_sequence", async () => {
    const osm = await fromGtfs(
      createGtfsZip({
        "routes.txt": "route_id,route_type\nr,3",
        "trips.txt": "trip_id,route_id,service_id,shape_id\nt,r,daily,s",
        "shapes.txt": `shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
s,3,3,30
s,1,1,2
s,2,2,10`,
      }),
      { id: "ordered" },
    );
    const refs = Array.from(osm.ways.getByIndex(0).refs);
    expect(refs.map((ref) => osm.nodes.getNodeLonLat({ id: ref }))).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  test("can skip the spatial indexes", async () => {
    const zipData = await createTestGtfsZip();
    const skipped = await fromGtfs(zipData, { id: "no-spatial" }, { buildSpatialIndexes: false });
    expect(skipped.isReady()).toBe(true);
    expect(skipped.hasSpatialIndexes()).toBe(false);
    const built = await fromGtfs(zipData, { id: "spatial" });
    expect(built.hasSpatialIndexes()).toBe(true);
  });
});

const STOPS = `stop_id,stop_name,stop_lat,stop_lon
s1,One,40.0,-74.0
s2,Two,40.1,-74.1
s3,Three,40.2,-74.2
nowhere,No Coordinates,,`;
const ROUTES = `route_id,route_short_name,route_type
shaped,S,3
bridge,BB,3`;

// t1 and t2 share a pattern (listed out of order); t3 runs the same stops the other way.
const NO_SHAPES_FEED = {
  "stops.txt": STOPS,
  "routes.txt": ROUTES,
  "trips.txt": `trip_id,route_id,service_id
t1,bridge,daily
t2,bridge,daily
t3,bridge,daily`,
  "stop_times.txt": `trip_id,stop_id,stop_sequence
t1,s2,10
t1,s1,2
t2,s1,1
t2,s2,5
t3,s2,1
t3,s1,2`,
};

async function convert(files: Record<string, string>, options: GtfsConversionOptions = {}) {
  const events: ProgressEvent[] = [];
  const osm = await fromGtfs(
    createGtfsZip(files),
    { id: "test" },
    { includeTripIds: true, ...options },
    (event) => events.push(event),
  );
  const ways = Array.from({ length: osm.ways.size }, (_, index) => {
    const way = osm.ways.getByIndex(index);
    return { tags: way.tags ?? {}, refs: Array.from(way.refs) };
  });
  const errors = events
    .filter((event) => event.detail.level === "error")
    .map((event) => event.detail.msg);
  return { osm, ways, errors };
}

describe("route lines from stop sequences", () => {
  test("builds one way per stop pattern and direction when asked", async () => {
    const { osm, ways, errors } = await convert(NO_SHAPES_FEED, {
      collapseReversePatterns: false,
    });

    expect(errors).toEqual([]);
    expect(ways).toHaveLength(2);
    const stopNodeId = (name: string) => {
      for (let i = 0; i < osm.nodes.size; i++) {
        if (osm.nodes.tags.getTags(i)?.["name"] === name) return osm.nodes.ids.at(i);
      }
      throw Error(`No node named ${name}`);
    };
    const forward = ways.find((way) => Number(way.tags["gtfs:trip_count"]) === 2);
    expect(forward?.refs).toEqual([stopNodeId("One"), stopNodeId("Two")]);
    expect(forward?.tags["gtfs:geometry"]).toBe("stops");
    expect(forward?.tags["gtfs:trip_ids"]).toBe("t1;t2");
    expect(forward?.tags["gtfs:shape_id"]).toBeUndefined();
    const backward = ways.find((way) => way.tags["gtfs:trip_ids"] === "t3");
    expect(backward?.refs).toEqual([stopNodeId("Two"), stopNodeId("One")]);
  });

  test("merges a stop pattern and its reverse into one way by default", async () => {
    const { ways, errors } = await convert(NO_SHAPES_FEED);

    expect(errors).toEqual([]);
    expect(ways).toHaveLength(1);
    expect(ways[0]?.tags["gtfs:geometry"]).toBe("stops");
    expect(ways[0]?.tags["gtfs:trip_ids"]).toBe("t1;t2;t3");
    expect(Number(ways[0]?.tags["gtfs:trip_count"])).toBe(3);
  });

  test("keeps the direction seen first when merging reverse patterns", async () => {
    const { osm, ways } = await convert({
      ...NO_SHAPES_FEED,
      "trips.txt": `trip_id,route_id,service_id
t3,bridge,daily
t1,bridge,daily`,
    });
    const names = ways[0]?.refs.map((ref) => {
      const index = osm.nodes.ids.getIndexFromId(ref);
      return osm.nodes.tags.getTags(index)?.["name"];
    });
    expect(names).toEqual(["Two", "One"]);
  });

  test("builds lines from stops for trips with no usable shape", async () => {
    const { ways, errors } = await convert({
      "stops.txt": STOPS,
      "routes.txt": ROUTES,
      "trips.txt": `trip_id,route_id,service_id,shape_id
t1,shaped,daily,shape1
t2,bridge,daily,
t3,bridge,daily,missing_shape
t4,bridge,daily,one_point`,
      "stop_times.txt": `trip_id,stop_id,stop_sequence
t1,s1,1
t1,s2,2
t2,s1,1
t2,s2,2
t2,s3,3
t3,s1,1
t3,s2,2
t3,s3,3
t4,s3,1
t4,s1,2`,
      "shapes.txt": `shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
shape1,40.0,-74.0,1
shape1,40.05,-74.05,2
shape1,40.1,-74.1,3
one_point,40.0,-74.0,1`,
    });

    expect(errors).toEqual([]);
    const shaped = ways.filter((way) => way.tags["ref:gtfs:route_id"] === "shaped");
    expect(shaped.map((way) => way.tags["gtfs:geometry"])).toEqual(["shape"]);
    expect(shaped[0]?.refs).toHaveLength(3);
    const bridge = ways.filter((way) => way.tags["ref:gtfs:route_id"] === "bridge");
    expect(bridge.map((way) => [way.tags["gtfs:geometry"], way.tags["gtfs:trip_ids"]])).toEqual([
      ["stops", "t2;t3"],
      ["stops", "t4"],
    ]);
  });

  test("creates one untagged node per stop when stops are excluded", async () => {
    const { osm, ways } = await convert(
      {
        "stops.txt": STOPS,
        "routes.txt": ROUTES,
        "trips.txt": `trip_id,route_id,service_id
t1,bridge,daily
t2,bridge,daily`,
        "stop_times.txt": `trip_id,stop_id,stop_sequence
t1,s1,1
t1,s2,2
t2,s2,1
t2,s3,2`,
      },
      { includeStops: false },
    );

    expect(ways).toHaveLength(2);
    expect(osm.nodes.size).toBe(3);
    expect(osm.nodes.tags.getTags(0)).toBeUndefined();
    expect(ways[0]?.refs[1]).toBe(ways[1]?.refs[0]);
  });

  test("reports routes that get no line", async () => {
    const { ways, errors } = await convert({
      "stops.txt": STOPS,
      "routes.txt": ROUTES,
      "trips.txt": `trip_id,route_id,service_id
t1,bridge,daily
t2,ghost,daily`,
      "stop_times.txt": `trip_id,stop_id,stop_sequence
t1,s1,1
t1,nowhere,2
t2,s1,1
t2,s2,2`,
    });

    expect(ways).toEqual([]);
    expect(errors).toEqual([
      "Skipped trips of routes missing from routes.txt: ghost",
      "No line could be built for routes (no usable shape, and fewer than 2 stops with coordinates): bridge",
    ]);
  });
});

describe("GtfsOsmBuilder", () => {
  test("can be used for step-by-step conversion", async () => {
    const zipData = await createTestGtfsZip();
    const archive = GtfsArchive.fromZip(zipData);

    const stops = await Array.fromAsync(archive.iter("stops.txt"));
    const routes = await Array.fromAsync(archive.iter("routes.txt"));

    expect(stops.length).toBe(3);
    expect(routes.length).toBe(1);

    const builder = new GtfsOsmBuilder({ id: "manual-test" });
    await builder.processStops(archive);
    await builder.processRoutes(archive);
    const osm = builder.buildOsm();

    expect(osm.nodes.size).toBeGreaterThanOrEqual(3);
    expect(osm.ways.size).toBe(1);
  });
});

describe("Monaco GTFS fixture", () => {
  test("parses Monaco GTFS archive", async () => {
    const zipData = await readMonacoGtfs();
    const archive = GtfsArchive.fromZip(zipData);

    // Check expected files exist
    expect(archive.hasFile("agency.txt")).toBe(true);
    expect(archive.hasFile("stops.txt")).toBe(true);
    expect(archive.hasFile("routes.txt")).toBe(true);
    expect(archive.hasFile("shapes.txt")).toBe(true);
    expect(archive.hasFile("trips.txt")).toBe(true);
    expect(archive.hasFile("stop_times.txt")).toBe(true);

    // Parse agency
    const agencies = await Array.fromAsync(archive.iter("agency.txt"));
    expect(agencies.length).toBe(1);

    // Parse stops
    const stops = await Array.fromAsync(archive.iter("stops.txt"));
    expect(stops.length).toBe(98);

    // Parse routes
    const routes = await Array.fromAsync(archive.iter("routes.txt"));
    expect(routes.length).toBe(15);
  });

  test("converts Monaco GTFS to OSM with routes only", async () => {
    const zipData = await readMonacoGtfs();

    // Only include routes (no stops) to test shapes parsing
    const osm = await fromGtfs(zipData, { id: "monaco-routes" }, { includeStops: false });

    // Should have routes as ways (one per shape+route pair, not per trip)
    // Previously 271 when grouping by shape only, now 315 with shape+route pairs
    expect(osm.ways.size).toBe(315);

    // Check a route has proper tags
    const wayTags = osm.ways.tags.getTags(0);
    expect(wayTags?.["route"]).toBeDefined();
  });

  test("converts Monaco GTFS to OSM with stops only", async () => {
    const zipData = await readMonacoGtfs();

    // Only include stops (no routes)
    const osm = await fromGtfs(zipData, { id: "monaco-stops" }, { includeRoutes: false });

    // Should have stops as nodes
    expect(osm.nodes.size).toBeGreaterThan(0);

    // No routes
    expect(osm.ways.size).toBe(0);

    // Check a stop has proper tags
    let foundStop = false;
    for (let i = 0; i < osm.nodes.size; i++) {
      const tags = osm.nodes.tags.getTags(i);
      if (tags?.["public_transport"]) {
        foundStop = true;
        expect(tags["name"]).toBeDefined();
        break;
      }
    }
    expect(foundStop).toBe(true);
  });

  test("converts full Monaco GTFS to OSM", async () => {
    const zipData = await readMonacoGtfs();

    const osm = await fromGtfs(zipData, { id: "monaco-full" });

    // Should have both stops and routes
    expect(osm.nodes.size).toBeGreaterThan(0);
    expect(osm.ways.size).toBeGreaterThan(0);
  });
});
