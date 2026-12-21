---
"@osmix/load": patch
---

`createExtract` with the `smart` strategy drops a turn restriction with a relation member, as the other strategies do, instead of emitting it with members removed.
