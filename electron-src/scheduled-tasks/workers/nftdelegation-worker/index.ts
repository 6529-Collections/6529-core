import {
  completeTdhConsolidations,
  getPendingTdhConsolidations,
} from "../../../db/tdh-recalculation";
import { loadConsolidationPolicy } from "../tdh-worker/consolidation-policy";
import { parentPort, workerData } from "worker_threads";
import { ResettableWorkerData } from "../../scheduled-worker";
import { DataSourceOptions } from "typeorm";
import {
  getBlockTimestamp,
  logInfo,
  sendStatusUpdate,
} from "../../worker-helpers";
import {
  Consolidation,
  Delegation,
  ReplayConsolidation,
  ReplayDelegation,
  NFTDelegationReplayBlock,
  NFTDelegationBlock,
  NativeDelegationRegistration,
  ReplayNativeDelegationRegistration,
  NFTDelegationRecoveryPoint,
} from "../../../db/entities/IDelegation";
import { NFT_DELEGATION_FREEZE_BLOCK } from "../../../../electron-constants";
import { restoreFrozenDelegationSnapshot } from "./delegation-freeze-snapshot";
import { resetNativeDelegationReplay } from "./nftdelegation-worker.db";
import { CoreWorker } from "../core-worker";
import { ScheduledWorkerStatus } from "../../../../shared/types";
import {
  ConsolidatedTDH,
  TDH,
  TDHBlock,
  TDHMerkleRoot,
} from "../../../db/entities/ITDH";
import { getLastTDH } from "../tdh-worker/tdh-worker.helpers";
import { calculateTDH } from "../tdh-worker/tdh";
import { getLatestTransactionsBlock } from "../transactions-worker/transactions-worker.db";
import {
  Transaction,
  TransactionBlock,
  type PendingTdhConsolidations,
} from "../../../db/entities/ITransaction";
import { NFT } from "../../../db/entities/INFT";
import { NFTOwner } from "../../../db/entities/INFTOwner";
import { findLatestBlockBeforeTimestamp } from "../tdh-worker/tdh";

import { expandAffectedConsolidationWallets } from "../tdh-worker/tdh-worker.db";

const data: ResettableWorkerData = workerData;

export const NAMESPACE = "NFT_DELEGATION_WORKER >";

class NFTDelegationWorker extends CoreWorker {
  private reset?: boolean;

  constructor(
    rpcUrl: string,
    dbParams: DataSourceOptions,
    blockRange: number,
    maxConcurrentRequests: number,
    reset?: boolean,
  ) {
    super(rpcUrl, dbParams, blockRange, maxConcurrentRequests, parentPort, [
      NFTDelegationBlock,
      Delegation,
      Consolidation,
      ReplayConsolidation,
      ReplayDelegation,
      NFTDelegationReplayBlock,
      NativeDelegationRegistration,
      ReplayNativeDelegationRegistration,
      NFTDelegationRecoveryPoint,
      TDHBlock,
      TDH,
      ConsolidatedTDH,
      Transaction,
      TransactionBlock,
      NFT,
      NFTOwner,
      TDHMerkleRoot,
    ]);
    this.reset = reset;
  }

  async work() {
    if (this.reset) {
      await resetNativeDelegationReplay(this.getDb());
      sendStatusUpdate(parentPort, {
        update: {
          status: ScheduledWorkerStatus.COMPLETED,
          message:
            "Delegation replay reset; run NFTDelegation to restore the frozen index",
        },
      });
      return;
    }
    const imported = await restoreFrozenDelegationSnapshot(
      this.getDb(),
      (waiting) =>
        sendStatusUpdate(parentPort, {
          update: {
            status: ScheduledWorkerStatus.RUNNING,
            message: "Repairing delegation history",
            ...(waiting && { action: "Waiting for database" }),
          },
        }),
    );
    const handlesLegacyConsolidations =
      !data.consolidationSettingsRequest?.chain &&
      !data.consolidationSettingsRequest?.chainConfigurationError;
    let pending: PendingTdhConsolidations | null = null;
    if (handlesLegacyConsolidations) {
      pending = await getPendingTdhConsolidations(this.getDb().manager);
      if (pending && !imported) {
        await this.reconsolidateWallets(pending);
        pending = await getPendingTdhConsolidations(this.getDb().manager);
      }
    }

    sendStatusUpdate(parentPort, {
      update: {
        status: ScheduledWorkerStatus.COMPLETED,
        message: `Frozen at block ${NFT_DELEGATION_FREEZE_BLOCK.toLocaleString("en-US")}`,
        ...(imported && { action: "Full TDH recalculation required" }),
        statusPercentage: 100,
        pauseScheduledStarts: !pending,
      },
    });
  }

  private async reconsolidateWallets(pending: PendingTdhConsolidations) {
    logInfo(parentPort, "Reconsolidating wallets");
    sendStatusUpdate(parentPort, {
      update: {
        status: ScheduledWorkerStatus.RUNNING,
        message: "Recalculating TDH",
      },
    });

    const affectedWallets = await expandAffectedConsolidationWallets(
      this.getDb(),
      pending.wallets,
    );

    if (affectedWallets.length > 0) {
      logInfo(
        parentPort,
        `[RECONSOLIDATING FOR ${affectedWallets.length} DISTINCT WALLETS]`,
      );

      let policy;
      try {
        policy = await loadConsolidationPolicy(
          data.consolidationSettingsRequest,
        );
      } catch {
        logInfo(
          parentPort,
          "Reconsolidation deferred until backend consolidation settings are available; previous TDH is preserved",
        );
        return;
      }

      const lastTDHCalc = getLastTDH();
      const blockBefore = await findLatestBlockBeforeTimestamp(
        this.getProvider(),
        lastTDHCalc.getTime() / 1000,
      );
      const block = blockBefore.number;
      if ((await getLatestTransactionsBlock(this.getDb().manager)) < block)
        return;
      const blockTimestamp = await getBlockTimestamp(
        parentPort,
        this.getProvider(),
        NAMESPACE,
        block,
      );

      const walletsArray = affectedWallets;

      await calculateTDH(
        this.getDb(),
        block,
        lastTDHCalc,
        blockTimestamp,
        policy,
        walletsArray,
      );
      await completeTdhConsolidations(this.getDb().manager, pending);
    } else {
      logInfo(parentPort, `[NO WALLETS TO RECONSOLIDATE]`);
      sendStatusUpdate(parentPort, {
        update: {
          status: ScheduledWorkerStatus.RUNNING,
          message: "No wallets to reconsolidate",
        },
      });
    }
  }
}

new NFTDelegationWorker(
  data.rpcUrl,
  data.dbParams,
  data.blockRange,
  data.maxConcurrentRequests,
  data.reset,
);
