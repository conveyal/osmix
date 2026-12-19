---
"@osmix/types": patch
---

`resolveRelationMembers` now expands nested relations breadth-first, so each relation is expanded at its shallowest depth. Before, a relation that a sibling first reached at the depth limit was not expanded, even when it was also a direct member within the limit, and the result depended on member order.
