# @osmix/geojson

## 0.1.0

### Minor Changes

- Type `OsmGeoJSONProperties` as the flat properties features actually have: `id`, `type`, and every tag and info field, readable without a cast. `id` and `type` now always hold the entity's own values, even when a tag (such as a relation's `type=multipolygon`) uses that key.

### Patch Changes

- `fromGeoJSON` ignores a `type` property of `node`, `way` or `relation`, the entity type that `osmEntityToGeoJSONFeature` writes, so exported multipolygons import back as areas.

- Polygon winding now comes from the new `@osmix/geo/rewind` module (`rewindRing`, `rewindGeometry`, `rewindFeature`) instead of `@placemarkio/geojson-rewind`. That package lists `@changesets/cli` as a runtime dependency, so installing `@osmix/geojson`, `@osmix/geoparquet`, `@osmix/raster`, `@osmix/shapefile` or `osmix` no longer installs about 155 unneeded packages.

- `@types/geojson` is now a dependency instead of a devDependency of the packages whose published type declarations import `geojson`, so TypeScript consumers no longer have to install it themselves.

- Updated dependencies:
  - @osmix/core@0.3.1
  - @osmix/geo@0.2.0
  - @osmix/types@0.3.0

## 0.0.17

### Patch Changes

- 8be5c80: Allow Osmix to use its ArrayBuffer fallback when SharedArrayBuffer is unavailable, so browser
  applications no longer need to install a global SharedArrayBuffer shim.
- Updated dependencies [e4785fe]
- Updated dependencies [df04f92]
- Updated dependencies [e4785fe]
- Updated dependencies [66eb7cd]
- Updated dependencies [466adc0]
- Updated dependencies [66eb7cd]
- Updated dependencies [66eb7cd]
- Updated dependencies [8be5c80]
  - @osmix/shared@0.2.0
  - @osmix/core@0.3.0
  - @osmix/types@0.2.0
  - @osmix/geo@0.1.1

## 0.0.16

### Patch Changes

- 368d103: Split shared concerns into `@osmix/types`, `@osmix/geo`, and `@osmix/test-utils`. Add `OsmReader`/`OsmWriter` contracts, curated `osmix` facade exports, and dependency guardrails.
- c7a5a35: Harden parsing, loading, changeset generation, worker orchestration, and package verification across Osmix.

  - `@osmix/pbf`, `@osmix/json`, and `@osmix/load` now validate PBF framing and decompression limits, normalize every supported input form, apply timestamp granularity consistently, translate tags before filtering, remove dangling filtered references, and build every requested spatial index.
  - `@osmix/core` now returns `null` for unknown node-coordinate lookups, safely handles incomplete geometry, caches relation-to-way membership, and avoids repeated ID lookups and per-entity object allocation during sorted iteration.
  - `@osmix/change` now preserves relation references during deduplication, escapes OSC XML attributes, applies changesets non-destructively, allocates collision-free IDs for empty or unsorted data, and resolves pending intersection geometry safely. Its intersection runtime is now vendored and strictly typed, removing the upstream test/build dependency graph.
  - `osmix` now preserves sliced typed-array views during transfer, disposes and terminates owned workers reliably, uses collision-safe worker registries, and supports all documented PBF input forms across local and remote APIs.
  - `@osmix/geojson`, `@osmix/vt`, and `@osmix/shortbread` now consume nullable or read-only geometry data without aliasing or mutation hazards.
  - `@osmix/gtfs` and `@osmix/router` documentation now uses the current archive, routing, transfer, and distance APIs.
  - `@osmix/shared` and `@osmix/test-utils` add executable package smoke coverage for byte streams and checked-in fixtures.
  - Public package examples are classified as compilable or schematic and are checked against current exports and argument types.

- Updated dependencies [368d103]
- Updated dependencies [368d103]
- Updated dependencies [c7a5a35]
  - @osmix/core@0.2.0
  - @osmix/shared@0.1.0
  - @osmix/geo@0.1.0
  - @osmix/types@0.1.0

## 0.0.15

### Patch Changes

- d67e38d: Bump dependencies to latest majors and adopt TypeScript 7 RC
- Updated dependencies [d67e38d]
  - @osmix/core@0.1.10

## 0.0.14

### Patch Changes

- Updated dependencies [6144903]
  - @osmix/core@0.1.9

## 0.0.13

### Patch Changes

- aba4bd8: Fix for nodejs package imports
- Updated dependencies [aba4bd8]
  - @osmix/core@0.1.8
  - @osmix/pbf@0.0.9
  - @osmix/shared@0.0.13

## 0.0.12

### Patch Changes

- 2a634cb: Fix publishing
- Updated dependencies [2a634cb]
  - @osmix/shared@0.0.12
  - @osmix/core@0.1.7
  - @osmix/pbf@0.0.8

## 0.0.11

### Patch Changes

- 3c8ee95: Fix and simplify package exports
- Updated dependencies [3c8ee95]
  - @osmix/core@0.1.6
  - @osmix/pbf@0.0.7
  - @osmix/shared@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [12728ed]
  - @osmix/shared@0.0.10
  - @osmix/core@0.1.5
  - @osmix/pbf@0.0.6

## 0.0.9

### Patch Changes

- f32e4ee: General cleanup
- Updated dependencies [f32e4ee]
  - @osmix/core@0.1.4
  - @osmix/pbf@0.0.6
  - @osmix/shared@0.0.9

## 0.0.8

### Patch Changes

- f468db5: Fix publishing (2)
- Updated dependencies [f468db5]
  - @osmix/core@0.1.3
  - @osmix/pbf@0.0.5
  - @osmix/shared@0.0.8

## 0.0.7

### Patch Changes

- 68d6bd8: Fix publishing for packages.
- Updated dependencies [68d6bd8]
  - @osmix/core@0.1.2
  - @osmix/pbf@0.0.4
  - @osmix/shared@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [d4f4b1f]
  - @osmix/core@0.1.1

## 0.0.5

### Patch Changes

- cbe4273: Osm index storage and reload
- ff40416: Refactor main `osmix` lib external APIs
- Updated dependencies [803c05c]
- Updated dependencies [cbe4273]
- Updated dependencies [ff40416]
- Updated dependencies [29ed376]
  - @osmix/core@0.1.0

## 0.0.4

### Patch Changes

- Updated dependencies [3846a0c]
- Updated dependencies [0cd8a2e]
- Updated dependencies [cdab4db]
  - @osmix/core@0.0.6
  - @osmix/shared@0.0.6
  - @osmix/pbf@0.0.3

## 0.0.3

### Patch Changes

- edbb26b: Handle more Relation types
- Updated dependencies [bb629cf]
- Updated dependencies [a33a280]
- Updated dependencies [edbb26b]
- Updated dependencies [69a36bd]
  - @osmix/shared@0.0.5
  - @osmix/core@0.0.5
  - @osmix/pbf@0.0.3

## 0.0.2

### Patch Changes

- d001d9a: Refactor to align around new main external API
- Updated dependencies [572cbd8]
- Updated dependencies [d001d9a]
- Updated dependencies [4303c40]
  - @osmix/shared@0.0.4
  - @osmix/core@0.0.4
  - @osmix/pbf@0.0.3
