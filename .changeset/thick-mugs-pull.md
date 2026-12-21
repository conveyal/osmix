---
"@osmix/load": patch
---

Load node members of relations in files with no ways under a simple bbox extract, and report ways after relations (and nodes after relations under a bbox) with `OsmPbfEntityOrderError` instead of an internal index error.
