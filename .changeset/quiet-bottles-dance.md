---
"@osmix/gtfs": minor
---

Lines built from stops merge a stop pattern and its exact reverse into one way by default, keeping the direction seen first. Pass `collapseReversePatterns: false` to keep one way per direction.
