---
"osmix": patch
---

`OsmixRemote.setChangesetFilters` now returns a promise that rejects when the control worker cannot apply the filters, instead of leaving an unhandled rejection that can exit a Node process.
