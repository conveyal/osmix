---
"@osmix/load": patch
---

`createExtract` with the `simple` and `complete_ways` strategies now always drops a turn restriction with a relation member. It was kept or dropped depending on relation ID order.
