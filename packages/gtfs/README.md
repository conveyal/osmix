# @osmix/gtfs

Convert GTFS (General Transit Feed Specification) transit feeds to OSM format.

**Lazy parsing**: Files are only parsed when accessed, not upfront.

## Installation

```bash
npm install @osmix/gtfs
# or
pnpm add @osmix/gtfs
```

## Usage

```ts check-docs
import { fromGtfs } from "osmix";

// Fetch a GTFS zip file
const response = await fetch("https://example.com/gtfs.zip");
const zipData = await response.arrayBuffer();

// Convert to OSM format
const osm = await fromGtfs(zipData, { id: "transit" });

console.log(`Imported ${osm.nodes.size} stops and ${osm.ways.size} routes`);
```

`fromGtfs` also takes a `Blob` or `File`, such as one from a file input. It is read in slices, so the whole zip is never held in memory:

```ts check-docs
import { fromGtfs } from "osmix";

declare const input: HTMLInputElement;
const file = input.files?.[0];
if (file) {
  const osm = await fromGtfs(file, { id: file.name });
  console.log(`Imported ${osm.ways.size} route lines`);
}
```

### Using GtfsArchive for Custom Processing

For more control, use `GtfsArchive` directly: `GtfsArchive.fromZip(bytes)`, or `await GtfsArchive.open(bytesOrBlob)`, which also takes a `Blob` or `File`. Each iterator inflates and parses only the requested file, and yields rows as they are read:

```ts check-docs gtfs-zip
import { GtfsArchive } from "osmix";

const archive = GtfsArchive.fromZip(zipData);

// Only stops.txt is parsed - other files remain unread
for await (const stop of archive.iter("stops.txt")) {
  console.log(stop.stop_name, stop.stop_lat, stop.stop_lon);
}

// Access routes later - now routes.txt is parsed
for await (const route of archive.iter("routes.txt")) {
  console.log(route.route_short_name);
}
```

## GTFS to OSM Mapping

### Stops → Nodes

GTFS stops are converted to OSM nodes with the following tags:

| GTFS Field            | OSM Tag              |
| --------------------- | -------------------- |
| `stop_name`           | `name`               |
| `stop_id`             | `ref`                |
| `stop_code`           | `ref:gtfs:stop_code` |
| `stop_desc`           | `description`        |
| `stop_url`            | `website`            |
| `platform_code`       | `ref:platform`       |
| `wheelchair_boarding` | `wheelchair`         |
| `location_type`       | `public_transport`   |

Location types are mapped as:

- `0` (stop) → `public_transport=platform`
- `1` (station) → `public_transport=station`
- `2` (entrance) → `railway=subway_entrance`
- `4` (boarding area) → `public_transport=platform`

### Routes → Ways

Each route gets one way for each distinct line its trips run: one per shape, and one per stop pattern for trips that have no shape. Each way has the following tags:

| GTFS Field         | OSM Tag                    |
| ------------------ | -------------------------- |
| `route_long_name`  | `name`                     |
| `route_short_name` | `ref`                      |
| `route_id`         | `ref:gtfs:route_id`        |
| `route_desc`       | `description`              |
| `route_url`        | `website`                  |
| `route_color`      | `color`                    |
| `route_text_color` | `text_color`               |
| `route_type`       | `route`, `gtfs:route_type` |

Ways that run on the same shape share its nodes. Each way also gets:

- `gtfs:geometry`: `shape` or `stops` (see [Geometry](#geometry))
- `gtfs:shape_id`: the shape's id, on `shape` ways only
- `gtfs:trip_count`: the number of trips that run the line
- `gtfs:trip_ids`: those trips' ids, separated by `;`, only with `includeTripIds: true`
- `gtfs:route_sort_order`: the route's `route_sort_order`, when set

Route types are mapped to OSM route values:

- `0` → `tram`
- `1` → `subway`
- `2` → `train`
- `3` → `bus`
- `4` → `ferry`
- `5` → `tram` (cable tram)
- `6` → `aerialway`
- `7` → `funicular`
- `11` → `trolleybus`
- `12` → `train` (monorail)

### Geometry

Each trip's line comes from:

1. **shapes.txt** (preferred): the trip's shape points. The way gets `gtfs:geometry=shape`.
2. **stop_times.txt** (fallback): a straight line through the trip's stops, in `stop_sequence` order. Used when the feed has no shapes.txt, or the trip has no `shape_id`, or its shape is missing or has fewer than 2 valid points. Trips of a route with the same ordered stops share one way, with `gtfs:geometry=stops`. By default, trips that run the same stops in reverse order share that way too, which keeps the direction seen first; pass `collapseReversePatterns: false` to give each direction its own way. The way's nodes are the stop nodes, or untagged nodes at the stops when stops are excluded.

stop_times.txt is only read when some trip needs the fallback. A route whose trips produce no line (for example, fewer than 2 stops with coordinates), and trips whose route is missing from routes.txt, are reported through `onProgress` at the `error` level.

## Options

Schematic option shape:

```ts schematic
interface GtfsConversionOptions {
  /** Whether to include stops as nodes. Default: true */
  includeStops?: boolean;
  /** Whether to include routes as ways. Default: true */
  includeRoutes?: boolean;
  /** Whether to tag route ways with `gtfs:trip_ids`. Default: false */
  includeTripIds?: boolean;
  /** Whether lines built from stops merge a pattern and its exact reverse. Default: true */
  collapseReversePatterns?: boolean;
  /** Whether to build spatial indexes on the result. Default: true */
  buildSpatialIndexes?: boolean;
}
```

### Example with Options

```ts check-docs gtfs-zip
import { fromGtfs } from "osmix";

// Routes only (no stops) - useful for just getting route shapes
const routesOnly = await fromGtfs(
  zipData,
  { id: "routes" },
  {
    includeStops: false,
  },
);

// Stops only (no routes)
const stopsOnly = await fromGtfs(
  zipData,
  { id: "stops" },
  {
    includeRoutes: false,
  },
);
console.log(routesOnly.id, stopsOnly.id);
```

## API

### `fromGtfs(zipData, options?, gtfsOptions?, onProgress?)`

Main function to convert a GTFS zip file to an Osm index.

### `GtfsArchive`

Lazy GTFS archive class. Each `iter()` call parses the requested file on demand:

```ts check-docs gtfs-zip
import { GtfsArchive } from "osmix";

const archive = GtfsArchive.fromZip(zipData);

// Check what files exist
archive.listFiles(); // ['agency.txt', 'stops.txt', ...]
archive.hasFile("shapes.txt");

// Streaming iterator with automatic type inference
for await (const stop of archive.iter("stops.txt")) {
  console.log(stop.stop_name); // TypeScript knows this is GtfsStop
}

for await (const route of archive.iter("routes.txt")) {
  console.log(route.route_type); // TypeScript knows this is GtfsRoute
}

for await (const shape of archive.iter("shapes.txt")) {
  console.log(shape.shape_pt_lat); // TypeScript knows this is GtfsShapePoint
}
```

The `iter(filename)` method automatically infers the return type based on the filename:

- `"agency.txt"` → `AsyncGenerator<GtfsAgency>`
- `"stops.txt"` → `AsyncGenerator<GtfsStop>`
- `"routes.txt"` → `AsyncGenerator<GtfsRoute>`
- `"trips.txt"` → `AsyncGenerator<GtfsTrip>`
- `"stop_times.txt"` → `AsyncGenerator<GtfsStopTime>`
- `"shapes.txt"` → `AsyncGenerator<GtfsShapePoint>`

### `GtfsOsmBuilder`

Class for more fine-grained control over the conversion process.

## Dependencies

- No third-party runtime dependencies. ZIP reading uses the platform's `DecompressionStream`, and the streaming CSV parser is adapted from [csv-parser](https://github.com/mafintosh/csv-parser).
- [@osmix/core](../core) - OSM data structures
