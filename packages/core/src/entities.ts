/**
 * Base class for OSM entity collections.
 *
 * Provides common ID and tag storage, streaming iteration, and sorted access.
 * Subclasses implement entity-specific storage and spatial indexing.
 *
 * @module
 */

import type { ContentHasher } from "@osmix/shared/content-hasher";
import type { GeoBbox2D, OsmEntity, OsmEntityType, OsmTags } from "@osmix/types";

import type { IdOrIndex, Ids, IdsTransferables } from "./ids.ts";
import type { Tags, TagsTransferables } from "./tags.ts";
import {
  TypedBufferAllocationError,
  type BufferType,
  type TypedBufferAllocationOperation,
  type TypedBufferType,
} from "./typed-arrays.ts";

export type OsmEntityIndexComponent = "ids" | "tags" | "entity-data";

/** Whether bbox coordinates describe a non-inverted spatial item. */
export function isValidSpatialBbox(
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): boolean {
  return minX <= maxX && minY <= maxY;
}

/** Structured entity-finalization failure suitable for actionable load diagnostics. */
export class OsmEntityIndexBuildError extends Error {
  readonly code = "OSM_ENTITY_INDEX_BUILD_FAILED";
  readonly stage = "entity-index-finalization";
  readonly entityType: OsmEntityType;
  readonly component: OsmEntityIndexComponent;
  readonly operation?: TypedBufferAllocationOperation;
  readonly typedArray?: string;
  readonly bufferType?: TypedBufferType;
  readonly elementCount?: number;
  readonly bytesPerElement?: number;
  readonly requiredBytes?: number;

  constructor(entityType: OsmEntityType, component: OsmEntityIndexComponent, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Failed to finalize ${entityType} ${component}: ${detail}`, { cause });
    this.name = "OsmEntityIndexBuildError";
    this.entityType = entityType;
    this.component = component;
    if (cause instanceof TypedBufferAllocationError) {
      this.operation = cause.operation;
      this.typedArray = cause.typedArray;
      this.bufferType = cause.bufferType;
      this.elementCount = cause.elementCount;
      this.bytesPerElement = cause.bytesPerElement;
      this.requiredBytes = cause.requiredBytes;
    }
  }
}

/**
 * Serializable representation of an Entities collection for worker transfer.
 * Combines ID and tag transferables; subclasses add entity-specific data.
 */
export interface EntitiesTransferables<T extends BufferType = BufferType>
  extends IdsTransferables<T>, TagsTransferables<T> {}

/**
 * Abstract base for typed entity collections.
 *
 * Lifecycle:
 * 1. **Ingest**: `addEntity()` (no lookups).
 * 2. **Finalize**: `buildIndex()`.
 * 3. **Query**: Lookups and iteration enabled.
 */
export abstract class Entities<T extends OsmEntity> {
  /** The type of entity stored in this collection ("node", "way", or "relation"). */
  indexType: OsmEntityType;
  /** ID storage and lookup */
  ids: Ids;
  /** Tag storage and search */
  tags: Tags;

  /** Whether buildIndex() has been called */
  protected indexBuilt = false;

  /**
   * Create a new Entities collection.
   * @param indexType - The entity type ("node", "way", or "relation").
   * @param ids - The ID storage instance.
   * @param tags - The tag storage instance.
   */
  constructor(indexType: OsmEntityType, ids: Ids, tags: Tags) {
    this.indexType = indexType;
    this.ids = ids;
    this.tags = tags;
  }

  /**
   * Get transferable objects for passing to another thread.
   */
  transferables(): EntitiesTransferables {
    return {
      ...this.ids.transferables(),
      ...this.tags.transferables(),
    };
  }

  /**
   * Check if the index is built and ready for use.
   */
  isReady() {
    return this.ids.isReady() && this.tags.isReady() && this.indexBuilt;
  }

  /** Number of entities in this collection. */
  get size() {
    return this.ids.size;
  }

  /**
   * Compact entity-specific typed arrays.
   * Called by `buildIndex()` after ID and tag indexes are built.
   * @abstract
   */
  abstract buildEntityIndex(): void;

  /**
   * Finalize indexes.
   * Must be called after adding entities and before querying.
   */
  buildIndex() {
    if (this.indexBuilt) return;
    this.buildIndexComponent("ids", () => this.ids.buildIndex());
    this.buildIndexComponent("tags", () => this.tags.buildIndex());
    this.buildIndexComponent("entity-data", () => this.buildEntityIndex());
    this.indexBuilt = true;
  }

  private buildIndexComponent(component: OsmEntityIndexComponent, build: () => void): void {
    try {
      build();
    } catch (cause) {
      if (cause instanceof OsmEntityIndexBuildError) throw cause;
      throw new OsmEntityIndexBuildError(this.indexType, component, cause);
    }
  }

  /**
   * Get the bounding box of an entity.
   * @param idOrIndex - Entity identifier (by ID or internal index).
   * @returns Geographic bounding box [minLon, minLat, maxLon, maxLat].
   * @abstract
   */
  abstract getEntityBbox(idOrIndex: IdOrIndex): GeoBbox2D;

  /**
   * Reconstruct a full entity object from index data.
   * @param index - Internal array index.
   * @param id - OSM entity ID.
   * @param tags - Optional pre-fetched tags.
   * @returns The complete entity object.
   * @abstract
   */
  abstract getFullEntity(index: number, id: number, tags?: OsmTags): T;

  /**
   * Add an entity to the index. Tags can be provided as an array of keys and values, or as an object.
   */
  addEntity(id: number, tags: number[], values: number[]): number;
  addEntity(id: number, tags: OsmTags): number;
  addEntity(id: number, tags: OsmTags | number[], values?: number[]): number {
    if (Array.isArray(tags)) {
      // Validate before `ids.add`, so a rejected entity leaves no ID without tags.
      if (values === undefined) throw Error("Values are required when tags is an array");
      if (tags.length !== values.length) {
        throw Error("Tag keys and values must have equal length.");
      }
      const entityIndex = this.ids.add(id);
      this.tags.addTagKeysAndValues(entityIndex, tags, values);
      return entityIndex;
    }
    const entityIndex = this.ids.add(id);
    this.tags.addTags(entityIndex, tags);
    return entityIndex;
  }

  /**
   * Get an entity by ID or index.
   */
  get(idOrIndex: IdOrIndex): T | null {
    const [index, id] = this.ids.idOrIndex(idOrIndex);
    if (index === -1) return null;
    return this.getFullEntity(index, id, this.tags.getTags(index));
  }

  /**
   * Get an entity by index.
   */
  getByIndex(index: number): T {
    return this.getFullEntity(index, this.ids.at(index), this.tags.getTags(index));
  }

  /**
   * Get multiple entities by their indexes.
   */
  getEntitiesByIndex(indexes: number[]): T[] {
    const entities: T[] = [];
    for (const index of indexes) {
      const entity = this.getByIndex(index);
      if (entity) entities.push(entity);
      else throw Error(`Entity not found at index ${index}`);
    }
    return entities;
  }

  /**
   * Iterate over all entities in the index.
   */
  *[Symbol.iterator](): Generator<T> {
    for (let i = 0; i < this.size; i++) {
      yield this.getFullEntity(i, this.ids.at(i), this.tags.getTags(i));
    }
  }

  /**
   * Get an entity by ID.
   */
  getById(id: number): T | null {
    const index = this.ids.getIndexFromId(id);
    if (index !== -1) return this.getFullEntity(index, id, this.tags.getTags(index));
    return null;
  }

  /**
   * Iterate over entities sorted by ID.
   */
  *sorted(): Generator<T> {
    for (const [id, index] of this.ids.sortedEntries()) {
      yield this.getFullEntity(index, id, this.tags.getTags(index));
    }
  }

  /** @internal Iterate entities in canonical OSM file order. */
  *osmSorted(): Generator<T> {
    for (const [id, index] of this.ids.osmSortedEntries()) {
      yield this.getFullEntity(index, id, this.tags.getTags(index));
    }
  }

  /**
   * Search for entities with a specific tag key and optional value.
   */
  search(key: string, val?: string): T[] {
    const keyIndex = this.tags.find(key);
    const entities = this.tags.hasKey(keyIndex).map((index) => this.getByIndex(index));
    if (val === undefined) return entities;
    return entities.filter((entity) => entity.tags?.[key] === val);
  }

  /**
   * Update a ContentHasher with this entity collection's base data (IDs and tags).
   * Subclasses should override to add entity-specific data.
   */
  updateHash(hasher: ContentHasher): ContentHasher {
    return this.ids.updateHash(this.tags.updateHash(hasher));
  }
}
