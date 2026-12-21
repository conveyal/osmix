/** A two-worker remote with helpers for routing-graph replication tests. */
import { getFixtureFile, PBFs } from "@osmix/test-utils/fixtures";

import { OsmixRemote } from "../src/remote";

const monacoPbf = PBFs["monaco"]!;

/** Every highway at 5 km/h, so time-metric routes differ from DEFAULT_SPEEDS. */
export const slowSpeeds = Object.fromEntries(
  ["motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential"]
    .concat(["service", "living_street", "pedestrian", "footway", "path", "steps", "cycleway"])
    .map((highway) => [highway, 5]),
);

export class RoutingTestRemote extends OsmixRemote {
  /** Simulate a restart of worker `index`: drop the dataset there, then run restart recovery. */
  restartWorkerForTest(index: number, id: string): Promise<void> {
    return this.runOnWorker(index, async (worker) => {
      await worker.delete(id);
      await this.restorePoolWorker(worker, index, 1);
    });
  }

  graphNodeCountsForTest(id: string) {
    return this.broadcastToWorkers(
      async (worker) => (await worker.getRoutingGraphTransferables(id)).nodeCount,
    );
  }

  /** Route time in seconds for the same trip on each worker. */
  async routeTimesForTest(id: string): Promise<number[]> {
    const from = await this.findNearestRoutableNode(id, [7.4246, 43.7384], 500);
    const to = await this.findNearestRoutableNode(id, [7.4189, 43.7311], 500);
    if (!from || !to) throw Error("No routable nodes near the test points");
    return this.broadcastToWorkers(async (worker) => {
      const route = await worker.route(id, from.nodeIndex, to.nodeIndex, {
        metric: "time",
        includeStats: true,
      });
      return Math.round(route?.time ?? -1);
    });
  }
}

export async function monaco() {
  return (await getFixtureFile(monacoPbf.url)).slice().buffer;
}
