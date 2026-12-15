import path from "node:path";
import { Worker } from "node:worker_threads";
import type { LegacyStorageResult } from "../../shared/legacy-storage";
import databasePath from "../utils/databasePath";

export type LegacyStorageRequest =
  | { action: "status" | "clear" }
  | { action: "export"; destination: string };

export function runLegacyStorage<Request extends LegacyStorageRequest>(
  request: Request,
): Promise<LegacyStorageResult[Request["action"]]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      path.join(__dirname, "legacy-storage-worker.js"),
      {
        workerData: { databasePath, request },
      },
    );
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) =>
      reject(
        new Error(`Local storage operation exited without a result (${code})`),
      ),
    );
  });
}
