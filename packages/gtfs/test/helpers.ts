import { zipSync } from "fflate";

/**
 * Create a test GTFS zip file with sample data.
 */
export async function createTestGtfsZip(): Promise<Uint8Array> {
  const encoder = new TextEncoder();

  const files: Record<string, Uint8Array> = {
    "agency.txt": encoder.encode(`agency_id,agency_name,agency_url,agency_timezone
agency1,Test Transit,https://example.com,America/New_York`),

    "stops.txt":
      encoder.encode(`stop_id,stop_name,stop_lat,stop_lon,location_type,wheelchair_boarding
stop1,Main St Station,40.7128,-74.0060,0,1
stop2,Broadway Station,40.7580,-73.9855,1,2
stop3,Park Ave Stop,40.7614,-73.9776,0,0`),

    "routes.txt":
      encoder.encode(`route_id,route_short_name,route_long_name,route_type,route_color,route_text_color
route1,1,Downtown Express,3,FF0000,FFFFFF`),

    "trips.txt": encoder.encode(`trip_id,route_id,service_id,shape_id
trip1,route1,weekday,shape1`),

    "stop_times.txt": encoder.encode(`trip_id,stop_id,stop_sequence,arrival_time,departure_time
trip1,stop1,1,08:00:00,08:00:00
trip1,stop2,2,08:10:00,08:10:00
trip1,stop3,3,08:20:00,08:20:00`),

    "shapes.txt": encoder.encode(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
shape1,40.7128,-74.0060,1
shape1,40.7400,-73.9900,2
shape1,40.7614,-73.9776,3`),

    "calendar.txt":
      encoder.encode(`service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date
weekday,1,1,1,1,1,0,0,20240101,20241231`),
  };

  return zipSync(files);
}

/**
 * Create a GTFS zip where two routes share the same shape.
 * Used to test that each route gets its own way with correct metadata.
 */
export async function createSharedShapeGtfsZip(): Promise<Uint8Array> {
  const encoder = new TextEncoder();

  const files: Record<string, Uint8Array> = {
    "agency.txt": encoder.encode(`agency_id,agency_name,agency_url,agency_timezone
agency1,Test Transit,https://example.com,America/New_York`),

    "stops.txt": encoder.encode(`stop_id,stop_name,stop_lat,stop_lon
stop1,Stop A,40.7128,-74.0060
stop2,Stop B,40.7614,-73.9776`),

    "routes.txt": encoder.encode(`route_id,route_short_name,route_long_name,route_type,route_color
route1,R1,Red Line,1,FF0000
route2,B2,Blue Express,3,0000FF`),

    // Both trips use the same shape but different routes
    "trips.txt": encoder.encode(`trip_id,route_id,service_id,shape_id
trip1,route1,daily,shared_shape
trip2,route1,daily,shared_shape
trip3,route2,daily,shared_shape`),

    "stop_times.txt": encoder.encode(`trip_id,stop_id,stop_sequence
trip1,stop1,1
trip1,stop2,2
trip2,stop1,1
trip2,stop2,2
trip3,stop1,1
trip3,stop2,2`),

    "shapes.txt": encoder.encode(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
shared_shape,40.7128,-74.0060,1
shared_shape,40.7400,-73.9900,2
shared_shape,40.7614,-73.9776,3`),
  };

  return zipSync(files);
}

/**
 * Create a GTFS zip whose route, shape and trip ids contain colons, as agency-prefixed
 * and merged feeds often do.
 */
export function createColonIdGtfsZip(): Uint8Array {
  const encoder = new TextEncoder();
  return zipSync({
    "stops.txt": encoder.encode(`stop_id,stop_name,stop_lat,stop_lon
agency:stop:1,Stop A,40.7128,-74.0060
agency:stop:2,Stop B,40.7614,-73.9776`),
    "routes.txt": encoder.encode(`route_id,route_short_name,route_type
agency:100,100,3
plain,P,3`),
    "trips.txt": encoder.encode(`trip_id,route_id,service_id,shape_id
agency:trip:1,agency:100,daily,agency:shape:1
agency:trip:2,plain,daily,agency:shape:1`),
    "stop_times.txt": encoder.encode(`trip_id,stop_id,stop_sequence
agency:trip:1,agency:stop:1,1
agency:trip:1,agency:stop:2,2
agency:trip:2,agency:stop:1,1
agency:trip:2,agency:stop:2,2`),
    "shapes.txt": encoder.encode(`shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence
agency:shape:1,40.7128,-74.0060,1
agency:shape:1,40.7614,-73.9776,2`),
  });
}

/**
 * Zip GTFS files given as CSV text, keyed by file name.
 */
export function createGtfsZip(files: Record<string, string>): Uint8Array {
  const encoder = new TextEncoder();
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, encoder.encode(text.trim())]),
    ),
  );
}
