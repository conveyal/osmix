---
"@osmix/gtfs": minor
---

Leave `gtfs:trip_ids` off route ways by default; pass `includeTripIds: true` to keep it. `gtfs:trip_count` is unchanged. Route ways also get `gtfs:route_sort_order` when routes.txt sets it.
