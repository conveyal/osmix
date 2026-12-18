import { expose } from "comlink";

import { CliTileWorker } from "./tile-worker.ts";

expose(new CliTileWorker());
