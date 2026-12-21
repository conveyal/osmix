---
"osmix": patch
---

A worker pool retry now runs ahead of work queued after the failed attempt, as the FIFO order for equal priorities promises, so a retried replication can no longer undo a later delete on that worker.
