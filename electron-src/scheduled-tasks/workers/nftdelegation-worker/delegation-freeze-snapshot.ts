import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type {
  DataSource,
  EntityManager,
  ObjectLiteral,
  Repository,
} from "typeorm";
import type { QueryDeepPartialEntity } from "typeorm/query-builder/QueryPartialEntity";
import {
  DELEGATION_CONTRACT,
  NATIVE_DELEGATION_INDEX_VERSION,
  NFT_DELEGATION_FREEZE_BLOCK,
} from "../../../../electron-constants";
import {
  NFTDelegationBlock,
  NFTDelegationRecoveryPoint,
  NFTDelegationReplayBlock,
  ReplayConsolidation,
  ReplayDelegation,
  ReplayNativeDelegationRegistration,
} from "../../../db/entities/IDelegation";
import {
  clearStagedDelegationReplay,
  publishNativeDelegationReplay,
} from "./nftdelegation-worker.db";
import {
  retryReplayTransaction,
  type DatabaseWaitUpdate,
} from "./replay-transaction";

const snapshotFile = "nftdelegation-ethereum-26517182.json.gz";
const snapshotHash =
  "49d859e34ecdd2b43924d4a7cbb4700314b7576aab3f57ed13c8a6088373a8ea";
const freezeHash =
  "0xec5cead25cdcdf79c35f98abd8d34fcec0b1f0d1f5c6eeadcd917c57f9afaf0f";

interface FreezeSnapshot {
  format: number;
  chainId: number;
  contract: string;
  block: number;
  blockHash: string;
  blockTimestamp: number;
  indexVersion: number;
  consolidations: Omit<ReplayConsolidation, "created_at">[];
  delegations: Omit<ReplayDelegation, "created_at">[];
  registrations: ReplayNativeDelegationRegistration[];
}

async function loadSnapshot(file: string): Promise<FreezeSnapshot> {
  const compressed = await readFile(file);
  if (createHash("sha256").update(compressed).digest("hex") !== snapshotHash) {
    throw new Error("Bundled NFTDelegation snapshot checksum mismatch");
  }
  const snapshot = JSON.parse(
    gunzipSync(compressed, { maxOutputLength: 1_266_871 }).toString("utf8"),
  ) as FreezeSnapshot;
  if (
    snapshot.format !== 1 ||
    snapshot.chainId !== DELEGATION_CONTRACT.chain_id ||
    snapshot.contract !== DELEGATION_CONTRACT.contract.toLowerCase() ||
    snapshot.block !== NFT_DELEGATION_FREEZE_BLOCK ||
    snapshot.blockHash !== freezeHash ||
    snapshot.blockTimestamp !== 1_795_910_399 ||
    snapshot.indexVersion !== NATIVE_DELEGATION_INDEX_VERSION
  ) {
    throw new Error(
      "Bundled NFTDelegation snapshot does not match the freeze checkpoint",
    );
  }
  return snapshot;
}

async function isFrozen(manager: EntityManager): Promise<boolean> {
  const live = await manager.getRepository(NFTDelegationBlock).existsBy({
    id: 1,
    block: NFT_DELEGATION_FREEZE_BLOCK,
    block_hash: freezeHash,
    index_version: NATIVE_DELEGATION_INDEX_VERSION,
  });
  return (
    live &&
    !(await manager.getRepository(NFTDelegationReplayBlock).existsBy({ id: 1 }))
  );
}

async function insertRows<T extends ObjectLiteral>(
  repository: Repository<T>,
  rows: QueryDeepPartialEntity<T>[],
) {
  // Keep bindings below SQLite's parameter limit, including on older builds.
  const batchSize = 80;
  for (let offset = 0; offset < rows.length; offset += batchSize) {
    await repository.insert(rows.slice(offset, offset + batchSize));
  }
}

/** Restore the bundled state without requiring historical Ethereum RPC reads. */
export async function restoreFrozenDelegationSnapshot(
  db: DataSource,
  reportImport?: DatabaseWaitUpdate,
  file = resolve(__dirname, "../../../assets", snapshotFile),
): Promise<boolean> {
  if (await isFrozen(db.manager)) return false;

  reportImport?.(false);
  const snapshot = await loadSnapshot(file);
  return retryReplayTransaction(db, reportImport, async (manager) => {
    if (await isFrozen(manager)) return false;

    await clearStagedDelegationReplay(manager);
    await insertRows(
      manager.getRepository(ReplayConsolidation),
      snapshot.consolidations,
    );
    await insertRows(
      manager.getRepository(ReplayDelegation),
      snapshot.delegations,
    );
    await insertRows(
      manager.getRepository(ReplayNativeDelegationRegistration),
      snapshot.registrations,
    );
    await manager.getRepository(NFTDelegationReplayBlock).insert({
      id: 1,
      block: snapshot.block,
      block_hash: snapshot.blockHash,
      timestamp: snapshot.blockTimestamp,
      index_version: snapshot.indexVersion,
      upgrade: true,
    });
    await publishNativeDelegationReplay(manager, snapshot.block);
    await manager.getRepository(NFTDelegationRecoveryPoint).clear();
    return true;
  });
}
