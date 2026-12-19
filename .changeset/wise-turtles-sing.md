---
"@osmix/pbf": patch
---

Write an entity's Info visible field whenever it is set, so visible: false (a deleted object in a history file) is no longer dropped and read back as visible.
