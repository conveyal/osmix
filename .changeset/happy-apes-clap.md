---
"@osmix/json": patch
---

Skip empty-key tags on dense nodes. The empty string is the dense tag terminator, so an empty key ended a node's tags early and shifted its remaining tags onto the next node.
