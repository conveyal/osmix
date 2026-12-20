---
"@osmix/load": patch
---

Extract tag rules now match only keys an entity's tags have. A rule for `constructor`, `toString` or another `Object.prototype` key matched every entity.
