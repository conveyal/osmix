import { describe, expect, it } from "vitest";

import { Ids } from "../src/ids.ts";
import { Osm } from "../src/osm.ts";
import StringTable from "../src/stringtable.ts";
import { Tags } from "../src/tags.ts";

// Regressions for transfers that a TLA-ts model of @osmix/core found: before compaction, a
// column's buffer has spare capacity, and the receiver counted it as stored items.
describe("transferables before the index is built", () => {
  it("refuses to transfer an unbuilt ID index", () => {
    const ids = new Ids();
    ids.add(10);
    ids.add(20);

    expect(() => ids.transferables()).toThrow("ID index must be built before transfer.");
  });

  it("refuses to transfer an unbuilt tag index", () => {
    const tags = new Tags(new StringTable());
    tags.addTagKeysAndValues(0, [0], [1]);

    expect(() => tags.transferables()).toThrow("Tag index must be built before transfer.");
  });

  it("refuses to transfer an unbuilt Osm", () => {
    const osm = new Osm({ id: "unbuilt" });
    osm.nodes.addNode({ id: 1, lon: 0, lat: 0 });

    expect(() => osm.transferables()).toThrow("ID index must be built before transfer.");
    expect(() => new Osm(osm)).toThrow("ID index must be built before transfer.");
  });

  it("transfers a built ID index with its exact size", () => {
    const ids = new Ids();
    ids.add(10);
    ids.add(20);
    ids.buildIndex();

    const copy = new Ids(ids.transferables());

    expect(copy.size).toBe(2);
    expect(copy.getIndexFromId(20)).toBe(1);
  });
});

describe("StringTable transferables", () => {
  it("transfers exactly the stored strings before buildIndex", () => {
    const table = new StringTable();
    table.add("highway");
    table.add("name");

    const copy = new StringTable(table.transferables());

    expect(copy.length).toBe(2);
    expect(copy.get(1)).toBe("name");
  });

  it("transfers exactly the stored strings when strings are added after buildIndex", () => {
    const table = new StringTable();
    table.add("highway");
    table.buildIndex();
    table.add("name");

    const copy = new StringTable(table.transferables());

    expect(copy.length).toBe(2);
    expect(copy.get(0)).toBe("highway");
    expect(copy.get(1)).toBe("name");
    expect(table.add("ref")).toBe(2);
  });
});
