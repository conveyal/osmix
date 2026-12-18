---
"@osmix/gtfs": patch
---

Parse CSV rows correctly when an escaped quote (`""`) or a `\r\n` line ending is split across two chunks of input. A split escaped quote lost its quote, and a split `\r\n` produced an empty row.
