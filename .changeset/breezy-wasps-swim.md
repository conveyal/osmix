---
"@osmix/gtfs": minor
---

Build route lines from stop sequences when a feed has no shapes.txt, or a trip has no usable shape. Trips of a route with the same ordered stops share one way, tagged `gtfs:geometry=stops`; ways built from shapes are tagged `gtfs:geometry=shape`. Routes that still get no line, and trips whose route is missing from routes.txt, are reported through `onProgress` at the `error` level instead of being dropped silently.
