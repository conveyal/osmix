---
"@osmix/pbf": patch
---

Reject PBF frames whose BlobHeader or Blob fields run past their declared size, instead of accepting them or yielding a truncated blob when the input is split inside the overrun.
