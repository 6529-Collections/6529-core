import {
  loadConsolidationPolicy,
  type ConsolidationPolicy,
} from "./consolidation-policy";
import { parentPort, workerData } from "worker_threads";
import { WorkerData } from "../../scheduled-worker";
import { DataSourceOptions } from "typeorm";
import {
  deferWorkerStart,
  getBlockTimestamp,
  logInfo,
  sendStatusUpdate,
} from "../../worker-helpers";
import { Time } from "../../../../shared/time";
import { CoreWorker } from "../core-worker";
import { ScheduledWorkerStatus } from "../../../../shared/types";
import {
  ConsolidatedTDH,
  TDH,
  TDHBlock,
  TDHMerkleRoot,
} from "../../../db/entities/ITDH";
import { getLastTDH } from "./tdh-worker.helpers";
import {
  Transaction,
  TransactionBlock,
} from "../../../db/entities/ITransaction";
import { calculateTDH, findLatestBlockBeforeTimestamp } from "./tdh";
import { NFTOwner } from "../../../db/entities/INFTOwner";
import {
  Consolidation,
  NFTDelegationBlock,
} from "../../../db/entities/IDelegation";
import { NFT } from "../../../db/entities/INFT";
import {
  getLatestTransactionsBlock,
  setTdhRecalculationNeeded,
  setTdhRunIncomplete,
} from "../transactions-worker/transactions-worker.db";
import { Contract, ContractType, getTokenUri } from "../nft-worker/nft-worker";
import { GRADIENT_ABI } from "../../../../shared/abis/gradient";
import { MEMES_ABI } from "../../../../shared/abis/memes";
import { MEMES_CONTRACT } from "../../../../shared/abis/memes";
import { GRADIENT_CONTRACT } from "../../../../shared/abis/gradient";
import { NEXTGEN_CONTRACT } from "../../../../shared/abis/nextgen";
import { NEXTGEN_ABI } from "../../../../shared/abis/nextgen";
import { ethers } from "ethers";
import { NFT_DELEGATION_FREEZE_BLOCK } from "../../../../electron-constants";
import {
  getLatestNFTDBlock,
  isNativeDelegationIndexReady,
} from "../nftdelegation-worker/nftdelegation-worker.db";
import { getTdhCheckpointWaitingMessage } from "./tdh-readiness";
import {
  completeTdhConsolidations,
  getPendingTdhConsolidations,
} from "../../../db/tdh-recalculation";

const data: WorkerData = workerData;

export const NAMESPACE = "TDH_WORKER >";

class TDHWorker extends CoreWorker {
  constructor(
    rpcUrl: string,
    dbParams: DataSourceOptions,
    blockRange: number,
    maxConcurrentRequests: number,
  ) {
    super(rpcUrl, dbParams, blockRange, maxConcurrentRequests, parentPort, [
      TDHBlock,
      TDH,
      ConsolidatedTDH,
      Transaction,
      TransactionBlock,
      NFT,
      NFTOwner,
      Consolidation,
      TDHMerkleRoot,
      NFTDelegationBlock,
    ]);
  }

  async work() {
    const chainConfigurationError =
      data.consolidationSettingsRequest?.chainConfigurationError;
    if (chainConfigurationError) {
      deferWorkerStart(parentPort, chainConfigurationError);
      return;
    }
    let policy: ConsolidationPolicy;
    try {
      policy = await loadConsolidationPolicy(
        data.consolidationSettingsRequest,
        () =>
          sendStatusUpdate(parentPort, {
            update: {
              status: ScheduledWorkerStatus.RUNNING,
              message: "Fetching 6529 Chain snapshot",
            },
          }),
      );
    } catch (error) {
      deferWorkerStart(
        parentPort,
        data.consolidationSettingsRequest?.chain && error instanceof Error
          ? `Waiting for valid TDH inputs — ${error.message}`
          : "Waiting for valid consolidation settings from the selected backend; previous TDH is preserved",
      );
      return;
    }
    if (policy.chainSnapshotHeight !== undefined) {
      sendStatusUpdate(parentPort, {
        update: {
          status: ScheduledWorkerStatus.RUNNING,
          message: "Validating TDH inputs",
        },
      });
    }
    const startTime = Time.now();
    // A TDH calculation is rebuilt from scratch after any interruption. Set
    // this before doing work and clear it only after the full run succeeds.
    await setTdhRunIncomplete(this.getDb().manager, true);

    const lastTDHCalc = getLastTDH();
    const blockBefore = await findLatestBlockBeforeTimestamp(
      this.getProvider(),
      lastTDHCalc.getTime() / 1000,
    );
    logInfo(parentPort, "Block before", blockBefore.number);
    const block = blockBefore.number;
    if (await this.deferUntilRequiredCheckpointsAreReady(block)) {
      // No calculation started, so a normal checkpoint deferral should not
      // be recovered as an interrupted TDH run on the next app launch.
      await setTdhRunIncomplete(this.getDb().manager, false);
      return;
    }
    await this.validateBlock(block);
    const pending = await getPendingTdhConsolidations(this.getDb().manager);
    const tdhResult = await this.updateTDH(block, lastTDHCalc, policy);
    await completeTdhConsolidations(this.getDb().manager, pending);
    await setTdhRecalculationNeeded(this.getDb().manager, false);
    await setTdhRunIncomplete(this.getDb().manager, false);

    logInfo(parentPort, "Finished");

    const duration = startTime.diffFromNow().formatAsDuration(true).trim();
    sendStatusUpdate(parentPort, {
      update: {
        status: ScheduledWorkerStatus.COMPLETED,
        message: `Completed at ${Time.now().toLocaleDateTimeString()} (runtime ${duration}) - TDH Block: ${
          tdhResult.block
        }`,
        ...(policy.chainSnapshotHeight !== undefined && {
          action: `6529 Chain Snapshot Used: Block ${policy.chainSnapshotHeight.toLocaleString("en-US")}`,
        }),
      },
    });
  }

  private async deferUntilRequiredCheckpointsAreReady(
    block: number,
  ): Promise<boolean> {
    if (!(await isNativeDelegationIndexReady(this.getDb()))) {
      deferWorkerStart(
        parentPort,
        "Waiting for native delegation timestamp/scope replay to complete",
      );
      return true;
    }
    const [latestTransactionsBlock, latestNFTDBlock] = await Promise.all([
      getLatestTransactionsBlock(this.getDb().manager),
      getLatestNFTDBlock(this.getDb()),
    ]);
    if (latestNFTDBlock > NFT_DELEGATION_FREEZE_BLOCK) {
      deferWorkerStart(
        parentPort,
        "Waiting for Ethereum delegation freeze repair; previous TDH is preserved",
      );
      return true;
    }
    const waitingMessage = getTdhCheckpointWaitingMessage(
      block,
      latestTransactionsBlock,
      latestNFTDBlock,
    );
    if (waitingMessage) {
      deferWorkerStart(parentPort, waitingMessage);
      return true;
    }
    return false;
  }

  async validateBlock(block: number) {
    const latestTransactionsBlock = await getLatestTransactionsBlock(
      this.getDb().manager,
    );

    if (block > latestTransactionsBlock) {
      throw new Error(
        `Not Synced: Latest Transactions Block: ${latestTransactionsBlock} | TDH Block: ${block}`,
      );
    }

    const latestNFTDBlock = await getLatestNFTDBlock(this.getDb());

    if (
      Math.min(block, NFT_DELEGATION_FREEZE_BLOCK) > latestNFTDBlock ||
      latestNFTDBlock > NFT_DELEGATION_FREEZE_BLOCK
    ) {
      throw new Error(
        `Not Synced: Latest NFT Delegations Block: ${latestNFTDBlock} | TDH Block: ${block}`,
      );
    }

    logInfo(
      parentPort,
      "Latest block validated",
      "Latest Transactions Block:",
      latestTransactionsBlock,
      "TDH Block:",
      block,
    );

    await this.validateNFTs();
  }

  async validateNFTs() {
    const contracts: Contract[] = [
      {
        name: "The Memes",
        address: MEMES_CONTRACT,
        abi: MEMES_ABI,
        type: ContractType.ERC1155,
      },
      {
        name: "6529 Gradient",
        address: GRADIENT_CONTRACT,
        abi: GRADIENT_ABI,
        type: ContractType.ERC721,
      },
      {
        name: "Nextgen",
        address: NEXTGEN_CONTRACT,
        abi: NEXTGEN_ABI,
        type: ContractType.ERC721,
      },
    ];

    for (const contract of contracts) {
      const maxNft: { maxId: number } | undefined = await this.getDb()
        .getRepository(NFT)
        .createQueryBuilder("nft")
        .where("nft.contract = :contractAddress", {
          contractAddress: contract.address,
        })
        .select("MAX(nft.id)", "maxId")
        .getRawOne();

      if (!maxNft?.maxId) {
        throw new Error(`No NFTs found for contract ${contract}`);
      }

      const ethersContract = new ethers.Contract(
        contract.address,
        contract.abi,
        this.getProvider(),
      );

      const nextId = maxNft.maxId + 1;
      const uri = await getTokenUri(contract.type, ethersContract, nextId);

      if (uri && uri != nextId) {
        throw new Error(
          `Missing NFT: ${contract.name} #${nextId} - Sync to latest NFTs`,
        );
      }
      logInfo(parentPort, `NFT ${contract.name} #${nextId} validated`, uri);
    }

    logInfo(parentPort, "NFTs validated");
  }

  async updateTDH(
    block: number,
    lastTDHCalc: Date,
    policy: ConsolidationPolicy,
  ) {
    logInfo(parentPort, "Time", lastTDHCalc.toLocaleString());
    logInfo(parentPort, "Selected TDH block", block);
    sendStatusUpdate(parentPort, {
      update: {
        status: ScheduledWorkerStatus.RUNNING,
        message: `Time: ${lastTDHCalc.toLocaleString()} - TDH Block: ${block}`,
        action: "Calculating TDH",
      },
    });

    const blockTimestamp = await getBlockTimestamp(
      parentPort,
      this.getProvider(),
      NAMESPACE,
      block,
    );

    const tdhResult = await calculateTDH(
      this.getDb(),
      block,
      lastTDHCalc,
      blockTimestamp,
      policy,
    );

    return tdhResult;
  }
}

new TDHWorker(
  data.rpcUrl,
  data.dbParams,
  data.blockRange,
  data.maxConcurrentRequests,
);
