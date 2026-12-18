import { normalizeHexColor } from "@osmix/raster/hex-color";
import type { OsmTags } from "@osmix/types";

import { GtfsArchive } from "./gtfs-archive.ts";
import {
  type GtfsRoute,
  type GtfsStop,
  routeTypeToOsmRoute,
  wheelchairBoardingToOsm,
} from "./types.ts";

/**
 * Check if a ZIP file (as bytes) is a GTFS archive by looking for characteristic GTFS files.
 * GTFS archives must contain at least agency.txt, stops.txt, routes.txt, trips.txt,
 * and stop_times.txt according to the GTFS specification. Reads only the ZIP's central
 * directory; returns false for data that is not a ZIP archive.
 */
export function isGtfsZip(bytes: Uint8Array): boolean {
  try {
    return GtfsArchive.fromZip(bytes).hasRequiredFiles();
  } catch {
    return false;
  }
}

/**
 * Convert a GTFS stop to OSM tags.
 */
export function stopToTags(stop: GtfsStop): OsmTags {
  const tags: OsmTags = {
    public_transport: "platform",
  };

  if (stop.stop_name) tags["name"] = stop.stop_name;
  if (stop.stop_id) tags["ref"] = stop.stop_id;
  if (stop.stop_code) tags["ref:gtfs:stop_code"] = stop.stop_code;
  if (stop.stop_desc) tags["description"] = stop.stop_desc;
  if (stop.stop_url) tags["website"] = stop.stop_url;
  if (stop.platform_code) tags["ref:platform"] = stop.platform_code;

  // Location type determines more specific tagging
  const locationType = stop.location_type ?? "0";
  switch (locationType) {
    case "1":
      tags["public_transport"] = "station";
      break;
    case "2":
      // Entrances are not platforms - remove the default and use railway tag
      delete tags["public_transport"];
      tags["railway"] = "subway_entrance";
      break;
    case "3":
      // Generic node - keep as platform
      break;
    case "4":
      tags["public_transport"] = "platform";
      break;
  }

  // Wheelchair accessibility
  const wheelchair = wheelchairBoardingToOsm(stop.wheelchair_boarding);
  if (wheelchair) tags["wheelchair"] = wheelchair;

  return tags;
}

/**
 * Convert a GTFS route to OSM tags.
 */
export function routeToTags(route: GtfsRoute): OsmTags {
  const tags: OsmTags = {
    route: routeTypeToOsmRoute(route.route_type),
  };

  // Use long name if available, otherwise short name
  if (route.route_long_name) {
    tags["name"] = route.route_long_name;
  } else if (route.route_short_name) {
    tags["name"] = route.route_short_name;
  }

  if (route.route_short_name) tags["ref"] = route.route_short_name;
  if (route.route_id) tags["ref:gtfs:route_id"] = route.route_id;
  if (route.route_desc) tags["description"] = route.route_desc;
  if (route.route_url) tags["website"] = route.route_url;

  // Route color (validate and normalize hex color)
  const color = normalizeHexColor(route.route_color);
  if (color) tags["color"] = color;

  const textColor = normalizeHexColor(route.route_text_color);
  if (textColor) tags["text_color"] = textColor;

  // Route type as additional tag
  tags["gtfs:route_type"] = route.route_type;
  if (route.route_sort_order) tags["gtfs:route_sort_order"] = route.route_sort_order;

  return tags;
}
