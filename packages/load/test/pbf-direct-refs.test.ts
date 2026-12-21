import { Ways } from "@osmix/core";
import { concatUint8, osmBlockToPbfBlobBytes } from "@osmix/pbf";
import type { OsmPbfBlock, OsmPbfHeaderBlock } from "@osmix/pbf";
import { describe, expect, it, vi } from "vitest";

import { fromPbf, OsmPbfEntityOrderError } from "../src/pbf.ts";

const encoder = new TextEncoder();
const header: OsmPbfHeaderBlock = {
  required_features: ["OsmSchema-V0.6"],
  optional_features: ["DenseNodes"],
};

type Group = OsmPbfBlock["primitivegroup"][number];

function block(
  dense: Group["dense"],
  ways: Group["ways"],
  relations: Group["relations"] = [],
): OsmPbfBlock {
  return {
    stringtable: [encoder.encode("")],
    primitivegroup: [{ nodes: [], dense, ways, relations }],
  };
}

/** A relation whose only member is node `ref`. */
const nodeRelation = (id: number, ref: number) => ({
  id,
  keys: [],
  vals: [],
  roles_sid: [0],
  memids: [ref],
  types: [0],
});

async function pbf(...blocks: OsmPbfBlock[]) {
  return concatUint8(
    await osmBlockToPbfBlobBytes(header),
    ...(await Promise.all(blocks.map((value) => osmBlockToPbfBlobBytes(value)))),
  );
}

describe("direct PBF way references", () => {
  it("resolves refs directly to Uint32 node indexes without using pending Float64 refs", async () => {
    const pendingLengths: number[] = [];
    // oxlint-disable-next-line typescript/unbound-method -- invoked with the spied instance below
    const original = Ways.prototype.addWays;
    const spy = vi.spyOn(Ways.prototype, "addWays").mockImplementation(function (
      this: Ways,
      ...args: Parameters<Ways["addWays"]>
    ) {
      const result = original.apply(this, args);
      const pending = (this as unknown as { pendingRefIds: { length: number } | null })
        .pendingRefIds;
      pendingLengths.push(pending?.length ?? 0);
      return result;
    });

    try {
      const osm = await fromPbf(
        await pbf(
          block({ id: [10, 10], lat: [0, 1], lon: [0, 1], keys_vals: [0, 0] }, [
            { id: 100, keys: [], vals: [], refs: [10, 10] },
          ]),
        ),
        { spatialIndexes: { nodes: [], ways: false, relations: false } },
        () => {},
      );

      expect(pendingLengths).toEqual([0]);
      expect(osm.ways.transferables().refs.byteLength).toBe(2 * Uint32Array.BYTES_PER_ELEMENT);
      expect(osm.ways.getById(100)?.refs).toEqual([10, 20]);
    } finally {
      spy.mockRestore();
    }
  });

  it("fails clearly when a later block contains nodes after ways", async () => {
    const data = await pbf(
      block({ id: [10], lat: [0], lon: [0], keys_vals: [0] }, [
        { id: 100, keys: [], vals: [], refs: [10] },
      ]),
      block({ id: [20], lat: [1], lon: [1], keys_vals: [0] }, []),
    );

    await expect(
      fromPbf(data, { spatialIndexes: { nodes: [], ways: false, relations: false } }, () => {}),
    ).rejects.toBeInstanceOf(OsmPbfEntityOrderError);
  });

  it("keeps node members when a file with no ways is loaded with a simple bbox", async () => {
    const data = await pbf(
      block({ id: [10, 10], lat: [0, 50_000_000], lon: [0, 50_000_000], keys_vals: [0, 0] }, []),
      block(undefined, [], [nodeRelation(200, 10), nodeRelation(201, 20)]),
    );

    const osm = await fromPbf(data, { extractBbox: [-1, -1, 1, 1] }, () => {});

    expect([...osm.nodes.osmSorted()].map((node) => node.id)).toEqual([10]);
    expect([...osm.relations.osmSorted()].map((relation) => relation.id)).toEqual([200]);
  });

  it("fails clearly when ways follow relations", async () => {
    const data = await pbf(
      block({ id: [10], lat: [0], lon: [0], keys_vals: [0] }, []),
      block(undefined, [], [nodeRelation(200, 10)]),
      block(undefined, [{ id: 100, keys: [], vals: [], refs: [10] }]),
    );

    const error = await fromPbf(data, {}, () => {}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(OsmPbfEntityOrderError);
    expect((error as OsmPbfEntityOrderError).violation).toBe("ways-after-relations");
  });

  it("fails clearly on nodes after relations under a simple bbox, and loads them without one", async () => {
    const data = await pbf(
      block(undefined, [], [nodeRelation(200, 10)]),
      block({ id: [10], lat: [0], lon: [0], keys_vals: [0] }, []),
    );

    const error = await fromPbf(data, { extractBbox: [-1, -1, 1, 1] }, () => {}).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(OsmPbfEntityOrderError);
    expect((error as OsmPbfEntityOrderError).violation).toBe("nodes-after-relations");

    const osm = await fromPbf(data, {}, () => {});
    expect(osm.nodes.size).toBe(1);
    expect(osm.relations.size).toBe(1);
  });
});
