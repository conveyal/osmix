/**
 * ID storage and lookup for OSM entities.
 *
 * Uses a two-level binary search (anchor array + block search) to map 64-bit OSM IDs
 * to internal array indices. Balances memory usage with O(log n) lookup speed.
 *
 * @module
 */

import { assertValue } from "@osmix/shared/assert";
import type { ContentHasher } from "@osmix/shared/content-hasher";

import { BufferConstructor, type BufferType, ResizeableTypedArray as RTA } from "./typed-arrays.ts";

/**
 * Union type for looking up entities by either OSM ID or internal array index.
 */
export type IdOrIndex = { id: number } | { index: number };

/**
 * Number of IDs per anchor block for the two-level binary search.
 * Smaller values increase anchor array size but speed up block-level search;
 * larger values reduce anchor overhead but slow the final search.
 */
const BLOCK_SIZE = 256;

/**
 * Serializable state for worker transfer.
 */
export interface IdsTransferables<T extends BufferType = BufferType> {
  /** Entity IDs in insertion order. */
  ids: T;
  /** Sorted IDs for binary search. Omitted when `idsAreSorted` is true. */
  sortedIds?: T;
  /** Maps sorted position → original insertion index. Omitted for sorted IDs. */
  sortedIdPositionToIndex?: T;
  /** Anchor array: every BLOCK_SIZE-th sorted ID. */
  anchors: T;
  /** True if IDs were inserted in ascending order. */
  idsAreSorted: boolean;
}

/**
 * Efficiently store and lookup OSM entity IDs.
 *
 * Stores 64-bit IDs in a Float64Array and maintains a sorted index for O(log n) lookups.
 * Max capacity: ~2^32 entities.
 */
export class Ids {
  /** All IDs in insertion order */
  private ids: RTA<Float64Array>;
  /** Whether buildIndex() has been called */
  private indexBuilt = false;
  /** True if IDs were added in ascending order (allows index optimization) */
  private idsAreSorted = true;
  /** Sorted view of IDs for binary search */
  private idsSorted: Float64Array;
  /** Maps position in sorted array → original insertion index */
  private sortedIdPositionToIndex: Uint32Array;
  /** Anchor array for two-level binary search: every BLOCK_SIZE-th sorted ID */
  private anchors: Float64Array;

  /**
   * Create a new Ids index.
   * @param transferables - Optional serialized state to reconstruct from.
   */
  constructor(transferables?: IdsTransferables) {
    if (transferables) {
      this.ids = RTA.from(Float64Array, transferables.ids);
      if (transferables.idsAreSorted) {
        this.idsSorted = this.ids.array;
        this.sortedIdPositionToIndex = new Uint32Array(new BufferConstructor(0));
      } else {
        if (!transferables.sortedIds || !transferables.sortedIdPositionToIndex) {
          throw Error("Unsorted IDs require sorted lookup buffers.");
        }
        this.idsSorted = new Float64Array(transferables.sortedIds);
        this.sortedIdPositionToIndex = new Uint32Array(transferables.sortedIdPositionToIndex);
      }
      this.anchors = new Float64Array(transferables.anchors);
      this.idsAreSorted = transferables.idsAreSorted;
      this.indexBuilt = true;
    } else {
      this.ids = new RTA(Float64Array);
      this.idsSorted = new Float64Array(new BufferConstructor(0));
      this.sortedIdPositionToIndex = new Uint32Array(new BufferConstructor(0));
      this.anchors = new Float64Array(new BufferConstructor(0));
    }
  }

  /** Number of IDs stored in this index. */
  get size() {
    return this.ids.length;
  }

  /** Returns true if buildIndex() has been called and lookups are enabled. */
  isReady() {
    return this.indexBuilt;
  }

  /** Returns true if IDs were inserted in ascending order. */
  isSorted() {
    return this.idsAreSorted;
  }

  /**
   * Add an ID to the index.
   * @param id - The OSM entity ID to add.
   * @returns The internal array index where this ID was stored.
   * @throws If the index has already been built.
   */
  add(id: number): number {
    if (this.indexBuilt) throw Error("ID index already built.");
    if (this.ids.length > 0 && id < this.ids.at(-1)) this.idsAreSorted = false;
    return this.ids.push(id);
  }

  /**
   * Get the ID at a specific internal index.
   * @param index - The internal array index.
   * @returns The OSM entity ID at that index.
   */
  at(index: number): number {
    return this.ids.at(index);
  }

  /**
   * Check if an ID exists in this index.
   * @param id - The OSM entity ID to check.
   * @returns True if the ID exists in this index.
   */
  has(id: number): boolean {
    return this.getIndexFromId(id) !== -1;
  }

  /**
   * Build the index of IDs to positions.
   *
   * If the IDs are not sorted, we need to sort them and build a new index.
   * If the IDs are sorted, we can use the existing index.
   */
  buildIndex() {
    if (this.indexBuilt) throw Error("ID index already built.");
    this.ids.compact();
    if (!this.idsAreSorted) {
      // Build the sorted index
      const idsBuffer = new BufferConstructor(this.size * Float64Array.BYTES_PER_ELEMENT);
      const posBuffer = new BufferConstructor(this.size * Uint32Array.BYTES_PER_ELEMENT);
      this.idsSorted = new Float64Array(idsBuffer);
      this.sortedIdPositionToIndex = new Uint32Array(posBuffer);

      // Sort positions by ID, using the original position as a deterministic
      // tie-breaker for duplicate IDs.
      const sortedPositions = new Uint32Array(this.size);
      for (let i = 0; i < this.size; i++) sortedPositions[i] = i;
      sortedPositions.sort((a, b) => {
        const idDifference = this.ids.array[a]! - this.ids.array[b]!;
        return idDifference === 0 ? a - b : idDifference;
      });
      for (let i = 0; i < this.size; i++) {
        const position = sortedPositions[i]!;
        this.idsSorted[i] = this.ids.array[position]!;
        this.sortedIdPositionToIndex[i] = position;
      }
    } else {
      // Point to the same array
      this.idsSorted = this.ids.array;
      // Sorted position is already the insertion index; no identity map is needed.
      this.sortedIdPositionToIndex = new Uint32Array(new BufferConstructor(0));
    }

    // Build anchors (every blockSize-th key)
    const aLen = Math.ceil(this.size / BLOCK_SIZE);
    const sab = new BufferConstructor(aLen * Float64Array.BYTES_PER_ELEMENT);
    this.anchors = new Float64Array(sab, 0, aLen);
    for (let j = 0; j < aLen; j++) {
      const id = this.idsSorted[Math.min(j * BLOCK_SIZE, this.size - 1)];
      assertValue(id, "ID is undefined");
      this.anchors[j] = id;
    }

    this.indexBuilt = true;
  }

  /**
   * Look up the internal array index for an OSM entity ID.
   *
   * @param id - The OSM entity ID to look up.
   * @returns The internal array index, or -1 if not found.
   * @throws If the index has not been built.
   */
  getIndexFromId(id: number): number {
    if (!this.indexBuilt) throw Error("IdIndex not built.");

    // binary search anchors
    let lo = 0;
    let hi = this.anchors.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >>> 1;
      const anchor = this.anchors[mid];
      assertValue(anchor, "Anchor is undefined");
      if (anchor <= id) lo = mid;
      else hi = mid - 1;
    }
    const start = lo * BLOCK_SIZE;
    const end = Math.min(start + BLOCK_SIZE, this.idsSorted.length);

    // binary search within block
    let l = start;
    let r = end - 1;
    while (l <= r) {
      const m = (l + r) >>> 1;
      const v = this.idsSorted[m];
      assertValue(v, "Value is undefined");
      if (v === id) {
        if (this.idsAreSorted) return m;
        const index = this.sortedIdPositionToIndex[m];
        assertValue(index, "Position is undefined");
        return index;
      }
      if (v < id) l = m + 1;
      else r = m - 1;
    }

    // ID not found
    return -1;
  }

  /**
   * Pass an ID or an index, get both.
   */
  idOrIndex(i: IdOrIndex): [index: number, id: number] {
    if ("id" in i) return [this.getIndexFromId(i.id), i.id];
    return [i.index, this.at(i.index)];
  }

  /** Returns the sorted array of IDs for iteration. */
  get sorted() {
    return this.idsSorted;
  }

  /** @internal Iterate sorted IDs with their original storage positions. */
  *sortedEntries(): Generator<readonly [id: number, index: number]> {
    for (let i = 0; i < this.idsSorted.length; i++) {
      yield this.sortedEntry(i);
    }
  }

  /**
   * Iterate in canonical OSM file order: negative IDs first by increasing
   * absolute value, followed by non-negative IDs in ascending order.
   *
   * @internal
   */
  *osmSortedEntries(): Generator<readonly [id: number, index: number]> {
    let firstNonNegative = 0;
    while (firstNonNegative < this.idsSorted.length && this.idsSorted[firstNonNegative]! < 0) {
      firstNonNegative++;
    }

    // Numeric sorting places negative IDs in the opposite of canonical OSM
    // order. Reverse ID groups while preserving duplicate insertion order.
    let groupEnd = firstNonNegative;
    while (groupEnd > 0) {
      const id = this.idsSorted[groupEnd - 1];
      assertValue(id, "Sorted ID is undefined");
      let groupStart = groupEnd - 1;
      while (groupStart > 0 && this.idsSorted[groupStart - 1] === id) groupStart--;
      for (let position = groupStart; position < groupEnd; position++) {
        yield this.sortedEntry(position);
      }
      groupEnd = groupStart;
    }

    for (let position = firstNonNegative; position < this.idsSorted.length; position++) {
      yield this.sortedEntry(position);
    }
  }

  private sortedEntry(position: number): readonly [id: number, index: number] {
    const id = this.idsSorted[position];
    assertValue(id, "Sorted ID is undefined");
    if (this.idsAreSorted) return [id, position];
    const index = this.sortedIdPositionToIndex[position];
    assertValue(index, "Sorted position is undefined");
    return [id, index];
  }

  /**
   * Get transferable buffers for passing to another thread.
   * @returns Serializable representation of this index.
   * @throws If the index has not been built: the receiver treats the buffers as a built index.
   */
  transferables(): IdsTransferables {
    if (!this.indexBuilt) throw Error("ID index must be built before transfer.");
    const base: IdsTransferables = {
      ids: this.ids.array.buffer,
      anchors: this.anchors.buffer,
      idsAreSorted: this.idsAreSorted,
    };
    if (this.idsAreSorted) return base;
    return {
      ...base,
      sortedIds: this.idsSorted.buffer,
      sortedIdPositionToIndex: this.sortedIdPositionToIndex.buffer,
    };
  }

  /**
   * Get the approximate memory requirements for a given number of IDs in bytes.
   *
   * `idsAreSorted` defaults to true because PBF entity collections arrive in
   * ascending ID order and retain no separate sort buffers. Pass false when
   * estimating a programmatically built (unsorted) collection, which also
   * retains sorted IDs plus a position map.
   */
  static getBytesRequired(count: number, idsAreSorted = true) {
    if (count === 0) return 0;
    return (
      count * Float64Array.BYTES_PER_ELEMENT + // ids
      (idsAreSorted
        ? 0
        : count * (Float64Array.BYTES_PER_ELEMENT + Uint32Array.BYTES_PER_ELEMENT)) + // sort index
      Math.ceil(count / BLOCK_SIZE) * Float64Array.BYTES_PER_ELEMENT // anchors
    );
  }

  /**
   * Update a ContentHasher with the IDs data.
   * Uses the sorted IDs for consistent hashing regardless of insertion order.
   */
  updateHash(hasher: ContentHasher): ContentHasher {
    return hasher.update(this.idsSorted);
  }
}
