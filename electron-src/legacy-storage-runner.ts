import path from "node:path";
import { Worker } from "node:worker_threads";
import type { LegacyStorageResult } from "../shared/legacy-storage";

export type LegacyStorageRequest =
  | { action: "status" | "clear" }
  | { action: "export"; destination: string };

export function runLegacyStorage<Request extends LegacyStorageRequest>(
  databasePath: string,
  request: Request,
): Promise<LegacyStorageResult[Request["action"]]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      path.join(__dirname, "db", "legacy-storage-worker.js"),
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
