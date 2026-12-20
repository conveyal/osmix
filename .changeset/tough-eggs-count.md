---
"@osmix/load": patch
---

`pruneUnreferencedNodes` treats node rules with only blank keys as no rules and keeps every node, as documented. It dropped untagged standalone nodes.
