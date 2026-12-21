import { describe, expect, it } from "vitest";

import { monaco, RoutingTestRemote, slowSpeeds } from "./routing-remote";

const workerTestTimeout = 60_000;

const oneStreet = new TextEncoder().encode(
  JSON.stringify({
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { highway: "residential" },
        geometry: {
          type: "LineString",
          coordinates: [
            [7.42, 43.73],
            [7.421, 43.731],
          ],
        },
      },
    ],
  }),
);

describe("routing graphs across workers", () => {
  it(
    "keeps the built speeds on every worker after the dataset is reloaded",
    async () => {
      using remote = new RoutingTestRemote();
      await remote.initializeWorkerPool(2);
      await remote.fromPbf(await monaco(), { id: "reloaded" });
      await remote.buildRoutingGraph("reloaded", undefined, slowSpeeds);
      const built = await remote.routeTimesForTest("reloaded");
      expect(built[0]).toBe(built[1]);

      await remote.fromPbf(await monaco(), { id: "reloaded" });
      expect(await remote.routeTimesForTest("reloaded")).toEqual(built);
    },
    workerTestTimeout,
  );

  it(
    "keeps the built speeds after the control worker restarts",
    async () => {
      using remote = new RoutingTestRemote();
      await remote.initializeWorkerPool(2);
      await remote.fromPbf(await monaco(), { id: "control-restart" });
      await remote.buildRoutingGraph("control-restart", undefined, slowSpeeds);
      const built = await remote.routeTimesForTest("control-restart");

      await remote.restartWorkerForTest(0, "control-restart");
      await remote.fromPbf(await monaco(), { id: "control-restart" });
      expect(await remote.routeTimesForTest("control-restart")).toEqual(built);
    },
    workerTestTimeout,
  );

  it(
    "restores the graph of the current data, not the replaced data, after a restart",
    async () => {
      using remote = new RoutingTestRemote();
      await remote.initializeWorkerPool(2);
      await remote.fromPbf(await monaco(), { id: "replaced" });
      await remote.buildRoutingGraph("replaced");
      await remote.fromGeoJSON(oneStreet.slice().buffer, { id: "replaced" });
      expect(await remote.graphNodeCountsForTest("replaced")).toEqual([2, 2]);

      await remote.restartWorkerForTest(1, "replaced");
      expect(await remote.graphNodeCountsForTest("replaced")).toEqual([2, 2]);
    },
    workerTestTimeout,
  );
});
