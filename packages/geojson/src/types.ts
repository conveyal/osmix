/**
 * Type definitions for OSM-GeoJSON conversion.
 * @module
 */

import type { OsmEntityType, OsmInfoParsed, OsmTags } from "@osmix/types";
import type {
  Feature,
  GeometryCollection,
  LineString,
  MultiLineString,
  MultiPoint,
  MultiPolygon,
  Point,
  Polygon,
} from "geojson";

/**
 * GeoJSON Feature properties for OSM entities.
 *
 * The entity's metadata (version, timestamp, user, etc.) and its tags are flattened into the
 * properties object, so read a tag directly: `feature.properties["ref:gtfs:route_id"]`.
 * Tags win over metadata with the same key. `id` and `type` always hold the entity's own ID
 * and type, even when the entity has a tag with that key.
 */
export interface OsmGeoJSONProperties extends OsmInfoParsed {
  /** Tag values and metadata, keyed by tag or metadata name. */
  [key: string]: OsmTags[string] | boolean | undefined;
  /** OSM entity ID. */
  id: number;
  /** Entity type: "node", "way", or "relation". */
  type: OsmEntityType;
}

/**
 * GeoJSON Feature with OSM-specific properties.
 *
 * Generic over geometry type to support all OSM entity conversions:
 * - Nodes → Point
 * - Ways → LineString or Polygon
 * - Relations → MultiPolygon, MultiLineString, MultiPoint, or GeometryCollection
 */
export type OsmGeoJSONFeature<
  T extends
    | Point
    | LineString
    | Polygon
    | MultiPolygon
    | MultiLineString
    | MultiPoint
    | GeometryCollection,
> = Feature<T, OsmGeoJSONProperties>;

/**
 * GeoJSON FeatureCollection types that can be imported into an Osm index.
 *
 * Supports Point, LineString, Polygon, and MultiPolygon geometries.
 * Other geometry types are not supported for import.
 */
export type ImportableGeoJSON = GeoJSON.FeatureCollection<
  GeoJSON.Point | GeoJSON.LineString | GeoJSON.Polygon | GeoJSON.MultiPolygon
>;

/**
 * Input types accepted by `fromGeoJSON`.
 *
 * Supports multiple formats:
 * - `ArrayBufferLike` - Binary GeoJSON data
 * - `ReadableStream` - Streaming GeoJSON
 * - `string` - JSON string
 * - `ImportableGeoJSON` - Already-parsed FeatureCollection
 */
export type ReadOsmDataTypes = ArrayBufferLike | ReadableStream | string | ImportableGeoJSON;
