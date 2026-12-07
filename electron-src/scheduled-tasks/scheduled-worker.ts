import type { ConsolidationSettingsRequest } from "./workers/tdh-worker/consolidation-policy";
import Logger from "electron-log";
import { WorkerLogger } from "./worker-logger";
import cron from "node-cron";
import path from "path";
import { getBaseDbParams, getDb } from "../db/db";
import { CoreWorkerMessage, CoreWorkerMessageUpdate } from "./worker-helpers";
import { Worker } from "worker_threads";
import { BetterSqlite3ConnectionOptions } from "typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions";
import {
  ScheduledWorkerStatus,
  TransactionsWorkerScope,
} from "../../shared/types";
import {
  canStartScheduledWorker,
  getTransactionMutationBlockReason,
} from "./transaction-mutation-guard";
import type {
  TransactionMutationAction,
  WorkerStartGuard,
} from "./transaction-mutation-guard";
import { WorkerStartQueue } from "./worker-start-queue";
import {
  startTransactionReconciliation,
  type TransactionReconciliationState,
} from "./workers/transactions-worker/transactions-worker.db";
import { isValidTransactionReconciliationState } from "./workers/transactions-worker/transaction-reconciliation-state";

// Worker scripts are found relative to this folder of the compiled main
// process. The main bundle sets it, because inside a bundle __dirname is the
// bundle's folder rather than this file's.
let scheduledTasksDir = __dirname;

export function setScheduledTasksDir(dir: string): void {
  scheduledTasksDir = dir;
}

export interface WorkerData {
  consolidationSettingsRequest?: ConsolidationSettingsRequest;
  rpcUrl: string;
  dbParams: BetterSqlite3ConnectionOptions;
  blockRange: number;
  maxConcurrentRequests: number;
}

export interface TransactionsWorkerData extends WorkerData {
  scope?: TransactionsWorkerScope;
  block?: number;
  reconciliationNextBlock?: number;
  checkpointBlock?: number;
}

export interface ResettableWorkerData extends WorkerData {
  reset?: boolean;
  refresh?: boolean;
}

export interface WorkerStartResult {
  status: boolean;
  message: string;
}

export class ScheduledWorker {
  private consolidationSettingsRequest?: ConsolidationSettingsRequest;

  public setConsolidationSettingsRequest(
    request: ConsolidationSettingsRequest | undefined,
  ) {
    this.consolidationSettingsRequest = request;
  }

  protected rpcUrl: string | null;
  protected namespace: string;
  protected display: string;
  protected cronExpression: string;
  protected enabled: boolean;
  protected description: string;
  protected filePath: string;
  protected blockRange: number;
  protected maxConcurrentRequests: number;
  protected logger: WorkerLogger;
  private task: cron.ScheduledTask | null = null;
  private startGuard: WorkerStartGuard | null = null;
  private startQueue = new WorkerStartQueue<() => void>();
  private exitListeners: Array<() => void> = [];
  private scheduledStartsPaused = false;
  protected worker: Worker | null = null;

  protected update: CoreWorkerMessageUpdate = {
    status: ScheduledWorkerStatus.IDLE,
    message: "",
    statusPercentage: 0,
  };

  protected postWorkerUpdate: (
    namespace: string,
    status: ScheduledWorkerStatus,
    message: string,
    action?: string,
    statusPercentage?: number,
  ) => void;

  constructor(
    rpcUrl: string | null,
    namespace: string,
    display: string,
    cronExpression: string,
    enabled: boolean,
    description: string,
    blockRange: number,
    maxConcurrentRequests: number,
    logDirectory: string,
    postWorkerUpdate: (
      namespace: string,
      status: ScheduledWorkerStatus,
      message: string,
      action?: string,
      statusPercentage?: number,
    ) => void,
    filePath?: string,
  ) {
    this.rpcUrl = rpcUrl;
    this.namespace = namespace;
    this.display = display;
    if (!cron.validate(cronExpression)) {
      throw new Error("Invalid cron expression");
    }
    this.cronExpression = cronExpression;
    this.enabled = enabled && !!this.rpcUrl;
    this.description = description;
    this.filePath = filePath
      ? `${filePath}.js`
      : `workers/${this.namespace}/index.js`;
    this.blockRange = blockRange;
    this.maxConcurrentRequests = maxConcurrentRequests;
    this.logger = new WorkerLogger(namespace, logDirectory);
    this.postWorkerUpdate = postWorkerUpdate;
    if (this.enabled) {
      this.task = this.schedule();
    } else {
      this.update.status = ScheduledWorkerStatus.DISABLED;
    }
    this.postWorkerUpdate(
      this.namespace,
      this.update.status,
      this.update.message,
    );
  }

  private schedule() {
    return cron.schedule(
      this.cronExpression,
      () => {
        this.startScheduledWorker();
      },
      {
        timezone: "Etc/UTC",
      },
    );
  }

  private startScheduledWorker() {
    // Scheduled base runs and manual scoped runs share this worker slot. This
    // serializes reconciliation/reset/ownership mutations against base sync.
    if (!canStartScheduledWorker(!!this.worker, this.enabled)) {
      return;
    }
    if (this.startQueue.isQueued()) {
      this.retryQueuedStart();
      return;
    }
    if (this.scheduledStartsPaused) {
      return;
    }

    const blockedReason = this.startGuard?.() ?? null;
    if (blockedReason) {
      this.queueStart(blockedReason);
      this.logger.log(
        "info",
        `Scheduled ${this.display} start queued because ${blockedReason}`,
      );
      return;
    }

    this.startWorker();
  }

  public setStartGuard(startGuard: WorkerStartGuard) {
    this.startGuard = startGuard;
  }

  public addExitListener(listener: () => void) {
    this.exitListeners.push(listener);
  }

  public isStartQueued(): boolean {
    return this.startQueue.isQueued();
  }

  protected queueStart(blockedReason: string, intent?: () => void) {
    this.setQueuedStatus(this.startQueue.queue(blockedReason, intent));
  }

  private queueStartWithMessage(waitingMessage: string) {
    this.setQueuedStatus(this.startQueue.queueWaitingMessage(waitingMessage));
  }

  private setQueuedStatus(waitingMessage: string) {
    this.update = {
      status: ScheduledWorkerStatus.STARTING,
      message: waitingMessage,
      statusPercentage: 0,
    };
    this.postWorkerUpdate(
      this.namespace,
      this.update.status,
      this.update.message,
      this.update.action,
      this.update.statusPercentage,
    );
  }

  public retryQueuedStart() {
    const blockedReason = this.startGuard?.() ?? null;
    const retry = this.startQueue.retry(
      !!this.worker,
      this.enabled,
      blockedReason,
    );
    if (retry.status === "blocked") {
      this.update = {
        status: ScheduledWorkerStatus.STARTING,
        message: retry.waitingMessage,
        statusPercentage: 0,
      };
      this.postWorkerUpdate(
        this.namespace,
        this.update.status,
        this.update.message,
        this.update.action,
        this.update.statusPercentage,
      );
    } else if (retry.status === "ready") {
      if (retry.intent) {
        retry.intent();
      } else {
        this.startWorker();
      }
    }
  }

  protected getWorkerUnavailableReason(): string | null {
    if (this.worker || this.isRunning()) {
      return `${this.display} worker is already running`;
    }
    if (!this.enabled) {
      return `${this.display} worker is disabled`;
    }
    return null;
  }

  protected getStartBlockReason(): string | null {
    const unavailableReason = this.getWorkerUnavailableReason();
    if (unavailableReason) {
      return unavailableReason;
    }
    const blockedReason = this.startGuard?.();
    return blockedReason
      ? `${this.display} worker cannot start while ${blockedReason}. Try again after it finishes.`
      : null;
  }

  public manualStart(): WorkerStartResult {
    if (this.startQueue.isQueued()) {
      return {
        status: true,
        message: `${this.display} worker is already queued — ${this.update.message}`,
      };
    }
    const unavailableReason = this.getWorkerUnavailableReason();
    if (unavailableReason) {
      return {
        status: false,
        message: unavailableReason,
      };
    }
    const blockedReason = this.startGuard?.();
    if (blockedReason) {
      this.queueStart(blockedReason);
      return {
        status: true,
        message: `${this.display} worker queued — ${this.update.message}`,
      };
    }
    this.startWorker();
    return {
      status: true,
      message: `${this.display} worker started`,
    };
  }

  protected startWorker(workerData?: WorkerData | TransactionsWorkerData) {
    if (this.worker) {
      return;
    }
    this.startQueue.cancel();

    if (!workerData) {
      workerData = {
        rpcUrl: this.rpcUrl,
        dbParams: getBaseDbParams(),
        blockRange: this.blockRange,
        maxConcurrentRequests: this.maxConcurrentRequests,
      } as WorkerData;
    }

    workerData.consolidationSettingsRequest = this.consolidationSettingsRequest;

    this.logger.log("info", `Starting task\n\n---------- New Run ----------\n`);

    Logger.log(
      `[${this.namespace}] Starting scheduled task execution at ${this.filePath}`,
    );

    // Path to the compiled worker script
    const workerPath = path.join(scheduledTasksDir, this.filePath);

    // Create a new worker thread for each scheduled execution
    this.worker = new Worker(workerPath, {
      workerData,
    });
    // An explicit run or reset can make scheduled retries necessary again.
    this.scheduledStartsPaused = false;
    let pauseScheduledStarts = false;

    this.worker.on("message", (message: CoreWorkerMessage) => {
      if (message.log) {
        if (message.log.level === "error") {
          Logger.error(`[${this.namespace}]`, ...message.log.args);
        }
        this.logger.log(message.log.level, ...message.log.args);
      } else if (message.update) {
        this.update = message.update;
        pauseScheduledStarts =
          this.update.status === ScheduledWorkerStatus.COMPLETED &&
          this.update.pauseScheduledStarts === true;
        this.postWorkerUpdate(
          this.namespace,
          this.update.status,
          this.update.message,
          this.update.action,
          this.update.statusPercentage,
        );
      } else if (message.deferred) {
        this.queueStartWithMessage(message.deferred.message);
      }
    });

    this.worker.on("error", (error) => {
      Logger.error(`[${this.namespace}]`, error);
      this.logger.error(error);
    });

    this.worker.on("exit", (code) => {
      this.logger.log("info", `Worker exited with code ${code}`);
      Logger.log(`[${this.namespace}]`, `Worker exited with code ${code}`);
      this.worker?.removeAllListeners();
      this.worker = null;
      this.scheduledStartsPaused = code === 0 && pauseScheduledStarts;
      this.onWorkerExit();
      for (const listener of this.exitListeners) {
        listener();
      }
    });
  }

  protected onWorkerExit() {}

  public getNamespace(): string {
    return this.namespace;
  }

  public getDisplay(): string {
    return this.display;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getLogger(): WorkerLogger {
    return this.logger;
  }

  public getLogFilePath(): string {
    return this.logger.getLogFilePath();
  }

  public getCronExpression(): string {
    return this.cronExpression;
  }

  public getStatus(): {
    message: string;
    status: ScheduledWorkerStatus;
    action?: string;
    statusPercentage?: number;
  } {
    return {
      message: this.update.message,
      status: this.update.status,
      action: this.update.action,
      statusPercentage: this.update.statusPercentage,
    };
  }

  public getDescription(): string {
    return this.description;
  }

  public isRunning(): boolean {
    return !!this.worker;
  }

  public async terminate() {
    this.task?.stop();
    return await this.manualStop();
  }

  public async manualStop() {
    if (this.startQueue.isQueued() && !this.worker) {
      // Cancelling a queued start is terminal user intent. No worker exits in
      // this branch, so it intentionally does not trigger the exit-listener
      // retry cascade.
      this.startQueue.cancel();
      this.update.status = ScheduledWorkerStatus.STOPPED;
      this.update.message = "Queued worker start cancelled";
      this.update.statusPercentage = 0;
      this.postWorkerUpdate(
        this.namespace,
        this.update.status,
        this.update.message,
        "",
        this.update.statusPercentage,
      );
      return {
        status: true,
        message: "Queued worker start cancelled",
      };
    }
    await this.worker?.terminate();
    this.worker?.removeAllListeners();
    this.worker = null;
    this.update.status = ScheduledWorkerStatus.STOPPED;
    this.update.message = "Worker stopped";
    this.postWorkerUpdate(
      this.namespace,
      this.update.status,
      this.update.message,
      "",
      this.update.statusPercentage,
    );

    return {
      status: true,
      message: "Worker stopped",
    };
  }
}

export class TransactionsScheduledWorker extends ScheduledWorker {
  private mutationGuard: WorkerStartGuard | null = null;
  private mutationRunning = false;

  constructor(
    rpcUrl: string | null,
    namespace: string,
    display: string,
    cronExpression: string,
    enabled: boolean,
    description: string,
    blockRange: number,
    maxConcurrentRequests: number,
    logDirectory: string,
    postWorkerUpdate: (
      namespace: string,
      status: ScheduledWorkerStatus,
      message: string,
      action?: string,
      statusPercentage?: number,
    ) => void,
    filePath?: string,
  ) {
    super(
      rpcUrl,
      namespace,
      display,
      cronExpression,
      enabled,
      description,
      blockRange,
      maxConcurrentRequests,
      logDirectory,
      postWorkerUpdate,
      filePath,
    );
  }

  public setMutationGuard(mutationGuard: WorkerStartGuard) {
    this.mutationGuard = mutationGuard;
  }

  public isMutationRunning(): boolean {
    return this.mutationRunning;
  }

  protected override onWorkerExit() {
    this.mutationRunning = false;
  }

  private startMutationWorker(workerData: TransactionsWorkerData) {
    this.mutationRunning = true;
    try {
      this.startWorker(workerData);
    } catch (error) {
      this.mutationRunning = false;
      throw error;
    }
  }

  private getReconciliationWorkerData(
    state: TransactionReconciliationState,
  ): TransactionsWorkerData {
    return {
      rpcUrl: this.rpcUrl,
      dbParams: getBaseDbParams(),
      blockRange: this.blockRange,
      maxConcurrentRequests: this.maxConcurrentRequests,
      scope: TransactionsWorkerScope.RECONCILE,
      block: state.fromBlock,
      reconciliationNextBlock: state.nextBlock,
      checkpointBlock: state.checkpointBlock,
    } as TransactionsWorkerData;
  }

  public resumeReconciliation(state: TransactionReconciliationState) {
    if (!isValidTransactionReconciliationState(state)) {
      return {
        status: false,
        message: "Invalid transaction reconciliation state",
      };
    }

    const workerData = this.getReconciliationWorkerData(state);
    const blockedReason = this.getMutationBlockReason("reconcile");
    if (blockedReason) {
      this.queueStart(blockedReason, () => {
        this.resumeReconciliation(state);
      });
      return {
        status: true,
        message: `Transaction reconciliation queued to resume from block ${state.nextBlock} through checkpoint ${state.checkpointBlock}`,
      };
    }
    this.startMutationWorker(workerData);
    return {
      status: true,
      message: `Transaction reconciliation resuming from block ${state.nextBlock} through checkpoint ${state.checkpointBlock}`,
    };
  }

  private getMutationBlockReason(
    action: TransactionMutationAction,
  ): string | null {
    return getTransactionMutationBlockReason(
      action,
      this.getWorkerUnavailableReason(),
      this.mutationGuard,
    );
  }

  public async resetToBlock(block: number) {
    const blockedReason = this.getMutationBlockReason("reset");
    if (blockedReason) {
      return {
        status: false,
        message: blockedReason,
      };
    }

    const workerData: TransactionsWorkerData = {
      rpcUrl: this.rpcUrl,
      dbParams: getBaseDbParams(),
      blockRange: this.blockRange,
      maxConcurrentRequests: this.maxConcurrentRequests,
      scope: TransactionsWorkerScope.RESET_TO_BLOCK,
      block,
    } as TransactionsWorkerData;

    this.startMutationWorker(workerData);

    return {
      status: true,
      message: `Reset to block ${block} started`,
    };
  }

  public async recalculateTransactionsOwners() {
    const blockedReason = this.getMutationBlockReason("recalculate-owners");
    if (blockedReason) {
      return {
        status: false,
        message: blockedReason,
      };
    }

    const workerData: TransactionsWorkerData = {
      rpcUrl: this.rpcUrl,
      dbParams: getBaseDbParams(),
      blockRange: this.blockRange,
      maxConcurrentRequests: this.maxConcurrentRequests,
      scope: TransactionsWorkerScope.RECALCULATE_OWNERS,
    } as TransactionsWorkerData;

    this.startMutationWorker(workerData);

    return {
      status: true,
      message: "Ownership rebuild started",
    };
  }

  public async reconcileTransactions(
    fromBlock: number,
    checkpointBlock: number,
  ) {
    if (
      !isValidTransactionReconciliationState({
        fromBlock,
        nextBlock: fromBlock,
        checkpointBlock,
      })
    ) {
      return {
        status: false,
        message: "Invalid transaction reconciliation range",
      };
    }

    // getMutationBlockReason checks this ScheduledWorker's active worker before
    // the TDH guard, so reconciliation cannot overlap its scheduled base run.
    const blockedReason = this.getMutationBlockReason("reconcile");
    if (blockedReason) {
      return {
        status: false,
        message: blockedReason,
      };
    }

    await startTransactionReconciliation(
      getDb().manager,
      fromBlock,
      checkpointBlock,
    );
    const reconciliationState = {
      fromBlock,
      nextBlock: fromBlock,
      checkpointBlock,
    };

    return this.resumeReconciliation(reconciliationState);
  }
}

export class ResettableScheduledWorker extends ScheduledWorker {
  constructor(
    rpcUrl: string | null,
    namespace: string,
    display: string,
    cronExpression: string,
    enabled: boolean,
    description: string,
    blockRange: number,
    maxConcurrentRequests: number,
    logDirectory: string,
    postWorkerUpdate: (
      namespace: string,
      status: ScheduledWorkerStatus,
      message: string,
      action?: string,
      statusPercentage?: number,
    ) => void,
    filePath?: string,
  ) {
    super(
      rpcUrl,
      namespace,
      display,
      cronExpression,
      enabled,
      description,
      blockRange,
      maxConcurrentRequests,
      logDirectory,
      postWorkerUpdate,
      filePath,
    );
  }

  private async startResettableRun(
    flag: "reset" | "refresh",
    startedMessage: string,
  ) {
    const blockedReason = this.getStartBlockReason();
    if (blockedReason) {
      return {
        status: false,
        message: blockedReason,
      };
    }

    const workerData: ResettableWorkerData = {
      rpcUrl: this.rpcUrl,
      dbParams: getBaseDbParams(),
      blockRange: this.blockRange,
      maxConcurrentRequests: this.maxConcurrentRequests,
      [flag]: true,
    } as ResettableWorkerData;

    this.startWorker(workerData);

    return {
      status: true,
      message: startedMessage,
    };
  }

  public async reset() {
    return this.startResettableRun("reset", "Reset started");
  }

  public async fullRefresh() {
    return this.startResettableRun("refresh", "Full refresh started");
  }
}
