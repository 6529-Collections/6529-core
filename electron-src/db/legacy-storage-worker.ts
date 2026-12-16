import { parentPort, workerData } from "node:worker_threads";
import type { LegacyStorageRequest } from "../legacy-storage-runner";
import {
  clearLegacyStorage,
  exportLegacyStorage,
  getLegacyStorage,
} from "./legacy-storage";

const { databasePath, request } = workerData as {
  databasePath: string;
  request: LegacyStorageRequest;
};

switch (request.action) {
  case "status":
    parentPort!.postMessage(getLegacyStorage(databasePath));
    break;
  case "export":
    parentPort!.postMessage(
      exportLegacyStorage(databasePath, request.destination),
    );
    break;
  case "clear":
    parentPort!.postMessage(clearLegacyStorage(databasePath));
    break;
}
