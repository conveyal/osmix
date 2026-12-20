---
"@osmix/json": patch
---

Keep dense node user names. OsmPbfBlockBuilder.addDenseNode now writes info.user to the block's string table, as it does for other entities, and OsmPbfBlockParser.parseDenseNodes returns info.user. Before, the name was dropped, and a parsed node re-encoded into a new block kept a user_sid that pointed into the old block's string table.
