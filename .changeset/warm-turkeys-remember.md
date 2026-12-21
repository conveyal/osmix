---
"osmix": patch
---

Routing graphs stay consistent across workers. Replacing a dataset under the same ID (a reload, merge, applied changes or `transferIn`) rebuilds its graph once on the control worker with the speeds given to `buildRoutingGraph` and shares it with every worker, and a restarted worker gets the current graph back instead of the graph of the replaced data. `OsmixWorker.transferIn` now drops a graph under the ID instead of rebuilding it, and `transferRoutingGraphIn` takes the graph's filter and speeds.
