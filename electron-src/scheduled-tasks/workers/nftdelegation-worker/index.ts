import {
  completeTdhConsolidations,
  getPendingTdhConsolidations,
} from "../../../db/tdh-recalculation";
import { loadConsolidationPolicy } from "../tdh-worker/consolidation-policy";
import { ethers } from "ethers";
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
  ConsolidationEvent,
  Delegation,
  DelegationEvent,
  ReplayConsolidation,
  ReplayDelegation,
  NFTDelegationReplayBlock,
  NFTDelegationBlock,
  NativeDelegationRegistration,
  ReplayNativeDelegationRegistration,
  NFTDelegationRecoveryPoint,
} from "../../../db/entities/IDelegation";
import { sleep } from "../../../../shared/helpers";
import {
  DELEGATION_CONTRACT,
  NFT_DELEGATION_FREEZE_BLOCK,
} from "../../../../electron-constants";
import { repairStagedDelegationsAtFreeze } from "./delegation-freeze-repair";
import { createHistoricalDelegationCall } from "./historical-delegation-call";
import { Time } from "../../../../shared/time";
import {
  resetNativeDelegationReplay,
  persistNftDelegations,
} from "./nftdelegation-worker.db";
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

import { mapDelegationLogs } from "./delegation-logs";
import {
  createDelegationStateReader,
  readRecentDelegationState,
} from "./delegation-registration-expiry";
import {
  syncNativeDelegations,
  verifyDelegationCheckpoint,
} from "./delegation-sync";
import { expandAffectedConsolidationWallets } from "../tdh-worker/tdh-worker.db";
import {
  captureDelegationRecoveryPoint,
  DELEGATION_RECOVERY_CAPTURE_DISTANCE,
} from "./delegation-recovery";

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
            "Delegation replay reset; run NFTDelegation to rebuild the index",
        },
      });
      return;
    }
    const provider = this.getProvider();
    const historicalCall = createHistoricalDelegationCall(provider);
    const readHistoricalState = (
      to: string,
      callData: string,
      blockTag: number,
    ) =>
      this.getBottleneck().schedule(() =>
        historicalCall(to, callData, blockTag),
      );
    const historicalReader = createDelegationStateReader(
      readHistoricalState,
      DELEGATION_CONTRACT.contract,
    );
    let reconciliationPercentage = 0;
    const reportReconciliation = (waiting: boolean) =>
      sendStatusUpdate(parentPort, {
        update: {
          status: ScheduledWorkerStatus.RUNNING,
          message: "Reconciling delegation scope and expiry",
          action: waiting
            ? "Waiting for database"
            : "Reading recent contract state",
          statusPercentage: reconciliationPercentage,
        },
      });
    const stateReader = createDelegationStateReader(
      (to, callData, blockTag) =>
        blockTag === NFT_DELEGATION_FREEZE_BLOCK
          ? readHistoricalState(to, callData, blockTag)
          : this.getBottleneck().schedule(() =>
              readRecentDelegationState(
                blockTag,
                () => provider.getBlockNumber(),
                () => provider.call({ to, data: callData, blockTag }),
              ),
            ),
      DELEGATION_CONTRACT.contract,
    );
    const result = await syncNativeDelegations(
      this.getDb(),
      provider,
      stateReader,
      async (fromBlock, toBlock) => {
        logInfo(
          parentPort,
          "Scanning native delegation logs",
          `[${fromBlock}-${toBlock}]`,
        );
        await this.findAllDelegationTransactions(fromBlock, toBlock);
      },
      (completed, total) => {
        reconciliationPercentage = total > 0 ? (completed / total) * 100 : 0;
        reportReconciliation(false);
      },
      reportReconciliation,
      {
        freeze: {
          block: NFT_DELEGATION_FREEZE_BLOCK,
          repair: (checkpoint) => {
            const reportRepair = (waiting = false) =>
              sendStatusUpdate(parentPort, {
                update: {
                  status: ScheduledWorkerStatus.RUNNING,
                  message: "Repairing delegation history",
                  ...(waiting && { action: "Waiting for database" }),
                },
              });
            reportRepair();
            return repairStagedDelegationsAtFreeze(
              this.getDb(),
              provider,
              historicalReader,
              checkpoint,
              NFT_DELEGATION_FREEZE_BLOCK,
              Math.min(this.getBlockRange(), 1_000),
              reportRepair,
            );
          },
        },
      },
    );
    const frozen = result.block === NFT_DELEGATION_FREEZE_BLOCK;
    const handlesLegacyConsolidations =
      !data.consolidationSettingsRequest?.chain &&
      !data.consolidationSettingsRequest?.chainConfigurationError;
    let pending: PendingTdhConsolidations | null = null;
    if (handlesLegacyConsolidations && (!result.upgrade || frozen)) {
      pending = await getPendingTdhConsolidations(this.getDb().manager);
      if (pending && !result.upgrade) {
        await this.reconsolidateWallets(pending);
        if (frozen) {
          pending = await getPendingTdhConsolidations(this.getDb().manager);
        }
      }
    }

    sendStatusUpdate(parentPort, {
      update: {
        status: ScheduledWorkerStatus.COMPLETED,
        message: frozen
          ? `Frozen at block ${result.block.toLocaleString("en-US")}`
          : result.upgrade
            ? `Delegation replay completed at block ${result.block}; full TDH recalculation required`
            : `Completed at ${Time.now().toLocaleDateTimeString()} - Latest Block: ${result.block}`,
        ...(frozen && result.upgrade && {
          action: "Full TDH recalculation required",
        }),
        statusPercentage: 100,
        pauseScheduledStarts: frozen && !pending,
      },
    });
  }

  private async findAllDelegationTransactions(
    fromBlock: number,
    toBlock: number,
  ) {
    let currentFromBlock = fromBlock;
    const syncMessage = `Syncing to block ${toBlock.toLocaleString("en-US")}`;

    const allDelegations: DelegationEvent[] = [];
    const allConsolidations: ConsolidationEvent[] = [];
    const allRevocations: DelegationEvent[] = [];

    while (currentFromBlock <= toBlock) {
      const statusPercentage =
        ((currentFromBlock - DELEGATION_CONTRACT.deploy_block) /
          (toBlock - DELEGATION_CONTRACT.deploy_block)) *
        100;
      const nextToBlock = Math.min(
        currentFromBlock + this.getBlockRange(),
        toBlock,
      );
      const previousCheckpoint = await this.getDb()
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 });
      // Capture before applying this chunk, while revocations and earlier
      // consolidation state can still be rolled back as a complete unit.
      if (
        toBlock - previousCheckpoint.block <=
        DELEGATION_RECOVERY_CAPTURE_DISTANCE
      ) {
        await verifyDelegationCheckpoint(
          this.getProvider(),
          previousCheckpoint,
        );
        await captureDelegationRecoveryPoint(
          this.getDb(),
          previousCheckpoint,
          await this.getProvider().getBlockNumber(),
        );
      }

      const latestBlockTime = await getBlockTimestamp(
        parentPort,
        this.getProvider(),
        NAMESPACE,
        nextToBlock,
      );
      const scanBlock = await this.getProvider().getBlock(nextToBlock);
      if (!scanBlock?.hash)
        throw new Error(`Missing delegation scan block ${nextToBlock}`);
      const verifyScanBlock = async () => {
        if (
          (await this.getProvider().getBlock(nextToBlock))?.hash !==
          scanBlock.hash
        ) {
          throw new Error(
            "Delegation scan block changed; retry to resume from the last checkpoint",
          );
        }
        // Check the saved anchor before replacing it with this chunk's hash.
        // A canonical new endpoint alone cannot validate older staged history.
        await verifyDelegationCheckpoint(
          this.getProvider(),
          previousCheckpoint,
        );
      };

      const printStatus = (...args: any[]) => {
        logInfo(
          parentPort,
          "Blocks",
          `[${currentFromBlock}-${nextToBlock}]`,
          ...args,
        );
      };

      const sendUpdate = (action: string) => {
        sendStatusUpdate(parentPort, {
          update: {
            status: ScheduledWorkerStatus.RUNNING,
            message: syncMessage,
            action,
            statusPercentage: statusPercentage,
          },
        });
      };

      printStatus("> Fetching...");
      sendUpdate("Getting Logs");

      await sleep(100);

      const logs = await this.getProvider().getLogs({
        address: DELEGATION_CONTRACT.contract,
        fromBlock: currentFromBlock,
        toBlock: nextToBlock,
      });

      if (logs.length > 0) {
        printStatus("> Fetched", logs.length.toLocaleString(), "Mapping...");
        sendUpdate(`Mapping (${logs.length.toLocaleString()})`);

        const mappedDelegations = await this.mapDelegations(logs);

        printStatus(
          "> Mapped",
          `[REGISTRATIONS ${mappedDelegations.registrations.length}]`,
          `[CONSOLIDATIONS ${mappedDelegations.consolidations.length}]`,
          `[REVOCATIONS ${mappedDelegations.revocations.length}]`,
        );

        printStatus(
          "> Persisting...",
          `[DELEGATIONS ${mappedDelegations.registrations.length}] [CONSOLIDATIONS ${mappedDelegations.consolidations.length}] [REVOCATIONS ${mappedDelegations.revocations.length}]`,
        );
        sendUpdate("Updating Database");

        await verifyScanBlock();
        await persistNftDelegations(
          this.getDb(),
          nextToBlock,
          latestBlockTime.toSeconds(),
          mappedDelegations,
          5,
          100,
          true,
          scanBlock.hash,
        );

        allDelegations.push(...mappedDelegations.registrations);
        allConsolidations.push(...mappedDelegations.consolidations);
        allRevocations.push(...mappedDelegations.revocations);

        printStatus("> Mapped", logs.length.toLocaleString());
      } else {
        await verifyScanBlock();
        await persistNftDelegations(
          this.getDb(),
          nextToBlock,
          latestBlockTime.toSeconds(),
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          5,
          100,
          true,
          scanBlock.hash,
        );
        printStatus("> No logs");
      }

      currentFromBlock = nextToBlock + 1;
    }

    return {
      consolidations: allConsolidations,
      registrations: allDelegations,
      revocations: allRevocations,
    };
  }

  private async mapDelegations(logs: ethers.Log[]) {
    const provider = this.getProvider();
    return mapDelegationLogs(
      logs,
      (block) =>
        this.getBottleneck().schedule(async () => {
          const result = await provider.getBlock(block);
          if (!result) throw new Error(`Missing timestamp for block ${block}`);
          return result.timestamp;
        }),
      (message) => logInfo(parentPort, message),
    );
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
