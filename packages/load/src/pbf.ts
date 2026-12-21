/**
 * PBF loading and serialization utilities.
 *
 * Provides functions for loading OSM PBF data into Osm indexes and
 * serializing Osm indexes back to PBF format. Supports streaming
 * for memory-efficient processing of large datasets.
 *
 * @module
 */

import { Osm, type OsmLoadDiagnostics, type OsmOptions } from "@osmix/core";
import { OsmBlocksToJsonTransformStream, OsmJsonToBlocksTransformStream } from "@osmix/json";
import {
  type AsyncGeneratorValue,
  OsmBlocksToPbfBytesTransformStream,
  OsmPbfBytesToBlocksTransformStream,
  readOsmPbf,
} from "@osmix/pbf";
import { logProgress, type ProgressEvent, progressEvent } from "@osmix/shared/progress";
import type {
  GeoBbox2D,
  OsmEntityType,
  OsmEntityTypeMap,
  OsmNode,
  OsmRelation,
  OsmWay,
} from "@osmix/types";
import { isRestrictionRelation } from "@osmix/types/utils";

import { createReadableEntityStreamFromOsm } from "./entity-stream.ts";
import {
  type ExtractTagFilterRules,
  hasExtractTagFilter,
  normalizeTagFilterRules,
  relationMatchesExtractTagRules,
  wayMatchesExtractTagRules,
} from "./extract-tag-filter.ts";
import { createExtract, type ExtractStrategy, OsmExtractNodeIndexError } from "./extract.ts";
import {
  buildSelectedOsmSpatialIndexes,
  getOsmStorableBufferBytes,
  getOsmTypedBufferBytes,
  projectOsmLoad,
  selectOsmLoadProfile,
  selectOsmSpatialIndexes,
  setOsmLoadDecision,
  type OsmLoadCapabilities,
  type OsmLoadDecision,
  type OsmLoadProfile,
  type OsmSpatialIndexSelection,
} from "./load-profile.ts";
import { pruneUnreferencedNodes } from "./prune-nodes.ts";

/** When `extractBbox` is set but `extractStrategy` is omitted, default to in-stream simple extract. */
function resolveEffectiveExtractStrategy(
  extractBbox: GeoBbox2D | undefined,
  extractStrategy: ExtractStrategy | undefined,
): ExtractStrategy | undefined {
  if (extractStrategy !== undefined) return extractStrategy;
  if (extractBbox !== undefined) return "simple";
  return undefined;
}

/**
 * Options for loading OSM data from PBF.
 */
export interface OsmFromPbfOptions extends OsmOptions {
  /** Bbox to extract. Without `extractStrategy`, it is applied in-stream as `"simple"`. */
  extractBbox: GeoBbox2D;
  /**
   * `"simple"` filters while streaming and keeps relations by their node and way members
   * only: relation members are dropped, so relations made only of relations are left out.
   * `createExtract(osm, bbox, "simple")` keeps nested relations that reach the bbox. The other
   * strategies load the whole file, then run `createExtract`.
   */
  extractStrategy: ExtractStrategy;
  /** Optional tag-filter rules (worker-safe). Omitted => no tag filtering. */
  extractTagFilter?: ExtractTagFilterRules;
  filter<T extends OsmEntityType>(type: T, entity: OsmEntityTypeMap[T], osmix: Osm): boolean;
  /**
   * Spatial-index profile. Defaults to Full for library compatibility; the merge
   * app passes Auto so large datasets can use its reduced-memory View profile.
   */
  loadProfile: OsmLoadProfile;
  /** Runtime memory limits used when resolving the Auto profile. */
  loadCapabilities: OsmLoadCapabilities;
  /** Exact spatial indexes to build. Takes precedence over `loadProfile`. */
  spatialIndexes: OsmSpatialIndexSelection;
}

/** Where a PBF broke the nodes, ways, relations order that loading requires. */
export type OsmPbfEntityOrderViolation =
  | "nodes-after-ways"
  | "ways-after-relations"
  | "nodes-after-relations";

/**
 * A PBF load requires standard Type_then_ID ordering: all nodes, then all ways, then all
 * relations. Nodes after relations are accepted unless a bbox extract has already indexed them.
 */
export class OsmPbfEntityOrderError extends Error {
  readonly code = "OSM_PBF_ENTITY_ORDER";
  readonly stage = "pbf-ingest";
  readonly expectedOrder = "nodes-ways-relations";
  readonly violation: OsmPbfEntityOrderViolation;

  constructor(violation: OsmPbfEntityOrderViolation = "nodes-after-ways") {
    super(
      `This PBF contains ${violation.replaceAll("-", " ")}. Loading requires standard Type_then_ID ordering (all nodes, then all ways, then all relations).`,
    );
    this.name = "OsmPbfEntityOrderError";
    this.violation = violation;
  }
}

function toCoreLoadDiagnostics(
  osm: Osm,
  decision: OsmLoadDecision,
  phaseTimingsMs: Record<string, number>,
): OsmLoadDiagnostics {
  const transferables = osm.transferables();
  const finiteBudget = (value: number | undefined) =>
    value !== undefined && Number.isFinite(value) ? value : undefined;
  return {
    requestedProfile: decision.requestedProfile,
    selectedProfile: decision.resolvedProfile,
    reasons: decision.diagnostics,
    bytes: {
      residentTypedBuffers: getOsmTypedBufferBytes(osm),
      projectedTypedBufferPeak: decision.selectedPeak.projectedTypedArrayPeakBytes,
      largestPlannedAllocation: decision.selectedPeak.largestPlannedAllocationBytes,
      storageBytes: getOsmStorableBufferBytes(osm),
    },
    budgets: {
      ...(finiteBudget(decision.limits.projectedTypedArrayPeakBytes) !== undefined
        ? { workingSet: decision.limits.projectedTypedArrayPeakBytes }
        : {}),
      ...(finiteBudget(decision.limits.largestPlannedAllocationBytes) !== undefined
        ? { singleAllocation: decision.limits.largestPlannedAllocationBytes }
        : {}),
      allNodeSpatialIndex: decision.limits.allNodeSpatialIndexBytes,
      ...(decision.capabilities.arrayBufferMaxBytes !== undefined
        ? { arrayBufferCeiling: decision.capabilities.arrayBufferMaxBytes }
        : {}),
      ...(decision.capabilities.sharedArrayBufferMaxBytes !== undefined
        ? { sharedArrayBufferCeiling: decision.capabilities.sharedArrayBufferMaxBytes }
        : {}),
    },
    phaseTimingsMs,
    counters: {
      taggedNodes: osm.nodes.tags.taggedEntityCount,
      taggedWays: osm.ways.tags.taggedEntityCount,
      taggedRelations: osm.relations.tags.taggedEntityCount,
      nodeTagPairs: transferables.nodes.tagKeys.byteLength / Uint32Array.BYTES_PER_ELEMENT,
      wayTagPairs: transferables.ways.tagKeys.byteLength / Uint32Array.BYTES_PER_ELEMENT,
      relationTagPairs: transferables.relations.tagKeys.byteLength / Uint32Array.BYTES_PER_ELEMENT,
      wayReferences: transferables.ways.refs.byteLength / Uint32Array.BYTES_PER_ELEMENT,
      missingWayReferences:
        transferables.ways.missingRefIds.byteLength / Float64Array.BYTES_PER_ELEMENT,
      relationMembers:
        transferables.relations.memberRefs.byteLength / Float64Array.BYTES_PER_ELEMENT,
    },
  };
}

/**
 * Node tag rules are not applied here: nodes stream before the ways that reference them, so
 * `pruneUnreferencedNodes` applies them after ingestion.
 */
function composeNodeIngestFilter(
  bboxFilter: ((node: OsmNode) => boolean) | undefined,
  entityFilter: OsmFromPbfOptions["filter"] | undefined,
  osm: Osm,
): ((node: OsmNode) => boolean) | undefined {
  if (!bboxFilter && !entityFilter) return undefined;
  return (node: OsmNode) => {
    if (bboxFilter && !bboxFilter(node)) return false;
    if (entityFilter && !entityFilter("node", node, osm)) return false;
    return true;
  };
}

function composeWayIngestFilter(
  spatialFilter: ((way: OsmWay) => OsmWay | null) | undefined,
  tagRules: ExtractTagFilterRules | null,
  entityFilter: OsmFromPbfOptions["filter"] | undefined,
  osm: Osm,
): ((way: OsmWay) => OsmWay | null) | undefined {
  const applyWayTags = tagRules !== null && tagRules.ways.length > 0;
  if (!spatialFilter && !applyWayTags && !entityFilter) return undefined;
  return (way: OsmWay) => {
    let w: OsmWay | null = way;
    if (spatialFilter) {
      w = spatialFilter(way);
      if (w === null) return null;
    }
    if (applyWayTags && !wayMatchesExtractTagRules(w, tagRules!)) return null;
    if (entityFilter && !entityFilter("way", w, osm)) return null;
    return w;
  };
}

function composeRelationIngestFilter(
  spatialFilter: ((relation: OsmRelation) => OsmRelation | null) | undefined,
  tagRules: ExtractTagFilterRules | null,
  entityFilter: OsmFromPbfOptions["filter"] | undefined,
  osm: Osm,
): ((relation: OsmRelation) => OsmRelation | null) | undefined {
  const applyRelationTags = tagRules !== null && tagRules.relations.length > 0;
  if (!spatialFilter && !applyRelationTags && !entityFilter) return undefined;
  return (relation: OsmRelation) => {
    let r: OsmRelation | null = relation;
    if (spatialFilter) {
      r = spatialFilter(relation);
      if (r === null) return null;
    }
    if (applyRelationTags && !relationMatchesExtractTagRules(r, tagRules!)) return null;
    if (entityFilter && !entityFilter("relation", r, osm)) return null;
    return r;
  };
}

/**
 * Read only the header block from PBF data without parsing entities.
 * Useful for previewing metadata before loading the entire dataset.
 */
export async function readOsmPbfHeader(data: Parameters<typeof readOsmPbf>[0]) {
  const { header } = await readOsmPbf(data);
  return header;
}

/**
 * Create a new Osm index from PBF data (stream or buffer).
 * Parses all OSM entities, builds ID and tag indexes, and constructs spatial indexes.
 * Supports optional bbox extraction and entity filtering during ingestion.
 */
export async function fromPbf(
  data: AsyncGeneratorValue<Uint8Array<ArrayBufferLike>>,
  options: Partial<OsmFromPbfOptions> = {},
  onProgress: (progress: ProgressEvent) => void = logProgress,
): Promise<Osm> {
  const createOsm = startCreateOsmFromPbf(data, options);
  do {
    const { value, done } = await createOsm.next();
    if (done) return value;
    onProgress(value);
  } while (true);
}

/**
 * Parse raw PBF data into an Osm index.
 * Yields progress events during parsing and index building.
 * Returns the completed Osm instance when done.
 */
export async function* startCreateOsmFromPbf(
  data: AsyncGeneratorValue<Uint8Array<ArrayBufferLike>>,
  options: Partial<OsmFromPbfOptions> = {},
): AsyncGenerator<ProgressEvent, Osm> {
  const totalStartedAt = performance.now();
  let entityIndexesMs = 0;
  const { extractBbox, extractStrategy } = options;
  const effectiveExtractStrategy = resolveEffectiveExtractStrategy(extractBbox, extractStrategy);
  const tagRules = options.extractTagFilter
    ? normalizeTagFilterRules(options.extractTagFilter)
    : null;
  const tagRulesActive = tagRules !== null && hasExtractTagFilter(tagRules) ? tagRules : null;
  const entityFilter = options.filter;
  // Strategies other than simple run `createExtract` after loading, which needs the all-node
  // index. Fail before parsing when the requested indexes can't include it.
  const extractAfterLoad =
    extractBbox !== undefined &&
    effectiveExtractStrategy !== undefined &&
    effectiveExtractStrategy !== "simple"
      ? { bbox: extractBbox, strategy: effectiveExtractStrategy }
      : undefined;
  if (
    extractAfterLoad &&
    (options.spatialIndexes !== undefined
      ? !options.spatialIndexes.nodes.includes("all")
      : options.loadProfile === "view")
  ) {
    throw new OsmExtractNodeIndexError(extractAfterLoad.strategy);
  }
  const { header, blocks } = await readOsmPbf(data);
  let osm = new Osm({
    ...options,
    header,
  });
  if (extractBbox) {
    osm.header.bbox = {
      left: extractBbox[0],
      bottom: extractBbox[1],
      right: extractBbox[2],
      top: extractBbox[3],
    };
  }

  const simpleSpatialNodeFilter =
    extractBbox && effectiveExtractStrategy === "simple"
      ? (node: OsmNode) => {
          return (
            node.lon >= extractBbox[0] &&
            node.lon <= extractBbox[2] &&
            node.lat >= extractBbox[1] &&
            node.lat <= extractBbox[3]
          );
        }
      : undefined;

  const nodeIngestFilter = composeNodeIngestFilter(simpleSpatialNodeFilter, entityFilter, osm);

  let blockCount = 0;
  let wayIngestionStarted = false;
  let relationIngestionStarted = false;
  for await (const block of blocks) {
    const blockStringIndexMap = osm.stringTable.createBlockIndexMap(block.stringtable);

    for (const group of block.primitivegroup) {
      const { nodes, ways, relations, dense } = group;
      if (nodes && nodes.length > 0) throw Error("Nodes must be dense!");

      if (dense && dense.id.length > 0) {
        if (wayIngestionStarted) throw new OsmPbfEntityOrderError("nodes-after-ways");
        // A simple bbox extract indexes nodes when relations start, so later nodes can't join.
        if (osm.nodes.isReady()) throw new OsmPbfEntityOrderError("nodes-after-relations");
        osm.nodes.addDenseNodes(dense, block, blockStringIndexMap, nodeIngestFilter);
      }

      if (ways.length > 0) {
        if (relationIngestionStarted) throw new OsmPbfEntityOrderError("ways-after-relations");
        // Nodes are finished, build their index.
        if (!osm.nodes.isReady()) {
          const startedAt = performance.now();
          osm.nodes.buildIndex();
          entityIndexesMs += performance.now() - startedAt;
        }
        wayIngestionStarted = true;
        const simpleWaySpatial =
          extractBbox && effectiveExtractStrategy === "simple"
            ? (way: OsmWay) => {
                const refs = way.refs.filter((ref) => osm.nodes.ids.has(ref));
                if (refs.length === 0) return null;
                return {
                  ...way,
                  refs,
                };
              }
            : undefined;
        osm.ways.addWays(
          ways,
          blockStringIndexMap,
          composeWayIngestFilter(simpleWaySpatial, tagRulesActive, entityFilter, osm),
          (id) => osm.nodes.ids.getIndexFromId(id),
        );
      }

      if (relations.length > 0) {
        relationIngestionStarted = true;
        // The simple extract keeps relation members by looking up nodes, which a file with no
        // ways has not indexed yet.
        if (simpleSpatialNodeFilter && !osm.nodes.isReady()) {
          const startedAt = performance.now();
          osm.nodes.buildIndex();
          entityIndexesMs += performance.now() - startedAt;
        }
        if (!osm.ways.isReady()) {
          const startedAt = performance.now();
          osm.ways.buildIndex();
          entityIndexesMs += performance.now() - startedAt;
        }
        const simpleRelationSpatial =
          extractBbox && effectiveExtractStrategy === "simple"
            ? (relation: OsmRelation) => {
                const members = relation.members.filter((member) => {
                  if (member.type === "node") return osm.nodes.ids.has(member.ref);
                  if (member.type === "way") return osm.ways.ids.has(member.ref);
                  return false;
                });
                if (members.length === 0) return null;
                // A restriction missing a member would restrict the wrong turn.
                if (isRestrictionRelation(relation) && members.length < relation.members.length) {
                  return null;
                }
                return {
                  ...relation,
                  members,
                };
              }
            : undefined;
        osm.relations.addRelations(
          relations,
          blockStringIndexMap,
          composeRelationIngestFilter(simpleRelationSpatial, tagRulesActive, entityFilter, osm),
        );
      }
    }

    blockCount++;
    yield progressEvent(
      `Processed ${blockCount.toLocaleString()} blocks, ${osm.nodes.size.toLocaleString()} nodes, ${osm.ways.size.toLocaleString()} ways, and ${osm.relations.size.toLocaleString()} relations added.`,
      "info",
      true,
    );
  }

  yield progressEvent(
    `${osm.nodes.size.toLocaleString()} nodes, ${osm.ways.size.toLocaleString()} ways, and ${osm.relations.size.toLocaleString()} relations added.`,
  );
  const parseFinishedAt = performance.now();
  const parseMs = parseFinishedAt - totalStartedAt - entityIndexesMs;
  yield progressEvent("Building ID and tag indexes...");
  const entityIndexesStartedAt = performance.now();
  osm.buildIndexes();
  entityIndexesMs += performance.now() - entityIndexesStartedAt;

  if (tagRulesActive !== null && tagRulesActive.nodes.length > 0) {
    yield progressEvent("Removing nodes not referenced or matched by the node tag filter...");
    const sourceNodeCount = osm.nodes.size;
    const pruneStartedAt = performance.now();
    osm = pruneUnreferencedNodes(osm, tagRulesActive.nodes);
    entityIndexesMs += performance.now() - pruneStartedAt;
    yield progressEvent(
      `Removed ${(sourceNodeCount - osm.nodes.size).toLocaleString()} unreferenced nodes.`,
    );
  }

  const projection = projectOsmLoad(osm);
  let decision: OsmLoadDecision;
  if (options.spatialIndexes !== undefined) {
    decision = selectOsmSpatialIndexes(
      options.spatialIndexes,
      projection,
      options.loadCapabilities,
    );
  } else if (options.loadProfile !== undefined) {
    decision = selectOsmLoadProfile(options.loadProfile, projection, options.loadCapabilities);
  } else {
    decision = selectOsmLoadProfile("full", projection, options.loadCapabilities);
  }
  // Auto can resolve to View, which leaves out the all-node index.
  if (extractAfterLoad && !decision.spatialIndexes.nodes.includes("all")) {
    throw new OsmExtractNodeIndexError(extractAfterLoad.strategy);
  }
  setOsmLoadDecision(osm, decision);
  yield progressEvent(
    `Using ${decision.resolvedProfile === "full" ? "Full" : "View"} load profile${decision.requestedProfile === "auto" ? " (selected automatically)" : ""}.`,
    decision.resolvedProfile === "view" ? "warn" : "info",
  );
  for (const diagnostic of decision.diagnostics) {
    yield progressEvent(diagnostic.message, diagnostic.level === "warning" ? "warn" : "info");
  }
  yield progressEvent("Building selected spatial indexes...");
  const spatialIndexesStartedAt = performance.now();
  const spatialIndexPhaseTimingsMs: Record<string, number> = {};
  buildSelectedOsmSpatialIndexes(osm, decision.spatialIndexes, spatialIndexPhaseTimingsMs);
  const spatialIndexesMs = performance.now() - spatialIndexesStartedAt;
  const phaseTimingsMs: Record<string, number> = {
    parse: parseMs,
    entityIndexes: entityIndexesMs,
    ...spatialIndexPhaseTimingsMs,
    spatialIndexes: spatialIndexesMs,
  };

  if (extractAfterLoad) {
    yield progressEvent(`Creating extract using strategy ${extractAfterLoad.strategy}...`);
    const extractStartedAt = performance.now();
    const extractedOsm = createExtract(osm, extractAfterLoad.bbox, extractAfterLoad.strategy);
    phaseTimingsMs["extract"] = performance.now() - extractStartedAt;
    phaseTimingsMs["total"] = performance.now() - totalStartedAt;
    const extractedDiagnostics = toCoreLoadDiagnostics(extractedOsm, decision, phaseTimingsMs);
    extractedDiagnostics.reasons = [
      ...extractedDiagnostics.reasons,
      {
        code: "extract-inherits-source-load-decision",
        level: "info",
        message:
          "Extract diagnostics inherit the source PBF profile decision and capabilities; resident and storage bytes describe the completed extract.",
      },
    ];
    extractedOsm.setLoadDiagnostics(extractedDiagnostics);
    setOsmLoadDecision(extractedOsm, decision);
    yield progressEvent(`Finished creating extract. Loaded ${osm.id} PBF data into Osmix.`);
    return extractedOsm;
  }

  phaseTimingsMs["total"] = performance.now() - totalStartedAt;
  osm.setLoadDiagnostics(toCoreLoadDiagnostics(osm, decision, phaseTimingsMs));
  yield progressEvent(`Finished loading ${osm.id} PBF data into Osmix.`);
  return osm;
}

/**
 * Convert the OSM index to a ReadableStream of PBF-encoded bytes.
 * Entities are streamed, transformed into PBF blocks, and encoded on the fly.
 * Suitable for piping to file or network streams.
 */
export function toPbfStream(osm: Osm): ReadableStream<Uint8Array> {
  return createReadableEntityStreamFromOsm(osm)
    .pipeThrough(new OsmJsonToBlocksTransformStream())
    .pipeThrough(new OsmBlocksToPbfBytesTransformStream());
}

/**
 * Convert the OSM index to a single in-memory PBF buffer.
 * Collects all streamed chunks into a contiguous Uint8Array.
 * For large datasets, prefer osmToPbfStream to avoid memory pressure.
 */
export async function toPbfBuffer(osm: Osm): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      chunks.push(chunk);
      byteLength += chunk.byteLength;
    },
  });
  await toPbfStream(osm).pipeTo(writable);
  const combined = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Transform OSM PBF data into a stream of JSON entities.
 */
export function transformOsmPbfToJson(data: ArrayBufferLike | ReadableStream) {
  const dataStream =
    data instanceof ReadableStream
      ? data
      : new ReadableStream({
          start: (controller) => {
            controller.enqueue(new Uint8Array(data));
            controller.close();
          },
        });
  return dataStream
    .pipeThrough(new OsmPbfBytesToBlocksTransformStream())
    .pipeThrough(new OsmBlocksToJsonTransformStream());
}
