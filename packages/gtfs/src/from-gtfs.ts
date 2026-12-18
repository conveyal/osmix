/**
 * GTFS to OSM conversion utilities.
 *
 * Imports GTFS transit feeds into Osm indexes, mapping:
 * - Stops → Nodes with transit tags
 * - Routes → Ways with shape geometry, or a line through the stops when a trip has no shape
 *
 * Uses lazy, on-demand parsing - files are only parsed when needed.
 *
 * @module
 */

import { Osm, type OsmOptions } from "@osmix/core";
import { logProgress, type ProgressEvent, progressEvent } from "@osmix/shared/progress";
import type { OsmTags } from "@osmix/types";

import { GtfsArchive, type GtfsZipInput } from "./gtfs-archive.ts";
import type { GtfsConversionOptions } from "./types.ts";
import { routeToTags, stopToTags } from "./utils.ts";

/**
 * Create an Osm index from a zipped GTFS file.
 *
 * Parses the GTFS zip lazily - only reading files when needed.
 * Converts stops and routes to OSM entities:
 * - Stops become nodes with transit-related tags
 * - Routes become ways: one per shape, and one per stop pattern for trips with no usable
 *   shape (see `GtfsOsmBuilder.processRoutes`)
 *
 * @param zipData - The GTFS zip file as bytes, or as a `Blob`/`File`, which is read in slices
 *   so the whole zip is never held in memory
 * @param options - Osm index options (id, header)
 * @param gtfsOptions - GTFS conversion options
 * @param onProgress - Progress callback for UI feedback
 * @returns Populated Osm index with built indexes
 *
 * @example
 * ```ts
 * import { fromGtfs } from "@osmix/gtfs"
 *
 * const response = await fetch("https://example.com/gtfs.zip")
 * const zipData = await response.arrayBuffer()
 * const osm = await fromGtfs(zipData, { id: "transit" })
 *
 * console.log(`Imported ${osm.nodes.size} stops`)
 * ```
 */
export async function fromGtfs(
  zipData: GtfsZipInput,
  options: Partial<OsmOptions> = {},
  gtfsOptions: GtfsConversionOptions = {},
  onProgress: (progress: ProgressEvent) => void = logProgress,
): Promise<Osm> {
  onProgress(progressEvent("Opening GTFS archive..."));
  const archive = await GtfsArchive.open(zipData);
  const builder = new GtfsOsmBuilder(options, onProgress);
  if (gtfsOptions.includeStops ?? true) {
    await builder.processStops(archive);
  }

  if (gtfsOptions.includeRoutes ?? true) {
    await builder.processRoutes(archive, {
      includeTripIds: gtfsOptions.includeTripIds,
      collapseReversePatterns: gtfsOptions.collapseReversePatterns,
    });
  }

  return builder.buildOsm({ buildSpatialIndexes: gtfsOptions.buildSpatialIndexes });
}

/**
 * Builder class for converting GTFS data to OSM entities.
 *
 * Uses lazy parsing - only reads GTFS files when needed.
 */
export class GtfsOsmBuilder {
  private osm: Osm;
  private onProgress: (progress: ProgressEvent) => void;

  private nextNodeId = -1;
  private nextWayId = -1;

  // Map GTFS stop_id to OSM node ID
  private stopIdToNodeId = new Map<string, number>();
  // Map GTFS shape_id to the OSM node IDs of its points, shared by every way on the shape
  private shapeIdToNodeIds = new Map<string, number[]>();
  // Whether processStops ran, so every stop with coordinates already has a node
  private stopsProcessed = false;
  // Stop coordinates as [lon, lat], loaded only when lines need stops that have no node
  private stopCoordinates: Map<string, [number, number]> | undefined;

  constructor(
    osmOptions: Partial<OsmOptions> = {},
    onProgress: (progress: ProgressEvent) => void = logProgress,
  ) {
    this.osm = new Osm(osmOptions);
    this.onProgress = onProgress;
  }

  /**
   * Process GTFS stops into OSM nodes.
   * Uses streaming iteration to avoid loading all stops at once.
   */
  async processStops(archive: GtfsArchive) {
    let count = 0;

    this.onProgress(progressEvent("Processing stops..."));

    for await (const stop of archive.iter("stops.txt")) {
      const lat = Number.parseFloat(stop.stop_lat);
      const lon = Number.parseFloat(stop.stop_lon);

      if (Number.isNaN(lat) || Number.isNaN(lon)) continue;

      const tags = stopToTags(stop);
      const nodeId = this.nextNodeId--;

      this.osm.nodes.addNode({
        id: nodeId,
        lat,
        lon,
        tags,
      });

      this.stopIdToNodeId.set(stop.stop_id, nodeId);
      count++;

      if (count % 1000 === 0) {
        this.onProgress(progressEvent(`Processed ${count} stops...`));
      }
    }

    this.stopsProcessed = true;
    this.onProgress(progressEvent(`Added ${count} stops as nodes`));
  }

  /**
   * Process GTFS routes into OSM ways.
   *
   * Each trip's line comes from its shape in shapes.txt. A trip with no `shape_id`, or whose
   * shape is missing or has fewer than 2 valid points, gets a line through its stops instead,
   * in stop_times.txt order. Creates one way per (route, shape) pair and one per (route,
   * stop pattern), so each route gets its own way with correct metadata even when routes
   * share geometry. Routes that end up with no way are reported through `onProgress`.
   *
   * @param archive - The GTFS archive
   * @param options - `includeTripIds` adds a `gtfs:trip_ids` tag to each way.
   *   `collapseReversePatterns` (default true) merges a stop pattern and its exact reverse.
   */
  async processRoutes(
    archive: GtfsArchive,
    options: Pick<GtfsConversionOptions, "includeTripIds" | "collapseReversePatterns"> = {},
  ) {
    this.onProgress(progressEvent("Processing routes..."));

    const routeTags = new Map<string, OsmTags>();
    for await (const route of archive.iter("routes.txt")) {
      routeTags.set(route.route_id, routeToTags(route));
    }

    const shapes = await this.loadShapes(archive);

    // Group trips by route, then by shape, so each route gets its own way even when routes
    // share a shape. Nested maps keep the ids intact: GTFS ids may contain any character.
    // Trips with no usable shape wait for their stop sequence.
    const routeShapeTrips = new Map<string, Map<string, string[]>>();
    const tripRouteWithoutShape = new Map<string, string>();
    const routesWithTrips = new Set<string>();
    this.onProgress(progressEvent("Loading trip data..."));
    for await (const trip of archive.iter("trips.txt")) {
      routesWithTrips.add(trip.route_id);
      if (!routeTags.has(trip.route_id)) continue;
      if (!trip.shape_id || !shapes.has(trip.shape_id)) {
        tripRouteWithoutShape.set(trip.trip_id, trip.route_id);
        continue;
      }
      pushToGroup(routeShapeTrips, trip.route_id, trip.shape_id, trip.trip_id);
    }

    const routesWithWays = new Set<string>();
    let count = 0;
    const addRouteWay = (routeId: string, tags: OsmTags, tripIds: string[], refs: number[]) => {
      tags["gtfs:trip_count"] = tripIds.length;
      if (options.includeTripIds) tags["gtfs:trip_ids"] = tripIds.join(";");
      this.osm.ways.addWay({ id: this.nextWayId--, refs, tags });
      routesWithWays.add(routeId);
      count++;
      if (count % 100 === 0) {
        this.onProgress(progressEvent(`Processed ${count} route lines...`, "info", true));
      }
    };

    for (const [routeId, shapeTrips] of routeShapeTrips) {
      for (const [shapeId, tripIds] of shapeTrips) {
        const tags: OsmTags = {
          ...routeTags.get(routeId),
          "gtfs:geometry": "shape",
          "gtfs:shape_id": shapeId,
        };
        addRouteWay(routeId, tags, tripIds, this.shapeNodeRefs(shapes, shapeId));
      }
    }

    if (tripRouteWithoutShape.size > 0) {
      this.onProgress(
        progressEvent(
          `Building lines from stop_times.txt for ${tripRouteWithoutShape.size} trips with no usable shape...`,
        ),
      );
      const routePatternTrips = await this.groupTripsByStopPattern(
        archive,
        tripRouteWithoutShape,
        options.collapseReversePatterns ?? true,
      );
      for (const [routeId, patternTrips] of routePatternTrips) {
        for (const [pattern, tripIds] of patternTrips) {
          const refs = await this.stopNodeRefs(archive, pattern);
          if (refs.length < 2) continue;
          const tags: OsmTags = {
            ...routeTags.get(routeId),
            "gtfs:geometry": "stops",
          };
          addRouteWay(routeId, tags, tripIds, refs);
        }
      }
    }

    this.onProgress(progressEvent(`Added ${count} route lines as ways`));

    const unknownRoutes = [...routesWithTrips].filter((routeId) => !routeTags.has(routeId));
    if (unknownRoutes.length > 0) {
      this.onProgress(
        progressEvent(
          `Skipped trips of routes missing from routes.txt: ${unknownRoutes.join(", ")}`,
          "error",
        ),
      );
    }
    const routesWithoutLines = [...routesWithTrips].filter(
      (routeId) => routeTags.has(routeId) && !routesWithWays.has(routeId),
    );
    if (routesWithoutLines.length > 0) {
      this.onProgress(
        progressEvent(
          `No line could be built for routes (no usable shape, and fewer than 2 stops with coordinates): ${routesWithoutLines.join(", ")}`,
          "error",
        ),
      );
    }
  }

  /**
   * Load shapes.txt into one array of `[lon, lat, lon, lat, ...]` per shape, in sequence
   * order. Shapes with fewer than 2 valid points are left out, so their trips fall back to
   * their stops.
   */
  private async loadShapes(archive: GtfsArchive): Promise<Map<string, Float64Array>> {
    const shapes = new Map<string, Float64Array>();
    if (!archive.hasFile("shapes.txt")) return shapes;

    this.onProgress(progressEvent("Loading shape data..."));
    // Collect [sequence, lon, lat] triples as plain numbers instead of keeping each row.
    const triples = new Map<string, number[]>();
    for await (const point of archive.iter("shapes.txt")) {
      const lat = Number.parseFloat(point.shape_pt_lat);
      const lon = Number.parseFloat(point.shape_pt_lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
      const sequence = Number.parseInt(point.shape_pt_sequence, 10);
      const points = triples.get(point.shape_id);
      if (points) points.push(sequence, lon, lat);
      else triples.set(point.shape_id, [sequence, lon, lat]);
    }

    for (const [shapeId, points] of triples) {
      triples.delete(shapeId);
      const count = points.length / 3;
      if (count < 2) continue;
      const order = Array.from({ length: count }, (_, i) => i);
      order.sort((a, b) => points[a * 3]! - points[b * 3]!);
      const coordinates = new Float64Array(count * 2);
      for (let i = 0; i < count; i++) {
        coordinates[i * 2] = points[order[i]! * 3 + 1]!;
        coordinates[i * 2 + 1] = points[order[i]! * 3 + 2]!;
      }
      shapes.set(shapeId, coordinates);
    }
    return shapes;
  }

  /**
   * Read the stop sequence of each given trip from stop_times.txt and group the trips by
   * route and by their ordered stops. Returns route id → stop pattern → trip ids, where a
   * pattern is the trip's ordered stop ids. With `collapseReverse`, a trip whose stops are the
   * exact reverse of an earlier pattern on its route joins that pattern, which keeps the
   * direction it was first seen in.
   */
  private async groupTripsByStopPattern(
    archive: GtfsArchive,
    tripRoutes: Map<string, string>,
    collapseReverse: boolean,
  ): Promise<Map<string, Map<string[], string[]>>> {
    // Keep each trip's stops as [sequence, stop number, ...] pairs of small integers, with
    // stop ids interned, instead of an object and a string per stop_times.txt row.
    const stopNumbers = new Map<string, number>();
    const stopIds: string[] = [];
    const tripStops = new Map<string, number[]>();
    for await (const stopTime of archive.iter("stop_times.txt")) {
      if (!tripRoutes.has(stopTime.trip_id)) continue;
      let stopNumber = stopNumbers.get(stopTime.stop_id);
      if (stopNumber === undefined) {
        stopNumber = stopIds.length;
        stopIds.push(stopTime.stop_id);
        stopNumbers.set(stopTime.stop_id, stopNumber);
      }
      const sequence = Number.parseInt(stopTime.stop_sequence, 10);
      const stops = tripStops.get(stopTime.trip_id);
      if (stops) stops.push(sequence, stopNumber);
      else tripStops.set(stopTime.trip_id, [sequence, stopNumber]);
    }

    const routePatternTrips = new Map<string, Map<string, string[]>>();
    for (const [tripId, routeId] of tripRoutes) {
      const stops = tripStops.get(tripId);
      if (!stops) continue;
      tripStops.delete(tripId);
      const order = Array.from({ length: stops.length / 2 }, (_, i) => i);
      order.sort((a, b) => stops[a * 2]! - stops[b * 2]!);
      const stopNumbersInOrder = order.map((i) => stops[i * 2 + 1]!);
      let pattern = stopNumbersInOrder.join(",");
      if (collapseReverse) {
        const reverse = stopNumbersInOrder.reverse().join(",");
        if (routePatternTrips.get(routeId)?.has(reverse)) pattern = reverse;
      }
      pushToGroup(routePatternTrips, routeId, pattern, tripId);
    }

    const result = new Map<string, Map<string[], string[]>>();
    for (const [routeId, patternTrips] of routePatternTrips) {
      const patterns = new Map<string[], string[]>();
      for (const [pattern, tripIds] of patternTrips) {
        patterns.set(
          pattern.split(",").map((stopNumber) => stopIds[Number(stopNumber)]!),
          tripIds,
        );
      }
      result.set(routeId, patterns);
    }
    return result;
  }

  /**
   * Node ids for a list of stops, skipping stops with no coordinates. Uses the stop nodes
   * when stops were processed; otherwise creates one untagged node per stop and reuses it.
   */
  private async stopNodeRefs(archive: GtfsArchive, stopIds: string[]): Promise<number[]> {
    if (!this.stopsProcessed && !this.stopCoordinates) {
      this.stopCoordinates = new Map();
      for await (const stop of archive.iter("stops.txt")) {
        const lat = Number.parseFloat(stop.stop_lat);
        const lon = Number.parseFloat(stop.stop_lon);
        if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
        this.stopCoordinates.set(stop.stop_id, [lon, lat]);
      }
    }

    const refs: number[] = [];
    for (const stopId of stopIds) {
      let nodeId = this.stopIdToNodeId.get(stopId);
      if (nodeId === undefined) {
        const coordinates = this.stopCoordinates?.get(stopId);
        if (!coordinates) continue;
        nodeId = this.nextNodeId--;
        this.osm.nodes.addNode({ id: nodeId, lon: coordinates[0], lat: coordinates[1] });
        this.stopIdToNodeId.set(stopId, nodeId);
      }
      if (refs.at(-1) !== nodeId) refs.push(nodeId);
    }
    return refs;
  }

  /**
   * Node ids for a shape's points. The nodes are created the first time a shape is used and
   * shared by every route way that runs on it.
   */
  private shapeNodeRefs(shapes: Map<string, Float64Array>, shapeId: string): number[] {
    const existing = this.shapeIdToNodeIds.get(shapeId);
    if (existing) return existing;
    const coordinates = shapes.get(shapeId);
    if (!coordinates) throw Error(`Shape ${shapeId} has no coordinates`);

    const nodeRefs: number[] = [];
    for (let i = 0; i < coordinates.length; i += 2) {
      const nodeId = this.nextNodeId--;
      this.osm.nodes.addNode({ id: nodeId, lon: coordinates[i]!, lat: coordinates[i + 1]! });
      nodeRefs.push(nodeId);
    }
    this.shapeIdToNodeIds.set(shapeId, nodeRefs);
    shapes.delete(shapeId);
    return nodeRefs;
  }

  /**
   * Build the OSM index with all entities.
   *
   * @param options - `buildSpatialIndexes: false` skips the spatial indexes, for callers
   *   that only read entities back by id or index. Default: true
   */
  buildOsm(options: Pick<GtfsConversionOptions, "buildSpatialIndexes"> = {}): Osm {
    this.onProgress(progressEvent("Building indexes..."));
    this.osm.buildIndexes();
    if (options.buildSpatialIndexes ?? true) this.osm.buildSpatialIndexes();
    return this.osm;
  }
}

/**
 * Append `value` to the list at `outer` → `inner`, creating the maps and list as needed.
 */
function pushToGroup(
  groups: Map<string, Map<string, string[]>>,
  outer: string,
  inner: string,
  value: string,
) {
  let innerGroups = groups.get(outer);
  if (!innerGroups) {
    innerGroups = new Map();
    groups.set(outer, innerGroups);
  }
  const values = innerGroups.get(inner);
  if (values) values.push(value);
  else innerGroups.set(inner, [value]);
}
