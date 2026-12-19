---
"@osmix/core": patch
---

Reject a way whose references cannot mix with the existing ones, and an entity whose tag keys and values differ in length, before changing any column. Before, the rejected entity stayed in the collection with missing data.
