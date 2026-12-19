---
"@osmix/core": patch
---

Refuse to transfer an unbuilt ID or tag index, and transfer a string table without its spare buffer capacity. Before, the receiving side counted the spare capacity as stored items.
