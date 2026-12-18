---
"@osmix/gtfs": patch
---

Keep routes and shapes whose GTFS ids contain `:`. They were dropped because trips were grouped under a `shape:route` string key.
