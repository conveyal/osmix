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

import { GtfsArchive } from "./gtfs-archive.ts";
import type { GtfsConversionOptions, GtfsShapePoint } from "./types.ts";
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
 * @param zipData - The GTFS zip file as ArrayBuffer or Uint8Array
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
  zipData: ArrayBuffer | Uint8Array,
  options: Partial<OsmOptions> = {},
  gtfsOptions: GtfsConversionOptions = {},
  onProgress: (progress: ProgressEvent) => void = logProgress,
): Promise<Osm> {
  onProgress(progressEvent("Opening GTFS archive..."));
  const archive = GtfsArchive.fromZip(zipData);
  const builder = new GtfsOsmBuilder(options, onProgress);
  if (gtfsOptions.includeStops ?? true) {
    await builder.processStops(archive);
  }

  if (gtfsOptions.includeRoutes ?? true) {
    await builder.processRoutes(archive, { includeTripIds: gtfsOptions.includeTripIds });
  }

  return builder.buildOsm();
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
   * @param options - `includeTripIds` adds a `gtfs:trip_ids` tag to each way
   */
  async processRoutes(
    archive: GtfsArchive,
    options: Pick<GtfsConversionOptions, "includeTripIds"> = {},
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
        addRouteWay(routeId, tags, tripIds, this.createShapeNodes(shapes.get(shapeId)!));
      }
    }

    if (tripRouteWithoutShape.size > 0) {
      this.onProgress(
        progressEvent(
          `Building lines from stop_times.txt for ${tripRouteWithoutShape.size} trips with no usable shape...`,
        ),
      );
      const routePatternTrips = await this.groupTripsByStopPattern(archive, tripRouteWithoutShape);
      for (const [routeId, patternTrips] of routePatternTrips) {
        for (const [pattern, tripIds] of patternTrips) {
          const refs = await this.stopNodeRefs(archive, JSON.parse(pattern) as string[]);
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
   * Load shapes.txt into one list of valid points per shape, sorted by sequence. Shapes with
   * fewer than 2 valid points are left out, so their trips fall back to their stops.
   */
  private async loadShapes(archive: GtfsArchive): Promise<Map<string, GtfsShapePoint[]>> {
    const shapes = new Map<string, GtfsShapePoint[]>();
    if (!archive.hasFile("shapes.txt")) return shapes;

    this.onProgress(progressEvent("Loading shape data..."));
    for await (const point of archive.iter("shapes.txt")) {
      const lat = Number.parseFloat(point.shape_pt_lat);
      const lon = Number.parseFloat(point.shape_pt_lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) continue;
      const points = shapes.get(point.shape_id);
      if (points) points.push(point);
      else shapes.set(point.shape_id, [point]);
    }
    for (const [shapeId, points] of shapes) {
      if (points.length < 2) {
        shapes.delete(shapeId);
        continue;
      }
      points.sort(
        (a, b) =>
          Number.parseInt(a.shape_pt_sequence, 10) - Number.parseInt(b.shape_pt_sequence, 10),
      );
    }
    return shapes;
  }

  /**
   * Read the stop sequence of each given trip from stop_times.txt and group the trips by
   * route and by their ordered stop ids. Returns route id → stop pattern (JSON-encoded list
   * of stop ids) → trip ids.
   */
  private async groupTripsByStopPattern(
    archive: GtfsArchive,
    tripRoutes: Map<string, string>,
  ): Promise<Map<string, Map<string, string[]>>> {
    const tripStops = new Map<string, { sequence: number; stopId: string }[]>();
    for await (const stopTime of archive.iter("stop_times.txt")) {
      if (!tripRoutes.has(stopTime.trip_id)) continue;
      const stop = {
        sequence: Number.parseInt(stopTime.stop_sequence, 10),
        stopId: stopTime.stop_id,
      };
      const stops = tripStops.get(stopTime.trip_id);
      if (stops) stops.push(stop);
      else tripStops.set(stopTime.trip_id, [stop]);
    }

    const routePatternTrips = new Map<string, Map<string, string[]>>();
    for (const [tripId, routeId] of tripRoutes) {
      const stops = tripStops.get(tripId);
      if (!stops) continue;
      stops.sort((a, b) => a.sequence - b.sequence);
      const pattern = JSON.stringify(stops.map((stop) => stop.stopId));
      pushToGroup(routePatternTrips, routeId, pattern, tripId);
    }
    return routePatternTrips;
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
   * Create one node for each point of a shape and return their ids.
   */
  private createShapeNodes(shapePoints: GtfsShapePoint[]): number[] {
    const nodeRefs: number[] = [];
    for (const point of shapePoints) {
      const nodeId = this.nextNodeId--;
      this.osm.nodes.addNode({
        id: nodeId,
        lat: Number.parseFloat(point.shape_pt_lat),
        lon: Number.parseFloat(point.shape_pt_lon),
      });
      nodeRefs.push(nodeId);
    }
    return nodeRefs;
  }

  /**
   * Build the OSM index with all entities.
   */
  buildOsm(): Osm {
    this.onProgress(progressEvent("Building indexes..."));
    this.osm.buildIndexes();
    this.osm.buildSpatialIndexes();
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
