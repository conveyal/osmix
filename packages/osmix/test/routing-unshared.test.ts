import { describe, expect, it, vi } from "vitest";

import { monaco, RoutingTestRemote, slowSpeeds } from "./routing-remote";

// A browser without cross-origin isolation: datasets and graphs are not shared or retained.
vi.mock("../src/capabilities.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/capabilities.ts")>()),
  canShareArrayBuffers: () => false,
}));

describe("routing graphs without shared buffers", () => {
  it("rebuilds the graph with the built speeds after a restart", async () => {
    using remote = new RoutingTestRemote();
    await remote.initializeWorkerPool(1, undefined, undefined, true);
    const file = new File([new Uint8Array(await monaco())], "monaco.pbf");
    await remote.fromPbf(file, { id: "unshared" });
    await remote.buildRoutingGraph("unshared", undefined, slowSpeeds);
    const built = await remote.routeTimesForTest("unshared");

    await remote.restartWorkerForTest(0, "unshared");
    expect(await remote.routeTimesForTest("unshared")).toEqual(built);
  }, 60_000);
});
