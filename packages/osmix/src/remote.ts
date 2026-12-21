/**
 * Worker-based remote API for OSM operations.
 *
 * OsmixRemote manages a pool of browser or Node workers and provides a high-level API
 * for loading, querying, and manipulating OSM data off the main thread.
 * Uses SharedArrayBuffer for efficient multi-worker data sharing when available.
 *
 * @module
 */

import type { OsmChangeTypes, MergePlanOptions, PlanDecision } from "@osmix/change";
import { Osm, type OsmInfo, type OsmOptions, type OsmTransferables } from "@osmix/core";
import type { GeoParquetReadOptions } from "@osmix/geoparquet";
import { type GtfsConversionOptions, GtfsArchive } from "@osmix/gtfs";
import type { OsmFromPbfOptions, OsmLoadDecision } from "@osmix/load";
import type {
  DefaultSpeeds,
  HighwayFilter,
  RouteOptions,
  RouteResult,
  RoutingGraphTransferables,
} from "@osmix/router";
import { inspectBackingBuffers, isSharedArrayBuffer } from "@osmix/shared/backing-buffers";
import type { Progress } from "@osmix/shared/progress";
import { streamToBytes } from "@osmix/shared/stream-to-bytes";
import type { GeoBbox2D, LonLat, OsmEntityType, Tile } from "@osmix/types";
import * as Comlink from "comlink";

import {
  canShareArrayBuffers,
  getOsmixCapabilities,
  type OsmixMode,
  type WorkerRuntime,
} from "./capabilities.ts";
import { installStructuredComlinkErrorTransferHandler } from "./comlink-errors.ts";
import type { MergeMatchingFilter, MergePlanBulkRequest, MergePlanFilter } from "./plan-session.ts";
import type { DrawToRasterTileOptions } from "./raster.ts";
import { supportsReadableStreamTransfer, transfer } from "./utils.ts";
import {
  createOsmixWorkerConnection,
  createOsmixWorkerPool,
  defaultOsmixWorkerUrl,
  type OsmixWorkerPool,
  type OsmixWorkerPoolDiagnostics,
} from "./worker-pool.ts";
import { OsmixWorker } from "./worker.ts";

installStructuredComlinkErrorTransferHandler();

/** Identifier for an OSM dataset: string ID, Osm instance, or OsmInfo object. */
export type OsmId = string | Osm | OsmInfo;

/** Supported file types for OSM data loading. */
export type OsmFileType = "pbf" | "geojson" | "shapefile" | "geoparquet" | "gtfs";

/** All supported file types for display/selection purposes. */
export const OSM_FILE_TYPES: OsmFileType[] = ["pbf", "geojson", "shapefile", "geoparquet", "gtfs"];

/**
 * Detect file type from filename extension.
 * Returns "pbf" as default for unknown extensions.
 */
export function detectFileType(fileName: string): OsmFileType {
  const lowerName = fileName.toLowerCase();
  if (lowerName.endsWith(".geojson") || lowerName.endsWith(".json")) {
    return "geojson";
  }
  if (lowerName.endsWith(".zip")) {
    return "shapefile";
  }
  if (lowerName.endsWith(".parquet")) {
    return "geoparquet";
  }
  return "pbf";
}

type DatasetMember = "nodes" | "ways" | "relations";

type BoundDatasetMethod<F> = F extends (osmId: OsmId, ...args: infer Args) => infer Return
  ? (...args: Args) => Return
  : never;

type DatasetProxyMethodName =
  | "get"
  | "getLoadDecision"
  | "has"
  | "isReady"
  | "search"
  | "getVectorTile"
  | "getRasterTile"
  | "toPbfData"
  | "toPbfBlob"
  | "toPbfFile"
  | "toPbf"
  | "negativeIdMap"
  | "transferOut"
  | "delete"
  | "buildRoutingGraph"
  | "hasRoutingGraph"
  | "findNearestRoutableNode"
  | "route"
  | "planDeduplication"
  | "applyChangesAndReplace"
  | "setChangesetFilters"
  | "getChangesetPage"
  | "synchronizeDataset";

type PlanDatasetProxyMethodName =
  | "planMerge"
  | "getMergePlanOverview"
  | "setMergePlanFilter"
  | "getMergePlanPage"
  | "getMergePlanFeature"
  | "getMergePlanFeaturePage"
  | "getMergePlanTile"
  | "getMergeMatchingPage"
  | "getMergeUncopiedTagPage"
  | "getMergePlanOsc"
  | "setMergePlanDecisions"
  | "applyMergePlanBulk"
  | "previewMergePlanBulk"
  | "applyMergePlan"
  | "clearMergePlan";

type OsmRemoteDatasetMethods<T extends OsmixWorker> = {
  [K in DatasetProxyMethodName | PlanDatasetProxyMethodName]: BoundDatasetMethod<OsmixRemote<T>[K]>;
};

type DatasetMemberMethodName = "size" | "getById" | "search";

type MemberRemoteMethodName<
  M extends DatasetMember,
  K extends DatasetMemberMethodName,
> = `${M}${Capitalize<K>}`;

type OsmRemoteDatasetMemberMethods<T extends OsmixWorker, M extends DatasetMember> = {
  [K in DatasetMemberMethodName]: BoundDatasetMethod<OsmixRemote<T>[MemberRemoteMethodName<M, K>]>;
};

/**
 * Object-oriented handle for a remote Osm dataset.
 *
 * Includes `OsmInfo` fields (`id`, `bbox`, `header`, `stats`) plus convenience
 * methods so callers do not need to pass IDs repeatedly.
 *
 * Method forwarding is proxied from `OsmixRemote` at runtime. Any public
 * `OsmixRemote` method with signature `(osmId, ...args)` is exposed here,
 * with `osmId` automatically bound to this dataset's `id`.
 */
class OsmRemoteDatasetBase<T extends OsmixWorker = OsmixWorker> implements OsmInfo {
  readonly remote: OsmixRemote<T>;
  id: string;
  readonly bbox: OsmInfo["bbox"];
  readonly header: OsmInfo["header"];
  readonly stats: OsmInfo["stats"];
  readonly spatialIndexes: OsmInfo["spatialIndexes"];
  readonly loadDiagnostics: OsmInfo["loadDiagnostics"];
  readonly nodes: OsmRemoteDatasetMemberMethods<T, "nodes">;
  readonly ways: OsmRemoteDatasetMemberMethods<T, "ways">;
  readonly relations: OsmRemoteDatasetMemberMethods<T, "relations">;

  constructor(remote: OsmixRemote<T>, id: string, info: Omit<OsmInfo, "id">) {
    this.remote = remote;
    this.id = id;
    this.bbox = info.bbox;
    this.header = info.header;
    this.stats = info.stats;
    this.spatialIndexes = info.spatialIndexes;
    this.loadDiagnostics = info.loadDiagnostics;
    this.nodes = this.createMemberProxy("nodes");
    this.ways = this.createMemberProxy("ways");
    this.relations = this.createMemberProxy("relations");
  }

  private createMemberProxy<M extends DatasetMember>(
    member: M,
  ): OsmRemoteDatasetMemberMethods<T, M> {
    return new Proxy({} as OsmRemoteDatasetMemberMethods<T, M>, {
      get: (_target, prop) => {
        if (typeof prop !== "string") return undefined;
        const method = `${member}${prop.charAt(0).toUpperCase()}${prop.slice(1)}`;
        const remoteValue = Reflect.get(this.remote, method);
        if (typeof remoteValue !== "function") return undefined;
        return (...args: unknown[]) => remoteValue.call(this.remote, this.id, ...args);
      },
    });
  }

  async rename(toId: string) {
    await this.remote.rename(this.id, toId);
    this.id = toId;
  }

  merge(patch: OsmId, options: MergePlanOptions = {}) {
    return this.remote.merge(this, patch, options);
  }
}

export type OsmRemoteDataset<T extends OsmixWorker = OsmixWorker> = OsmRemoteDatasetBase<T> &
  OsmRemoteDatasetMethods<T>;

function createOsmRemoteDataset<T extends OsmixWorker = OsmixWorker>(
  remote: OsmixRemote<T>,
  id: string,
  info: Omit<OsmInfo, "id">,
): OsmRemoteDataset<T> {
  const base = new OsmRemoteDatasetBase<T>(remote, id, info);
  return new Proxy(base, {
    get: (target, prop, receiver) => {
      const value = Reflect.get(target, prop, receiver);
      if (value !== undefined) return value;
      if (typeof prop !== "string") return value;

      const remoteValue = Reflect.get(target.remote, prop);
      if (typeof remoteValue !== "function") return remoteValue;
      return (...args: unknown[]) => remoteValue.call(target.remote, target.id, ...args);
    },
  }) as OsmRemoteDataset<T>;
}
export interface OsmixRemoteOptions {
  /**
   * Number of workers to create. Defaults to `getOsmixCapabilities().maxWorkers`:
   * the hardware concurrency when `SharedArrayBuffer`s can be shared across
   * threads (cross-origin isolated browsers, Node), otherwise 1.
   */
  workerCount?: number;
  onProgress?: (progress: Progress) => void;
  /**
   * Custom worker URL for extended OsmixWorker implementations.
   * When provided, workers will be created from this URL instead of the default.
   *
   * @example
   * // Use a custom worker with extended functionality
   * const remote = await createRemote({
   *   workerUrl: new URL("./my-custom.worker.ts", import.meta.url)
   * })
   */
  workerUrl?: URL;
  /** Override automatic browser/Bun Web Worker or Node worker-thread selection. */
  workerRuntime?: WorkerRuntime | "auto";
  /**
   * Run the `OsmixWorker` on the calling thread instead of spawning a
   * Worker. The API is identical but nothing runs in parallel and long
   * operations will block the current thread. This is the supported path for
   * worker. This is useful for tests and explicitly blocking workflows.
   */
  inProcess?: boolean;
  /** Maximum times a failed worker slot is recreated. Defaults to one. */
  restartAttempts?: number;
  /** Maximum time to rehydrate a replacement worker. Defaults to 10 seconds. */
  restoreTimeoutMs?: number;
}

/** Worker lane used by {@link OsmixRemote.runWithWorker}. */
export type OsmixWorkerLane = "any" | "compute" | "control";

/** Scheduling controls for a managed custom-worker operation. */
export interface OsmixRunWithWorkerOptions {
  /** Cancel a queued operation. Running work must still cooperate to stop early. */
  signal?: AbortSignal;
  /** Prefer control worker zero, compute workers, or any available worker. */
  lane?: OsmixWorkerLane;
  /** Higher values run before lower-priority queued work; equal priorities stay FIFO. */
  priority?: number;
  /** Retry once after a successful worker restart and rehydration. Defaults to never. */
  retry?: "never" | "once";
  /** Reject and restart a worker when this operation exceeds the supplied duration. */
  timeoutMs?: number;
}

/** A known worker dataset could not be reconstructed after its worker restarted. */
export class OsmixDatasetLossError extends Error {
  readonly datasetIds: readonly string[];
  readonly workerIndex: number;
  override readonly cause: unknown;

  constructor(datasetIds: readonly string[], workerIndex: number, cause?: unknown) {
    super(
      `Worker ${workerIndex} restarted without a replayable source for dataset${
        datasetIds.length === 1 ? "" : "s"
      }: ${datasetIds.join(", ")}`,
      { cause },
    );
    this.name = "OsmixDatasetLossError";
    this.datasetIds = [...datasetIds];
    this.workerIndex = workerIndex;
    this.cause = cause;
  }
}

/**
 * A dataset was deleted or renamed away while an operation that registers it was running.
 * The removal wins: the operation does not register the dataset for restart recovery.
 */
export class OsmixDatasetRemovedError extends Error {
  readonly datasetId: string;

  constructor(datasetId: string) {
    super(`Dataset ${datasetId} was deleted or renamed while it was being loaded or replaced`);
    this.name = "OsmixDatasetRemovedError";
    this.datasetId = datasetId;
  }
}

/** A broadcast state change may have left worker slots with divergent state. */
export class OsmixRemoteStateError extends Error {
  readonly operation: string;
  override readonly cause: unknown;

  constructor(operation: string, cause: unknown) {
    super(`The Osmix worker pool is unusable after a partial ${operation}`, { cause });
    this.name = "OsmixRemoteStateError";
    this.operation = operation;
    this.cause = cause;
  }
}

/** The mutations that can commit before their result reaches every worker. */
export type OsmixCommittedMutation = "applyChangesAndReplace" | "applyMergePlan" | "merge";

/** A worker mutation succeeded, but subsequent synchronization or result lookup failed. */
export class OsmixCommittedMutationError extends Error {
  readonly committed = true;
  readonly operation: OsmixCommittedMutation;
  readonly osmId: string;
  override readonly cause: unknown;

  constructor(operation: OsmixCommittedMutation, osmId: string, cause: unknown) {
    super(
      `The ${operation} operation committed dataset ${osmId}, but synchronizing the result failed. Retry synchronization and refresh; do not apply the merge again.`,
      { cause },
    );
    this.name = "OsmixCommittedMutationError";
    this.operation = operation;
    this.osmId = osmId;
    this.cause = cause;
  }
}

/**
 * Create a new `OsmixRemote` instance and initialize its worker pool.
 * Each worker receives the same progress listener proxy if provided.
 *
 * Mode selection (see `getOsmixCapabilities()` and `remote.mode`):
 * - Cross-origin isolated browsers, Bun, and Node get shared multi-worker datasets
 *   via `SharedArrayBuffer`.
 * - Browsers without `SharedArrayBuffer` sharing get a single worker.
 * - Environments without a worker implementation throw; pass `inProcess: true` to run on
 *   the calling thread instead.
 *
 * @example
 * // Default usage
 * const remote = await createRemote()
 * console.log(remote.mode) // "multi-worker" | "single-worker"
 *
 * @example
 * // With custom worker for extended functionality
 * const remote = await createRemote({
 *   workerUrl: new URL("./shortbread.worker.ts", import.meta.url)
 * })
 */
export async function createRemote<T extends OsmixWorker = OsmixWorker>({
  workerCount,
  onProgress,
  workerUrl,
  workerRuntime = "auto",
  inProcess = false,
  restartAttempts = 1,
  restoreTimeoutMs,
}: OsmixRemoteOptions = {}): Promise<OsmixRemote<T>> {
  const remote = new OsmixRemote<T>();
  const count = workerCount ?? (inProcess ? 1 : getOsmixCapabilities().maxWorkers);
  await remote.initializeWorkerPool(
    count,
    workerUrl,
    onProgress,
    inProcess,
    restartAttempts,
    workerRuntime,
    restoreTimeoutMs,
  );
  return remote;
}

/**
 * Resolve the URL of the default worker entry relative to this module.
 * Matches the extension of the running module so it works both from
 * TypeScript source (monorepo dev) and from the built `dist` output
 * (published package in Node, CDNs, and unbundled ESM).
 */
function defaultWorkerUrl(): URL {
  return defaultOsmixWorkerUrl(import.meta.url);
}

type WorkerCleanup = () => void;

const workerCleanup = new WeakMap<object, WorkerCleanup>();

function hasOnlySharedBackingBuffers(value: unknown): boolean {
  const inspection = inspectBackingBuffers(value);
  return inspection.unique > 0 && inspection.arrayBuffers === 0;
}

/**
 * A merge plan could not be rebuilt after a worker restart because a restored input is not the
 * data the plan was made from. The plan and its decisions are gone; plan again.
 */
export class OsmixPlanRecoveryError extends Error {
  readonly baseOsmId: string;
  readonly patchOsmId: string;

  constructor(baseOsmId: string, patchOsmId: string, detail: string) {
    super(`The merge plan for ${baseOsmId} cannot be restored: ${detail}. Plan the merge again.`);
    this.name = "OsmixPlanRecoveryError";
    this.baseOsmId = baseOsmId;
    this.patchOsmId = patchOsmId;
  }
}

/**
 * Create a single `OsmixWorker` instance wrapped with Comlink.
 * Spawns a browser or Bun Worker or a Node worker thread and returns a proxy.
 *
 * @param workerUrl - Optional URL to a custom worker file. If not provided,
 *                    uses the default `OsmixWorker`.
 *
 * @example
 * // Default worker
 * const worker = await createOsmixWorker()
 *
 * @example
 * // Custom worker
 * const worker = await createOsmixWorker<MyCustomWorker>(
 *   new URL("./my-custom.worker.ts", import.meta.url)
 * )
 */
export async function createOsmixWorker<T extends OsmixWorker = OsmixWorker>(
  workerUrl?: URL,
): Promise<Comlink.Remote<T>> {
  const connection = await createOsmixWorkerConnection<T>({
    workerUrl: workerUrl ?? defaultWorkerUrl(),
  });
  workerCleanup.set(connection.remote, () => connection.terminate());
  return connection.remote;
}

/**
 * Manage Osm instances access across one or more workers. Coordinates work distribution and synchronizes
 * data across multiple workers using `SharedArrayBuffer`s.
 *
 * The generic type parameter T allows typing custom worker implementations:
 * @example
 * class MyWorker extends OsmixWorker {
 *   myMethod(id: string) { ... }
 * }
 * const remote = await createRemote<MyWorker>({
 *   workerUrl: new URL("./my.worker.ts", import.meta.url)
 * })
 * // remote.getWorker() returns Comlink.Remote<MyWorker>
 */
/** Duplicate fixes waiting for review: rebuilt after a restart from the same dataset. */
interface ActiveChangesetState {
  osmId: string;
}

/** What rebuilds a merge plan after a worker restart. */
interface ActivePlanState {
  baseOsmId: string;
  patchOsmId: string;
  /** Plan options without decisions. */
  options: MergePlanOptions;
  decisions: PlanDecision[];
  filter: MergePlanFilter;
  /** The inputs' content hashes when planned; a restored input must match. */
  inputs: { base: string; patch: string };
}

/** The options a routing graph was built with, to build it again for a replaced dataset. */
interface RoutingGraphOptions {
  filter?: HighwayFilter;
  defaultSpeeds?: DefaultSpeeds;
}

type DatasetRestorer<T extends OsmixWorker> = (
  worker: Comlink.Remote<T>,
  datasetId: string,
) => Promise<unknown>;

export class OsmixRemote<T extends OsmixWorker = OsmixWorker> {
  private readonly activeChangesets = new Map<string, ActiveChangesetState>();
  private changesetChangeTypes: OsmChangeTypes[] = ["create", "modify", "delete"];
  private changesetEntityTypes: OsmEntityType[] = ["node", "way", "relation"];
  private readonly activePlans = new Map<string, ActivePlanState>();
  private readonly datasetRestorers = new Map<string, DatasetRestorer<T> | null>();
  private readonly retainedDatasets = new Map<string, OsmTransferables>();
  private readonly retainedLoadDecisions = new Map<string, OsmLoadDecision | null>();
  private readonly retainedRoutingGraphs = new Map<string, RoutingGraphTransferables>();
  private readonly routingGraphOptions = new Map<string, RoutingGraphOptions>();
  /** Increases with every delete or rename; `removedAt` holds each ID's latest value. */
  private removalSequence = 0;
  private readonly removedAt = new Map<string, number>();
  private onProgress: ((progress: Progress) => void) | undefined;
  private disposal: Promise<void> | null = null;
  private poolMode: OsmixMode | null = null;
  private terminalError: OsmixRemoteStateError | null = null;
  private workerPool: OsmixWorkerPool<T> | null = null;

  /**
   * How this remote runs its workload: `multi-worker`, `single-worker`, or
   * `in-process`. Set by `initializeWorkerPool`.
   */
  get mode(): OsmixMode {
    if (!this.poolMode) throw Error("Worker pool not initialized");
    return this.poolMode;
  }

  /** Number of workers in the pool. */
  get workerCount(): number {
    return this.workerPool?.workerCount ?? 0;
  }

  /**
   * Initialize workers.
   * - Use a custom worker by passing a worker URL.
   * - Pass a progress listener to receive updates during long-running operations.
   * - Multiple workers require `SharedArrayBuffer` sharing (see `getOsmixCapabilities()`).
   * - Pass `inProcess: true` to run a single `OsmixWorker` on the calling thread.
   */
  async initializeWorkerPool(
    workerCount: number,
    workerUrl?: URL,
    onProgress?: (progress: Progress) => void,
    inProcess = false,
    restartAttempts = 1,
    workerRuntime: WorkerRuntime | "auto" = "auto",
    restoreTimeoutMs?: number,
  ) {
    if (this.disposal) await this.disposal;
    if (workerCount < 1) throw Error("Worker count must be at least 1");
    if (workerCount > 1 && inProcess)
      throw Error("In-process mode runs on the calling thread and supports only one worker.");
    if (workerUrl && inProcess)
      throw Error("Custom worker URLs cannot be used in in-process mode.");
    if (workerCount > 1 && !canShareArrayBuffers())
      throw Error(
        "Multiple workers require SharedArrayBuffer sharing, which needs a cross-origin " +
          "isolated context. Serve your app with COOP/COEP headers " +
          "(Cross-Origin-Opener-Policy: same-origin, Cross-Origin-Embedder-Policy: require-corp) " +
          "or omit workerCount. See https://github.com/conveyal/osmix/tree/main/packages/osmix#enabling-multi-worker-mode",
      );
    this.onProgress = onProgress;
    this.terminalError = null;
    try {
      this.workerPool = await createOsmixWorkerPool<T>({
        createInProcessWorker: () => new OsmixWorker() as T,
        inProcess,
        restartAttempts,
        restoreTimeoutMs,
        runtime: workerRuntime,
        restoreWorker: (worker, index, attempt) => this.restorePoolWorker(worker, index, attempt),
        workerCount,
        workerUrl: inProcess ? undefined : (workerUrl ?? defaultWorkerUrl()),
      });
      if (onProgress) {
        await this.workerPool.broadcast((worker) =>
          worker.addProgressListener(Comlink.proxy(onProgress)),
        );
      }
    } catch (error) {
      this.terminate();
      throw error;
    }
    this.poolMode = inProcess ? "in-process" : workerCount > 1 ? "multi-worker" : "single-worker";
  }

  /**
   * Run a custom operation on a managed worker. The worker remains leased until
   * the returned promise settles, allowing the pool to dispatch by availability.
   */
  runWithWorker<R>(
    task: (worker: Comlink.Remote<T>, index: number) => R | Promise<R>,
    options: OsmixRunWithWorkerOptions = {},
  ): Promise<R> {
    if (this.terminalError) return Promise.reject(this.terminalError);
    const pool = this.getPool();
    const { lane = "any", ...runOptions } = options;
    const allIndexes = pool.workerIndexes;
    const eligibleWorkerIndexes =
      lane === "control"
        ? [allIndexes[0]!]
        : lane === "compute" && allIndexes.length > 1
          ? allIndexes.slice(1)
          : allIndexes;
    return pool.run(task, { ...runOptions, eligibleWorkerIndexes });
  }

  /** Run an operation on every worker while respecting existing leases. */
  protected broadcastToWorkers<R>(
    task: (worker: Comlink.Remote<T>, index: number) => R | Promise<R>,
    options: Omit<OsmixRunWithWorkerOptions, "lane"> = {},
  ): Promise<R[]> {
    return this.getPool().broadcast(task, options);
  }

  /**
   * Broadcast state that must agree across every selected worker. A final
   * failure is terminal because the caller cannot know which slots committed.
   */
  protected async broadcastStateChange<R>(
    operation: string,
    task: (worker: Comlink.Remote<T>, index: number) => R | Promise<R>,
    options: {
      eligibleWorkerIndexes?: readonly number[];
      retry?: "never" | "once";
    } = {},
  ): Promise<R[]> {
    const pool = this.getPool();
    try {
      return await pool.broadcast(task, options);
    } catch (cause) {
      const error = new OsmixRemoteStateError(operation, cause);
      this.terminalError = error;
      void pool.dispose();
      throw error;
    }
  }

  /** Run an operation on one stable worker index while respecting its lease. */
  protected runOnWorker<R>(
    index: number,
    task: (worker: Comlink.Remote<T>, index: number) => R | Promise<R>,
    options: Omit<OsmixRunWithWorkerOptions, "lane"> = {},
  ): Promise<R> {
    return this.getPool().runOn(index, task, options);
  }

  /** Inspect the managed pool without exposing raw worker proxies. */
  protected workerPoolDiagnostics(): OsmixWorkerPoolDiagnostics {
    return this.getPool().diagnostics();
  }

  /** Stable worker indexes for subclass lane and broadcast policies. */
  protected workerIndexes(): readonly number[] {
    return this.getPool().workerIndexes;
  }

  /**
   * Send an out-of-band cooperative signal without acquiring worker leases.
   * This is intentionally limited to idempotent notifications such as generation
   * cancellation that must be observed by an async RPC already running in a slot.
   */
  protected notifyWorkers(
    task: (worker: Comlink.Remote<T>, index: number) => void | Promise<void>,
    workerIndexes: readonly number[] = this.workerIndexes(),
  ): void {
    const pool = this.getPool();
    for (const index of workerIndexes) {
      try {
        void Promise.resolve(task(pool.getUnmanagedWorker(index), index)).catch(() => undefined);
      } catch {
        // Notifications are best-effort; managed work surfaces slot failures.
      }
    }
  }

  /**
   * Get an unmanaged worker proxy for backwards compatibility.
   * @deprecated Use {@link runWithWorker} so busy workers, cancellation, and
   * recovery are tracked by the pool.
   *
   * @example
   * class ShortbreadWorker extends OsmixWorker {
   *   getShortbreadVectorTile(id: string, tile: Tile) { ... }
   * }
   * const remote = await createRemote<ShortbreadWorker>({
   *   workerUrl: new URL("./shortbread.worker.ts", import.meta.url)
   * })
   * const tile = await remote.getWorker().getShortbreadVectorTile(osmId, tile)
   */
  getWorker(): Comlink.Remote<T> {
    return this.getPool().getUnmanagedWorker();
  }

  /** Restore application-specific state after base datasets and graphs are present. */
  protected async rehydrateWorker(
    _worker: Comlink.Remote<T>,
    _index: number,
    _restartAttempt: number,
  ): Promise<void> {}

  /**
   * Restore a known dataset from an application-owned replayable source.
   *
   * Subclasses can use this for sources such as IndexedDB or a filesystem path
   * without retaining a second copy of the dataset bytes in `OsmixRemote`.
   * Return `true` after installing `datasetId` in `worker`; the base class still
   * verifies that the dataset exists before making the slot available.
   */
  protected async recoverDataset(
    _worker: Comlink.Remote<T>,
    _datasetId: string,
    _workerIndex: number,
    _restartAttempt: number,
  ): Promise<boolean> {
    return false;
  }

  /** Mark an application-loaded dataset as known so restart recovery is verified. */
  protected registerDatasetForRecovery(osmId: OsmId): void {
    const id = this.getId(osmId);
    if (!this.datasetRestorers.has(id)) this.datasetRestorers.set(id, null);
  }

  /** Forget application-owned recovery metadata when a dataset is intentionally removed. */
  protected unregisterDatasetForRecovery(osmId: OsmId): void {
    const id = this.getId(osmId);
    this.datasetRestorers.delete(id);
    this.retainedDatasets.delete(id);
    this.retainedLoadDecisions.delete(id);
    this.retainedRoutingGraphs.delete(id);
    this.routingGraphOptions.delete(id);
  }

  /**
   * A mark to pass to {@link assertNotRemovedSince}. Take it before an operation that loads or
   * replaces a dataset, then check it before registering the dataset after any `await`.
   */
  protected removalMark(): number {
    return this.removalSequence;
  }

  /** Throw {@link OsmixDatasetRemovedError} if `osmId` was deleted or renamed after `mark`. */
  protected assertNotRemovedSince(osmId: OsmId, mark: number): void {
    if (this.isRemovedSince(osmId, mark)) throw new OsmixDatasetRemovedError(this.getId(osmId));
  }

  private isRemovedSince(osmId: OsmId, mark: number): boolean {
    return (this.removedAt.get(this.getId(osmId)) ?? 0) > mark;
  }

  /**
   * Run a load on the control worker. If the loaded ID was deleted or renamed after the load was
   * queued,
   * remove what the load created while it still holds the control worker, so the removal wins
   * without touching a later load of the same ID, then throw {@link OsmixDatasetRemovedError}.
   */
  private async loadOnControl<R extends { id: string }>(
    entryMark: number,
    requestedId: string | undefined,
    load: (worker: Comlink.Remote<T>) => R | Promise<R>,
    options: OsmixRunWithWorkerOptions,
  ): Promise<{ info: R; mark: number }> {
    // A removal of the requested ID while the input was being prepared wins before any work.
    if (requestedId !== undefined) this.assertNotRemovedSince(requestedId, entryMark);
    // Take the mark in the same tick the load is queued: a removal before this point ran its
    // worker jobs ahead of the load, and must not make the load discard a later load's data.
    const mark = this.removalMark();
    const info = await this.runWithWorker(async (worker) => {
      const info = await load(worker);
      await this.discardIfRemoved(worker, info.id, mark);
      return info;
    }, options);
    return { info, mark };
  }

  /**
   * Call from inside the control-worker task that loaded `osmId`: if it was deleted or renamed
   * since `mark`, delete it from that worker and throw {@link OsmixDatasetRemovedError}.
   */
  protected async discardIfRemoved(
    control: Comlink.Remote<OsmixWorker>,
    osmId: OsmId,
    mark: number,
  ): Promise<void> {
    const id = this.getId(osmId);
    if (!this.isRemovedSince(id, mark)) return;
    await control.delete(id);
    throw new OsmixDatasetRemovedError(id);
  }

  private recordRemoval(id: string): void {
    this.removedAt.set(id, ++this.removalSequence);
  }

  private invalidateMergeStateForDataset(osmId: OsmId): void {
    const id = this.getId(osmId);
    // Dataset IDs are logical keys and loaders may replace the contents under one.
    // Candidate evidence and decisions are invalid as soon as either input changes.
    this.activeChangesets.delete(id);
    for (const [baseOsmId, state] of this.activePlans) {
      if (baseOsmId === id || state.patchOsmId === id) this.activePlans.delete(baseOsmId);
    }
  }

  /** Mark changed data as known but not reproducible from its original source. */
  private markDatasetUnrecoverable(osmId: OsmId): void {
    const id = this.getId(osmId);
    this.datasetRestorers.set(id, null);
    this.retainedDatasets.delete(id);
    this.retainedLoadDecisions.delete(id);
    this.retainedRoutingGraphs.delete(id);
  }

  private getPool(): OsmixWorkerPool<T> {
    if (this.terminalError) throw this.terminalError;
    if (!this.workerPool) throw Error("No worker available");
    return this.workerPool;
  }

  protected async restorePoolWorker(
    worker: Comlink.Remote<T>,
    index: number,
    restartAttempt: number,
  ): Promise<void> {
    if (this.onProgress) {
      await worker.addProgressListener(Comlink.proxy(this.onProgress));
    }
    for (const [id, transferables] of this.retainedDatasets) {
      await worker.transferIn(transferables, this.retainedLoadDecisions.get(id) ?? null);
    }

    const recoveryFailures = new Map<string, unknown>();
    for (const [datasetId, restorer] of this.datasetRestorers) {
      if (await worker.has(datasetId)) continue;
      if (restorer) {
        try {
          await restorer(worker, datasetId);
        } catch (error) {
          recoveryFailures.set(datasetId, error);
        }
      }
      if (await worker.has(datasetId)) continue;
      try {
        await this.recoverDataset(worker, datasetId, index, restartAttempt);
      } catch (error) {
        recoveryFailures.set(datasetId, error);
      }
    }

    try {
      await this.rehydrateWorker(worker, index, restartAttempt);
    } catch (error) {
      const missing = await this.findMissingDatasets(worker);
      if (missing.length > 0) {
        throw new OsmixDatasetLossError(missing, index, error);
      }
      throw error;
    }

    const missing = await this.findMissingDatasets(worker);
    if (missing.length > 0) {
      const cause = missing.map((id) => recoveryFailures.get(id)).find(Boolean);
      throw new OsmixDatasetLossError(missing, index, cause);
    }

    for (const [osmId, transferables] of this.retainedRoutingGraphs) {
      const options = this.routingGraphOptions.get(osmId);
      await worker.transferRoutingGraphIn(
        osmId,
        transferables,
        options?.filter,
        options?.defaultSpeeds,
      );
    }
    // Without shared buffers there is no retained graph: build it again with the same options.
    for (const [osmId, options] of this.routingGraphOptions) {
      if (this.retainedRoutingGraphs.has(osmId) || !(await worker.has(osmId))) continue;
      await worker.buildRoutingGraph(osmId, options.filter, options.defaultSpeeds);
    }
    if (index === 0) {
      for (const state of this.activeChangesets.values()) {
        await worker.planDeduplication(state.osmId);
      }
      // A plan is rebuilt from its inputs, options and decisions, never deserialized, and
      // only when the restored inputs are the data it was made from.
      let planFailure: OsmixPlanRecoveryError | undefined;
      for (const [baseOsmId, state] of this.activePlans) {
        const [base, patch] = await Promise.all([
          worker.contentHash(state.baseOsmId),
          worker.contentHash(state.patchOsmId),
        ]);
        if (base !== state.inputs.base || patch !== state.inputs.patch) {
          this.activePlans.delete(baseOsmId);
          planFailure ??= new OsmixPlanRecoveryError(
            state.baseOsmId,
            state.patchOsmId,
            `restored ${base !== state.inputs.base ? "base" : "patch"} content differs`,
          );
          continue;
        }
        await worker.planMerge(state.baseOsmId, state.patchOsmId, {
          ...state.options,
          decisions: state.decisions,
        });
        await worker.setMergePlanFilter(state.baseOsmId, state.filter);
      }
      // Other state is restored first, so only the stale plan is lost.
      if (planFailure) throw planFailure;
      await worker.setChangesetFilters(this.changesetChangeTypes, this.changesetEntityTypes);
    }
  }

  private async findMissingDatasets(worker: Comlink.Remote<T>): Promise<string[]> {
    const missing: string[] = [];
    for (const datasetId of this.datasetRestorers.keys()) {
      if (!(await worker.has(datasetId))) missing.push(datasetId);
    }
    return missing;
  }

  /**
   * Convert various input types into a transferable format suitable for posting to workers.
   * Falls back to converting streams to buffers if stream transfer is unsupported.
   */
  private isReplayableFile(value: unknown): value is File {
    return typeof File !== "undefined" && value instanceof File;
  }

  private async getTransferableData(data: ArrayBufferLike | ReadableStream | Uint8Array | File) {
    if (data instanceof ArrayBuffer) return data;
    if (isSharedArrayBuffer(data)) return data;
    if (data instanceof Uint8Array) {
      if (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
        return data.buffer;
      }
      return new Uint8Array(data).buffer;
    }
    if (data instanceof ReadableStream) {
      if (supportsReadableStreamTransfer()) return data;
      return (await streamToBytes(data)).buffer;
    }
    if (this.isReplayableFile(data)) {
      if (supportsReadableStreamTransfer()) return data.stream();
      return data.arrayBuffer();
    }
    throw Error("Invalid data");
  }

  /**
   * Synchronize an `Osm` instance from one worker to all others using SharedArrayBuffer.
   * No-op if SharedArrayBuffer is unsupported (single-worker mode).
   */
  protected async populateOtherWorkers(
    worker: Comlink.Remote<OsmixWorker>,
    osmId: OsmId,
    mark = this.removalMark(),
  ) {
    await this.replicateDataset(worker, osmId, mark);
    await this.synchronizeRoutingGraph(worker, osmId);
  }

  private async replicateDataset(worker: Comlink.Remote<OsmixWorker>, osmId: OsmId, mark: number) {
    const pool = this.getPool();
    // A delete or rename that overlapped the load wins: never register the removed ID again.
    this.assertNotRemovedSince(osmId, mark);
    this.registerDatasetForRecovery(osmId);
    if (pool.workerCount <= 1 && !canShareArrayBuffers()) return;
    const transferables = await worker.getOsmBuffers(this.getId(osmId));
    const loadDecision = await worker.getLoadDecision(this.getId(osmId));
    this.assertNotRemovedSince(osmId, mark);
    const isShared = hasOnlySharedBackingBuffers(transferables);
    if (pool.workerCount > 1 && !isShared) {
      throw Error("Multiple workers require a SharedArrayBuffer-backed OSM dataset");
    }
    if (isShared) {
      this.retainedDatasets.set(transferables.id, transferables);
      this.retainedLoadDecisions.set(transferables.id, loadDecision);
      // Shared descriptors are the recovery source. Do not also retain a File
      // or URL that may reference the complete regional input.
      this.datasetRestorers.set(transferables.id, null);
    }
    if (pool.workerCount <= 1) return;
    await this.broadcastStateChange(
      "dataset replication",
      (target) => target.transferIn(transferables, loadDecision),
      {
        eligibleWorkerIndexes: pool.workerIndexes.slice(1),
        retry: "once",
      },
    );
  }

  /** Replicate a control-worker dataset and retain its shared descriptors for recovery. */
  protected async populateDatasetFromControl(
    osmId: OsmId,
    mark = this.removalMark(),
  ): Promise<void> {
    await this.runWithWorker((worker) => this.populateOtherWorkers(worker, osmId, mark), {
      lane: "control",
      retry: "once",
    });
  }

  /**
   * Synchronize an already committed control-worker dataset without generating
   * or applying changes. Await this before refreshing after a committed mutation
   * error; terminal pool failures still require loading the original inputs again.
   */
  async synchronizeDataset(osmId: OsmId): Promise<void> {
    await this.populateDatasetFromControl(this.getId(osmId));
  }

  private wrap(info: OsmInfo): OsmRemoteDataset<T> {
    const { id, ...rest } = info;
    return createOsmRemoteDataset(this, id, rest);
  }

  /**
   * Load an `Osm` instance from PBF data in a worker.
   * Data is sent to the first available worker, then synchronized across all workers.
   */
  async fromPbf(
    data: ArrayBufferLike | ReadableStream | Uint8Array | File,
    options: Partial<OsmFromPbfOptions> = {},
  ) {
    const entryMark = this.removalMark();
    const transferableData = await this.getTransferableData(data);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) => worker.fromPbf(transfer({ data: transferableData, options })),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    const replayOptions = { ...options };
    this.datasetRestorers.set(
      osmInfo.id,
      this.isReplayableFile(data)
        ? async (worker, datasetId) => {
            const replayData = await this.getTransferableData(data);
            return worker.fromPbf(
              transfer({ data: replayData, options: { ...replayOptions, id: datasetId } }),
            );
          }
        : null,
    );
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Create an extract of a loaded dataset under `options.id`, leaving the source untouched. The
   * bbox, strategy and tag filters behave exactly as with `fromPbf` extract options. The result
   * is recovered after a worker restart from its shared buffers, not by extracting again.
   */
  async extract(
    sourceOsmId: OsmId,
    options: Partial<OsmFromPbfOptions> & { id: string; extractBbox: GeoBbox2D },
  ) {
    const entryMark = this.removalMark();
    const sourceId = this.getId(sourceOsmId);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) => worker.extract({ sourceId, options: structuredClone(options) }),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    this.datasetRestorers.set(osmInfo.id, null);
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Serialize an `Osm` instance to PBF and pipe into the provided writable stream.
   * Requires browser support for transferable streams.
   */
  toPbfStream(osmId: OsmId, writeableStream: WritableStream<Uint8Array>) {
    if (!supportsReadableStreamTransfer()) throw Error("Stream transfer not supported");
    return this.runWithWorker(
      (worker) =>
        worker.toPbfStream(
          Comlink.transfer({ osmId: this.getId(osmId), writeableStream }, [writeableStream]),
        ),
      { lane: "any", retry: "never" },
    );
  }

  /**
   * Serialize an `Osm` instance to a single PBF buffer.
   * Returns the buffer transferred from the worker.
   */
  toPbfData(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.toPbf(this.getId(osmId)), {
      retry: "once",
    });
  }

  /**
   * Serialize an `Osm` instance to PBF and write it through a `FileSystemFileHandle`, such as one
   * from `showSaveFilePicker()`. The handle is cloned to a worker, which writes to disk directly,
   * so this does not need transferable streams.
   */
  toPbfFile(
    osmId: OsmId,
    fileHandle: FileSystemFileHandle,
    options: { renumberNegativeIds?: boolean } = {},
  ) {
    return this.runWithWorker(
      (worker) => worker.toPbfFile({ osmId: this.getId(osmId), fileHandle, ...options }),
      { lane: "any", retry: "never" },
    );
  }

  /** The old → new IDs a `renumberNegativeIds` export of this dataset uses. */
  negativeIdMap(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.negativeIdMap(this.getId(osmId)), {
      retry: "once",
    });
  }

  /**
   * Serialize an `Osm` instance to a PBF `Blob` in a worker.
   * Avoids the contiguous copy that `toPbfData` makes; browsers can page large blobs to disk.
   */
  toPbfBlob(osmId: OsmId, options: { renumberNegativeIds?: boolean } = {}) {
    return this.runWithWorker((worker) => worker.toPbfBlob(this.getId(osmId), options), {
      retry: "once",
    });
  }

  /**
   * Serialize an `Osm` instance to PBF and write to the provided stream.
   * Transfers the stream to a worker when supported; otherwise pipes a worker-built `Blob`.
   */
  async toPbf(osmId: OsmId, stream: WritableStream<Uint8Array>) {
    if (supportsReadableStreamTransfer()) return this.toPbfStream(osmId, stream);
    const blob = await this.toPbfBlob(osmId);
    return blob.stream().pipeTo(stream);
  }

  /**
   * Load an `Osm` instance from GeoJSON data in a worker.
   * Data is sent to the first available worker, then synchronized across all workers.
   */
  async fromGeoJSON(
    data: ArrayBufferLike | ReadableStream | Uint8Array | File,
    options: Partial<OsmOptions> = {},
  ) {
    const entryMark = this.removalMark();
    const transferableData = await this.getTransferableData(data);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) =>
        worker.fromGeoJSON(
          transfer({
            data: transferableData,
            options,
          }),
        ),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    const replayOptions = { ...options };
    this.datasetRestorers.set(
      osmInfo.id,
      this.isReplayableFile(data)
        ? async (worker, datasetId) => {
            const replayData = await this.getTransferableData(data);
            return worker.fromGeoJSON(
              transfer({ data: replayData, options: { ...replayOptions, id: datasetId } }),
            );
          }
        : null,
    );
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Load an `Osm` instance from Shapefile (ZIP) data in a worker.
   * Data is sent to the first available worker, then synchronized across all workers.
   */
  async fromShapefile(
    data: ArrayBufferLike | ReadableStream | Uint8Array | File,
    options: Partial<OsmOptions> = {},
  ) {
    const entryMark = this.removalMark();
    const transferableData = await this.getTransferableData(data);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) =>
        worker.fromShapefile(
          transfer({
            data: transferableData,
            options,
          }),
        ),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    const replayOptions = { ...options };
    this.datasetRestorers.set(
      osmInfo.id,
      this.isReplayableFile(data)
        ? async (worker, datasetId) => {
            const replayData = await this.getTransferableData(data);
            return worker.fromShapefile(
              transfer({ data: replayData, options: { ...replayOptions, id: datasetId } }),
            );
          }
        : null,
    );
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Load an `Osm` instance from GTFS (ZIP) data in a worker.
   * Data is sent to the first available worker, then synchronized across all workers.
   * A `Blob` or `File` is passed to the worker as is, and read there in slices as needed.
   */
  async fromGtfs(
    data: ArrayBufferLike | ReadableStream | Uint8Array | Blob,
    options: Partial<OsmOptions> = {},
    gtfsOptions: GtfsConversionOptions = {},
  ) {
    const entryMark = this.removalMark();
    const gtfsData = (value: typeof data) =>
      value instanceof Blob ? Promise.resolve(value) : this.getTransferableData(value);
    const transferableData = await gtfsData(data);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) =>
        worker.fromGtfs(
          transfer({
            data: transferableData,
            options,
            gtfsOptions,
          }),
        ),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    const replayOptions = { ...options };
    const replayGtfsOptions = { ...gtfsOptions };
    this.datasetRestorers.set(
      osmInfo.id,
      this.isReplayableFile(data)
        ? async (worker, datasetId) => {
            const replayData = await gtfsData(data);
            return worker.fromGtfs(
              transfer({
                data: replayData,
                options: { ...replayOptions, id: datasetId },
                gtfsOptions: replayGtfsOptions,
              }),
            );
          }
        : null,
    );
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Load an `Osm` instance from a File.
   * If fileType is provided, uses that format directly.
   * Otherwise auto-detects format by extension:
   * - .geojson and .json files are loaded as GeoJSON
   * - .zip files are inspected to determine if they are GTFS or Shapefile
   * - .parquet files are loaded as GeoParquet
   * - All others are loaded as PBF
   */
  async fromFile(file: File, options: Partial<OsmFromPbfOptions> = {}, fileType?: OsmFileType) {
    if (fileType) {
      // Use provided file type directly
      switch (fileType) {
        case "geojson":
          return this.fromGeoJSON(file, {
            ...options,
            id: options.id ?? file.name,
          });
        case "shapefile":
          return this.fromShapefile(file, {
            ...options,
            id: options.id ?? file.name,
          });
        case "geoparquet":
          return this.fromGeoParquet(file, {
            ...options,
            id: options.id ?? file.name,
          });
        case "gtfs":
          return this.fromGtfs(file, {
            ...options,
            id: options.id ?? file.name,
          });
        default:
          return this.fromPbf(file, {
            ...options,
            id: options.id ?? file.name,
          });
      }
    }

    // Auto-detect file type
    const fileName = file.name.toLowerCase();
    const isGeoJSON = fileName.endsWith(".geojson") || fileName.endsWith(".json");
    const isZip = fileName.endsWith(".zip");
    const isParquet = fileName.endsWith(".parquet");

    if (isGeoJSON) {
      return this.fromGeoJSON(file, { ...options, id: options.id ?? file.name });
    }
    if (isZip) {
      // Peek into the zip to determine if it's GTFS or Shapefile
      const isGtfs = await this.isGtfsZip(file);
      if (isGtfs) {
        return this.fromGtfs(file, { ...options, id: options.id ?? file.name });
      }
      return this.fromShapefile(file, {
        ...options,
        id: options.id ?? file.name,
      });
    }
    if (isParquet) {
      return this.fromGeoParquet(file, {
        ...options,
        id: options.id ?? file.name,
      });
    }
    return this.fromPbf(file, { ...options, id: options.id ?? file.name });
  }

  /**
   * Check if a ZIP file is a GTFS archive by looking for characteristic GTFS files.
   * GTFS archives must contain at least agency.txt, stops.txt, routes.txt, trips.txt,
   * and stop_times.txt according to the GTFS specification.
   */
  private async isGtfsZip(file: File): Promise<boolean> {
    try {
      // Reads only the zip's central directory, not the whole file.
      return (await GtfsArchive.open(file)).hasRequiredFiles();
    } catch {
      return false;
    }
  }

  /**
   * Load an `Osm` instance from GeoParquet data in a worker.
   * Data is sent to the first available worker, then synchronized across all workers.
   */
  async fromGeoParquet(
    data: ArrayBuffer | File | string | URL,
    options: Partial<OsmOptions> = {},
    readOptions: GeoParquetReadOptions = {},
  ) {
    const entryMark = this.removalMark();
    const transferableData = await this.getGeoParquetTransferableData(data);
    const { info: osmInfo, mark } = await this.loadOnControl(
      entryMark,
      options.id,
      (worker) =>
        worker.fromGeoParquet(
          transfer({
            data: transferableData,
            options,
            readOptions,
          }),
        ),
      { lane: "control", retry: "never" },
    );
    this.assertNotRemovedSince(osmInfo.id, mark);
    this.invalidateMergeStateForDataset(osmInfo.id);
    const replayOptions = { ...options };
    const replayReadOptions = { ...readOptions };
    const replayableSource =
      typeof data === "string"
        ? data
        : data instanceof URL
          ? new URL(data.href)
          : this.isReplayableFile(data)
            ? data
            : null;
    this.datasetRestorers.set(
      osmInfo.id,
      replayableSource
        ? async (worker, datasetId) => {
            const replayData = await this.getGeoParquetTransferableData(replayableSource);
            return worker.fromGeoParquet(
              transfer({
                data: replayData,
                options: { ...replayOptions, id: datasetId },
                readOptions: replayReadOptions,
              }),
            );
          }
        : null,
    );
    await this.populateDatasetFromControl(osmInfo.id, mark);
    return this.wrap(osmInfo);
  }

  /**
   * Convert GeoParquet input data to a transferable format.
   * Strings and URLs are passed through; Files are converted to ArrayBuffer.
   */
  private async getGeoParquetTransferableData(
    data: ArrayBuffer | File | string | URL,
  ): Promise<ArrayBuffer | string | URL> {
    if (typeof data === "string") return data;
    if (data instanceof URL) return data;
    if (data instanceof ArrayBuffer) return data;
    if (this.isReplayableFile(data)) return data.arrayBuffer();
    throw Error("Invalid GeoParquet data source");
  }

  /**
   * Read only the header from PBF data without loading entities.
   * Useful for previewing metadata before committing to a full load.
   */
  async readHeader(data: ArrayBuffer | ReadableStream | Uint8Array | File) {
    const transferableData = await this.getTransferableData(data);
    // Streams (a File is sent as its stream) can only cross to the worker when transferred.
    return this.runWithWorker((worker) => worker.readHeader(transfer(transferableData)), {
      retry: "never",
    });
  }

  /**
   * Extract the string ID from an OsmId union type.
   * Accepts a string ID, an `Osm` instance, or an `OsmInfo` object.
   */
  getId(osmId: OsmId) {
    if (typeof osmId === "string") {
      return osmId;
    }
    return osmId.id;
  }

  /**
   * Check if an Osm instance has completed index building and is ready for queries.
   */
  async isReady(osmId: OsmId) {
    if (this.terminalError) throw this.terminalError;
    try {
      await this.getPool().broadcast(
        async (worker) => {
          const isReady = await worker.isReady(this.getId(osmId));
          if (!isReady) throw Error("Osm instance is not ready");
        },
        { retry: "once" },
      );
    } catch (error) {
      if (error instanceof OsmixRemoteStateError) throw error;
      return false;
    }
    return true;
  }

  /**
   * Check if an `Osm` instance exists in any worker.
   */
  has(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.has(this.getId(osmId)), { retry: "once" });
  }

  /** Return the load-profile decision recorded for a PBF dataset. */
  getLoadDecision(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.getLoadDecision(this.getId(osmId)), {
      retry: "once",
    });
  }

  /**
   * Retrieve an `Osm` instance from a worker and reconstruct it on the main thread.
   * Useful for direct access when worker overhead is unnecessary.
   */
  async get(osmId: OsmId): Promise<Osm> {
    const transferables = await this.runWithWorker(
      (worker) => worker.getOsmBuffers(this.getId(osmId)),
      { retry: "once" },
    );
    return new Osm(transferables);
  }

  /**
   * Transfer an `Osm` instance from workers back to the main thread and remove it from workers.
   * Useful for final cleanup or moving data out of worker context.
   */
  async transferOut(osmId: OsmId): Promise<Osm> {
    const transferables = await this.runWithWorker(
      (worker) => worker.transferOut(this.getId(osmId)),
      { lane: "control", retry: "never" },
    );
    await this.delete(osmId);
    return new Osm(transferables);
  }

  /**
   * Transfer an `Osm` instance from the main thread into all workers.
   * Distributes data across the worker pool for parallel operations.
   */
  async transferIn(osm: Osm): Promise<void> {
    const transferables = osm.transferables();
    const isShared = hasOnlySharedBackingBuffers(transferables);
    if (this.workerCount > 1 && !isShared) {
      throw Error("Multiple workers require a SharedArrayBuffer-backed OSM dataset");
    }
    this.invalidateMergeStateForDataset(transferables.id);
    this.markDatasetUnrecoverable(transferables.id);
    if (isShared) {
      this.retainedDatasets.set(transferables.id, transferables);
      this.retainedLoadDecisions.set(transferables.id, null);
    }
    await this.broadcastStateChange("dataset transfer", (worker) =>
      worker.transferIn(transfer(transferables)),
    );
    await this.runWithWorker((worker) => this.synchronizeRoutingGraph(worker, transferables.id), {
      lane: "control",
      retry: "once",
    });
  }

  /**
   * Remove an `Osm` instance from all workers, freeing its memory.
   */
  async delete(osmId: OsmId): Promise<void> {
    const id = this.getId(osmId);
    this.recordRemoval(id);
    this.invalidateMergeStateForDataset(id);
    this.unregisterDatasetForRecovery(id);
    await this.broadcastStateChange("dataset deletion", (worker) => worker.delete(id));
  }

  /**
   * Rename an `Osm` instance from one ID to another in all workers.
   * Useful when the content hash changes and you need to update the worker key
   * to match a new storage key.
   */
  async rename(fromId: OsmId, toId: string): Promise<void> {
    const from = this.getId(fromId);
    if (from === toId) return;
    // Get the osm from one worker, then re-register under the new ID
    const { loadDecision, transferables } = await this.runWithWorker(
      async (worker) => ({
        loadDecision: await worker.getLoadDecision(from),
        transferables: await worker.getOsmBuffers(from),
      }),
      { lane: "control", retry: "once" },
    );
    // Invalidate sessions using either key: rename removes the source and may
    // overwrite a different dataset already registered at the destination.
    this.invalidateMergeStateForDataset(from);
    this.invalidateMergeStateForDataset(toId);
    // Update the id in the transferables
    const updatedTransferables = { ...transferables, id: toId };
    const restorer = this.datasetRestorers.get(from) ?? null;
    this.recordRemoval(from);
    this.unregisterDatasetForRecovery(from);
    this.unregisterDatasetForRecovery(toId);
    this.datasetRestorers.set(toId, restorer);
    if (hasOnlySharedBackingBuffers(updatedTransferables)) {
      this.retainedDatasets.set(toId, updatedTransferables);
      this.retainedLoadDecisions.set(toId, loadDecision);
    }
    // Delete old entries and transfer in with new ID
    await this.broadcastStateChange("dataset rename", async (worker) => {
      await worker.delete(from);
      await worker.transferIn(updatedTransferables, loadDecision);
    });
  }

  /**
   * Register an `Osm` instance under a second ID in all workers, keeping the original. With
   * SharedArrayBuffer-backed data both IDs share the same buffers, so the copy costs no memory
   * for entities. Mutations that replace one ID (merges, applied changes) leave the other alone.
   */
  async copy(fromId: OsmId, toId: string): Promise<void> {
    const from = this.getId(fromId);
    if (from === toId) throw Error(`Cannot copy dataset ${from} onto itself.`);
    const { loadDecision, transferables } = await this.runWithWorker(
      async (worker) => ({
        loadDecision: await worker.getLoadDecision(from),
        transferables: await worker.getOsmBuffers(from),
      }),
      { lane: "control", retry: "once" },
    );
    this.invalidateMergeStateForDataset(toId);
    const copiedTransferables = { ...transferables, id: toId };
    this.unregisterDatasetForRecovery(toId);
    this.datasetRestorers.set(toId, this.datasetRestorers.get(from) ?? null);
    if (hasOnlySharedBackingBuffers(copiedTransferables)) {
      this.retainedDatasets.set(toId, copiedTransferables);
      this.retainedLoadDecisions.set(toId, loadDecision);
    }
    await this.broadcastStateChange("dataset copy", (worker) =>
      worker.transferIn(copiedTransferables, loadDecision),
    );
  }

  /**
   * Generate a Mapbox Vector Tile for the specified tile coordinates.
   * Delegates to an available worker for off-thread rendering.
   */
  getVectorTile(osmId: OsmId, tile: Tile) {
    return this.runWithWorker((worker) => worker.getVectorTile(this.getId(osmId), tile), {
      retry: "once",
    });
  }

  /**
   * Generate a raster tile as ImageData for the specified tile coordinates.
   * Delegates to an available worker for off-thread rendering.
   */
  getRasterTile(osmId: OsmId, tile: Tile, opts?: DrawToRasterTileOptions) {
    return this.runWithWorker((worker) => worker.getRasterTile(this.getId(osmId), tile, opts), {
      retry: "once",
    });
  }

  /**
   * Search for `Osm` entities by tag key and optional value.
   * Delegates to an available worker for off-thread search.
   */
  search(osmId: OsmId, key: string, val?: string) {
    return this.runWithWorker((worker) => worker.search(this.getId(osmId), key, val), {
      retry: "once",
    });
  }

  nodesSize(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.nodesSize(this.getId(osmId)), {
      retry: "once",
    });
  }

  nodesGetById(osmId: OsmId, nodeId: number) {
    return this.runWithWorker((worker) => worker.nodesGetById(this.getId(osmId), nodeId), {
      retry: "once",
    });
  }

  nodesSearch(osmId: OsmId, key: string, val?: string) {
    return this.runWithWorker((worker) => worker.nodesSearch(this.getId(osmId), key, val), {
      retry: "once",
    });
  }

  waysSize(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.waysSize(this.getId(osmId)), {
      retry: "once",
    });
  }

  waysGetById(osmId: OsmId, wayId: number) {
    return this.runWithWorker((worker) => worker.waysGetById(this.getId(osmId), wayId), {
      retry: "once",
    });
  }

  waysSearch(osmId: OsmId, key: string, val?: string) {
    return this.runWithWorker((worker) => worker.waysSearch(this.getId(osmId), key, val), {
      retry: "once",
    });
  }

  relationsSize(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.relationsSize(this.getId(osmId)), {
      retry: "once",
    });
  }

  relationsGetById(osmId: OsmId, relationId: number) {
    return this.runWithWorker((worker) => worker.relationsGetById(this.getId(osmId), relationId), {
      retry: "once",
    });
  }

  relationsSearch(osmId: OsmId, key: string, val?: string) {
    return this.runWithWorker((worker) => worker.relationsSearch(this.getId(osmId), key, val), {
      retry: "once",
    });
  }

  // ---------------------------------------------------------------------------
  // Routing
  // ---------------------------------------------------------------------------

  /**
   * Synchronize a routing graph from one worker to all others using SharedArrayBuffer.
   * No-op if SharedArrayBuffer is unsupported (single-worker mode).
   */
  private async populateRoutingGraphToOtherWorkers(
    worker: Comlink.Remote<OsmixWorker>,
    osmId: OsmId,
  ) {
    const pool = this.getPool();
    if (pool.workerCount <= 1 && !canShareArrayBuffers()) return;
    const transferables = await worker.getRoutingGraphTransferables(this.getId(osmId));
    const isShared = hasOnlySharedBackingBuffers(transferables);
    if (pool.workerCount > 1 && !isShared) {
      throw Error("Multiple workers require a SharedArrayBuffer-backed routing graph");
    }
    // Retain a graph only for a dataset that restart recovery still restores.
    if (isShared && this.datasetRestorers.has(this.getId(osmId))) {
      this.retainedRoutingGraphs.set(this.getId(osmId), transferables);
    }
    if (pool.workerCount <= 1) return;
    const options = this.routingGraphOptions.get(this.getId(osmId));
    await this.broadcastStateChange(
      "routing graph replication",
      (target) =>
        target.transferRoutingGraphIn(
          this.getId(osmId),
          transferables,
          options?.filter,
          options?.defaultSpeeds,
        ),
      { eligibleWorkerIndexes: pool.workerIndexes.slice(1), retry: "once" },
    );
  }

  /**
   * After a dataset is replaced or transferred in, give every worker the control worker's graph
   * for it, built with the options of the last `buildRoutingGraph`. Without this, each worker
   * would keep its own rebuild, and a restarted worker would get the graph of the old data.
   */
  private async synchronizeRoutingGraph(control: Comlink.Remote<OsmixWorker>, osmId: OsmId) {
    const id = this.getId(osmId);
    const options = this.routingGraphOptions.get(id);
    if (!options) {
      this.retainedRoutingGraphs.delete(id);
      return;
    }
    if (!(await control.hasRoutingGraph(id))) {
      await control.buildRoutingGraph(id, options.filter, options.defaultSpeeds);
    }
    await this.populateRoutingGraphToOtherWorkers(control, id);
  }

  /**
   * Build a routing graph for an Osm instance in a worker.
   * Graph is built in the control worker, then synchronized across all workers. When the
   * dataset is replaced under the same ID (a reload, merge, applied changes or `transferIn`),
   * the graph is rebuilt with the same options and synchronized again; a restarted worker gets
   * the current graph back. Renaming, copying or deleting the dataset drops its graph.
   *
   * @param osmId - ID of the Osm instance to build a graph for.
   * @param filter - Optional filter function to determine which ways are routable.
   * @param defaultSpeeds - Optional speed limits by highway type.
   * @returns Graph statistics (node and edge counts).
   */
  async buildRoutingGraph(osmId: OsmId, filter?: HighwayFilter, defaultSpeeds?: DefaultSpeeds) {
    const mark = this.removalMark();
    return this.runWithWorker(
      async (worker) => {
        const stats = await worker.buildRoutingGraph(this.getId(osmId), filter, defaultSpeeds);
        this.assertNotRemovedSince(osmId, mark);
        this.routingGraphOptions.set(this.getId(osmId), { filter, defaultSpeeds });
        await this.populateRoutingGraphToOtherWorkers(worker, osmId);
        return stats;
      },
      { lane: "control", retry: "once" },
    );
  }

  /**
   * Check if a routing graph exists for an Osm instance.
   */
  hasRoutingGraph(osmId: OsmId) {
    return this.runWithWorker((worker) => worker.hasRoutingGraph(this.getId(osmId)), {
      retry: "once",
    });
  }

  /**
   * Find the nearest routable node to a geographic point.
   * Delegates to an available worker for off-thread computation.
   *
   * @param osmId - ID of the Osm instance.
   * @param point - [lon, lat] coordinates to search from.
   * @param maxDistanceM - Maximum search radius in meters.
   * @returns Nearest routable node info, or null if none found.
   */
  findNearestRoutableNode(osmId: OsmId, point: LonLat, maxDistanceM: number) {
    return this.runWithWorker(
      (worker) => worker.findNearestRoutableNode(this.getId(osmId), point, maxDistanceM),
      { retry: "once" },
    );
  }

  /**
   * Calculate a route between two node indexes.
   * Delegates to an available worker for off-thread pathfinding.
   *
   * @param osmId - ID of the Osm instance.
   * @param fromIndex - Starting node index.
   * @param toIndex - Destination node index.
   * @param options - Optional routing options (algorithm, metric).
   * @returns Route result with coordinates and way info, or null if no route found.
   */
  route(
    osmId: OsmId,
    fromIndex: number,
    toIndex: number,
    options?: Partial<RouteOptions>,
  ): Promise<RouteResult | null> {
    return this.runWithWorker(
      (worker) => worker.route(this.getId(osmId), fromIndex, toIndex, options),
      { retry: "once" },
    );
  }

  // ---------------------------------------------------------------------------
  // Merge & Changesets
  // ---------------------------------------------------------------------------

  /**
   * Merge two `Osm` instances in a worker.
   * Replaces the base instance with the merge result and deletes the patch instance.
   * Synchronizes the merged result across all workers.
   */
  async merge(baseOsmId: OsmId, patchOsmId: OsmId, options: MergePlanOptions = {}) {
    const mark = this.removalMark();
    const osmId = await this.runWithWorker(
      (worker) => worker.merge(this.getId(baseOsmId), this.getId(patchOsmId), options),
      { lane: "control", retry: "never" },
    );
    this.invalidateMergeStateForDataset(baseOsmId);
    this.invalidateMergeStateForDataset(patchOsmId);
    // A base deleted during the merge stays unregistered; the patch is still removed below.
    if (!this.isRemovedSince(osmId, mark)) this.markDatasetUnrecoverable(osmId);
    try {
      // The control worker already removed the patch. Forget its recovery source
      // and remove replicas before any fallible result synchronization; otherwise
      // a refresh-only retry could resurrect the deleted input after restart.
      await this.delete(patchOsmId);
      await this.populateDatasetFromControl(osmId, mark);
      const merged = await this.get(osmId);
      return this.wrap(merged.info());
    } catch (cause) {
      throw new OsmixCommittedMutationError("merge", osmId, cause);
    }
  }

  /**
   * Plan merging `patch` into `base` for review. Neither dataset changes until
   * {@link applyMergePlan}. After a worker restart the plan is rebuilt from the same inputs,
   * options and decisions.
   */
  async planMerge(baseOsmId: OsmId, patchOsmId: OsmId, options: MergePlanOptions = {}) {
    const baseId = this.getId(baseOsmId);
    const patchId = this.getId(patchOsmId);
    const stored = structuredClone(options);
    const overview = await this.runWithWorker(
      (worker) => worker.planMerge(baseId, patchId, stored),
      { lane: "control", retry: "never" },
    );
    const { decisions: _decisions, ...withoutDecisions } = stored;
    this.activePlans.set(baseId, {
      baseOsmId: baseId,
      patchOsmId: patchId,
      options: withoutDecisions,
      decisions: overview.decisions,
      filter: {},
      inputs: { base: overview.inputs.base.contentHash, patch: overview.inputs.patch.contentHash },
    });
    return structuredClone(overview);
  }

  getMergePlanOverview(baseOsmId: OsmId) {
    return this.runWithWorker((worker) => worker.getMergePlanOverview(this.getId(baseOsmId)), {
      lane: "control",
      retry: "once",
    });
  }

  /** Set the filter used by subsequent feature page requests. */
  async setMergePlanFilter(baseOsmId: OsmId, filter: MergePlanFilter = {}) {
    const baseId = this.getId(baseOsmId);
    const state = this.getActivePlan(baseId);
    const stored = structuredClone(filter);
    await this.runWithWorker((worker) => worker.setMergePlanFilter(baseId, stored), {
      lane: "control",
      retry: "never",
    });
    state.filter = stored;
  }

  getMergePlanPage(baseOsmId: OsmId, page: number, pageSize: number) {
    return this.runWithWorker(
      (worker) => worker.getMergePlanPage(this.getId(baseOsmId), page, pageSize),
      { lane: "control", retry: "once" },
    );
  }

  /** The review page a feature is on under the current filter, or null when it is hidden. */
  getMergePlanFeaturePage(baseOsmId: OsmId, featureKey: string, pageSize: number) {
    return this.runWithWorker(
      (worker) => worker.getMergePlanFeaturePage(this.getId(baseOsmId), featureKey, pageSize),
      { lane: "control", retry: "once" },
    );
  }

  getMergePlanFeature(baseOsmId: OsmId, featureKey: string) {
    return this.runWithWorker(
      (worker) => worker.getMergePlanFeature(this.getId(baseOsmId), featureKey),
      { lane: "control", retry: "once" },
    );
  }

  /**
   * One vector tile of the plan's imported features with their current outcomes (see
   * `PLAN_TILE_LAYERS`). Plans live on the control worker, so tiles are drawn there. Empty when
   * no plan is open.
   */
  getMergePlanTile(baseOsmId: OsmId, tile: Tile, signal?: AbortSignal) {
    return this.runWithWorker((worker) => worker.getMergePlanTile(this.getId(baseOsmId), tile), {
      lane: "control",
      retry: "once",
      signal,
    });
  }

  /**
   * One page of the matching outcome's features, from the open plan or, once it is applied, the
   * applied plan until the next plan or clear for this base. Throws when neither remains, such
   * as after a worker restart.
   */
  getMergeMatchingPage(
    baseOsmId: OsmId,
    filter: MergeMatchingFilter,
    page: number,
    pageSize: number,
  ) {
    return this.runWithWorker(
      (worker) => worker.getMergeMatchingPage(this.getId(baseOsmId), filter, page, pageSize),
      { lane: "control", retry: "once" },
    );
  }

  /** One page of the features whose value for tag `key` was not copied; see above. */
  getMergeUncopiedTagPage(baseOsmId: OsmId, key: string, page: number, pageSize: number) {
    return this.runWithWorker(
      (worker) => worker.getMergeUncopiedTagPage(this.getId(baseOsmId), key, page, pageSize),
      { lane: "control", retry: "once" },
    );
  }

  getMergePlanOsc(baseOsmId: OsmId) {
    return this.runWithWorker((worker) => worker.getMergePlanOsc(this.getId(baseOsmId)), {
      lane: "control",
      retry: "once",
    });
  }

  /** Replace every decision and replan the phases they affect. */
  async setMergePlanDecisions(baseOsmId: OsmId, decisions: PlanDecision[]) {
    const baseId = this.getId(baseOsmId);
    const state = this.getActivePlan(baseId);
    const stored = structuredClone(decisions);
    const overview = await this.runWithWorker(
      (worker) => worker.setMergePlanDecisions(baseId, stored),
      { lane: "control", retry: "never" },
    );
    state.decisions = overview.decisions;
    return structuredClone(overview);
  }

  /** Accept, reject, or clear decisions for every proposal a filter matches. */
  async applyMergePlanBulk(baseOsmId: OsmId, request: MergePlanBulkRequest) {
    const baseId = this.getId(baseOsmId);
    const state = this.getActivePlan(baseId);
    const stored = structuredClone(request);
    const result = await this.runWithWorker((worker) => worker.applyMergePlanBulk(baseId, stored), {
      lane: "control",
      retry: "never",
    });
    state.decisions = result.overview.decisions;
    return structuredClone(result);
  }

  /**
   * What accepting, rejecting, and clearing would do to the features `filter` shows (by default
   * the filter set with {@link setMergePlanFilter}), counted in features, without deciding.
   */
  previewMergePlanBulk(baseOsmId: OsmId, filter?: MergePlanFilter) {
    return this.runWithWorker(
      (worker) => worker.previewMergePlanBulk(this.getId(baseOsmId), filter),
      { lane: "control", retry: "once" },
    );
  }

  /**
   * Apply the plan: replace the base with the merged result, delete the patch, and
   * synchronize every worker. A failure after the worker applied throws
   * {@link OsmixCommittedMutationError}; do not apply again.
   */
  async applyMergePlan(baseOsmId: OsmId) {
    const baseId = this.getId(baseOsmId);
    const state = this.getActivePlan(baseId);
    const mark = this.removalMark();
    const result = await this.runWithWorker((worker) => worker.applyMergePlan(baseId), {
      lane: "control",
      retry: "never",
    });
    this.invalidateMergeStateForDataset(baseId);
    this.invalidateMergeStateForDataset(state.patchOsmId);
    // A base deleted during the apply stays unregistered; the patch is still removed below.
    if (!this.isRemovedSince(baseId, mark)) this.markDatasetUnrecoverable(baseId);
    try {
      await this.delete(state.patchOsmId);
      await this.populateDatasetFromControl(baseId, mark);
      const merged = await this.get(baseId);
      return { dataset: this.wrap(merged.info()), summary: result.summary, stats: result.stats };
    } catch (cause) {
      throw new OsmixCommittedMutationError("applyMergePlan", baseId, cause);
    }
  }

  async clearMergePlan(baseOsmId: OsmId) {
    const baseId = this.getId(baseOsmId);
    await this.runWithWorker((worker) => worker.clearMergePlan(baseId), {
      lane: "control",
      retry: "never",
    });
    this.activePlans.delete(baseId);
  }

  /** Find duplicates inside one dataset; review them with the changeset page API. */
  async planDeduplication(osmId: OsmId) {
    const id = this.getId(osmId);
    const stats = await this.runWithWorker((worker) => worker.planDeduplication(id), {
      lane: "control",
      retry: "never",
    });
    this.activeChangesets.set(id, { osmId: id });
    return stats;
  }

  private getActivePlan(baseOsmId: string): ActivePlanState {
    const state = this.activePlans.get(baseOsmId);
    if (!state) throw Error("No active merge plan");
    return state;
  }

  /**
   * Apply the active changeset to its base `Osm` instance and replace it with the result.
   * Synchronizes the updated instance across all workers.
   */
  async applyChangesAndReplace(osmId: OsmId) {
    const id = this.getId(osmId);
    const mark = this.removalMark();
    await this.runWithWorker((worker) => worker.applyChangesAndReplace(id), {
      lane: "control",
      retry: "never",
    });
    this.assertNotRemovedSince(id, mark);
    this.invalidateMergeStateForDataset(id);
    this.markDatasetUnrecoverable(id);
    try {
      await this.populateDatasetFromControl(id, mark);
    } catch (cause) {
      throw new OsmixCommittedMutationError("applyChangesAndReplace", id, cause);
    }
  }

  /**
   * Update filter settings for changeset viewing in the changeset worker.
   * Filters control which change types and entity types are visible when paginating.
   * Await the result: it rejects when the control worker cannot apply the filters.
   */
  setChangesetFilters(changeTypes: OsmChangeTypes[], entityTypes: OsmEntityType[]): Promise<void> {
    const storedChangeTypes = [...changeTypes];
    const storedEntityTypes = [...entityTypes];
    this.changesetChangeTypes = storedChangeTypes;
    this.changesetEntityTypes = storedEntityTypes;
    return this.runWithWorker(
      (worker) => worker.setChangesetFilters(storedChangeTypes, storedEntityTypes),
      { lane: "control", retry: "never" },
    );
  }

  /**
   * Retrieve a paginated subset of the filtered changeset from the changeset worker.
   */
  getChangesetPage(osmId: OsmId, page: number, pageSize: number) {
    return this.runWithWorker(
      (worker) => worker.getChangesetPage(this.getId(osmId), page, pageSize),
      { lane: "control", retry: "once" },
    );
  }

  /**
   * Terminate all workers, await their shutdown, and release their resources.
   */
  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    const pool = this.workerPool;
    this.workerPool = null;
    this.activeChangesets.clear();
    this.activePlans.clear();
    this.datasetRestorers.clear();
    this.retainedDatasets.clear();
    this.retainedLoadDecisions.clear();
    this.retainedRoutingGraphs.clear();
    this.routingGraphOptions.clear();
    this.poolMode = null;
    this.terminalError = null;
    this.disposal = (async () => {
      try {
        await pool?.dispose();
      } finally {
        this.disposal = null;
      }
    })();
    return this.disposal;
  }

  /** Start worker shutdown without waiting. Prefer {@link dispose} when shutdown ordering matters. */
  terminate(): void {
    void this.dispose();
  }

  [Symbol.dispose]() {
    this.terminate();
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }
}
