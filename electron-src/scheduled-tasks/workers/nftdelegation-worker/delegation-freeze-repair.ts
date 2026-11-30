import { ethers } from "ethers";
import { MoreThan, type DataSource } from "typeorm";
import { DELEGATIONS_IFACE } from "../../../../shared/abis/delegations";
import { MEMES_CONTRACT } from "../../../../shared/abis/memes";
import {
  DELEGATION_ALL_ADDRESS,
  DELEGATION_CONTRACT,
  USE_CASE_CONSOLIDATION,
  USE_CASE_PRIMARY_ADDRESS,
} from "../../../../electron-constants";
import {
  Consolidation,
  type ConsolidationEvent,
  EventType,
  NativeDelegationRegistration,
  NFTDelegationRecoveryPoint,
  NFTDelegationReplayBlock,
  ReplayConsolidation,
  ReplayDelegation,
  ReplayNativeDelegationRegistration,
} from "../../../db/entities/IDelegation";
import { planConsolidationEvent } from "./consolidation-row-plan";
import { mapDelegationLogs } from "./delegation-logs";
import {
  MAX_STORABLE_DELEGATION_TOKEN_ID,
  writeDelegations,
} from "./delegation-row";
import {
  type DelegationStateReader,
  toExpirySeconds,
} from "./delegation-registration-expiry";
import {
  retryReplayTransaction,
  type DatabaseWaitUpdate,
} from "./replay-transaction";

type Provider = Pick<ethers.JsonRpcProvider, "getBlock" | "getLogs" | "send">;
type Key = Pick<
  NativeDelegationRegistration,
  "from_address" | "to_address" | "collection" | "use_case"
>;
type Registration = Omit<NativeDelegationRegistration, "expiry"> & {
  expiry: number;
};
type Pair = [string, string];
type PairRepair = { pair: Pair; emptyAt: number; row: Consolidation | null };
const CONSOLIDATION_COLLECTIONS = [MEMES_CONTRACT, DELEGATION_ALL_ADDRESS];
const EVENT_TOPICS = [
  "RegisterDelegation",
  "RegisterDelegationUsingSubDelegation",
  "RevokeDelegation",
  "RevokeDelegationUsingSubDelegation",
].map((name) => DELEGATIONS_IFACE.getEvent(name)!.topicHash);

/** Read-only planning. Only the contract suffix this installation applied is scanned. */
export async function repairStagedDelegationsAtFreeze(
  db: DataSource,
  provider: Provider,
  reader: DelegationStateReader,
  start: NFTDelegationReplayBlock,
  freeze: number,
  blockRange: number,
  onDatabaseWait?: DatabaseWaitUpdate,
) {
  if (
    !Number.isSafeInteger(blockRange) ||
    blockRange < 1 ||
    start.block <= freeze
  )
    throw new Error("Invalid delegation freeze repair range");
  const readBlock = async (height: number) => {
    const block = await provider.getBlock(height);
    if (block?.number !== height || !block.hash)
      throw new Error("Missing Ethereum block during delegation freeze repair");
    return block;
  };
  const [anchor, tip] = await Promise.all([
    readBlock(freeze),
    readBlock(start.block),
  ]);
  if (!start.block_hash || tip.hash !== start.block_hash)
    throw new Error("Delegation repair checkpoint does not match Ethereum");

  const keys = new Map<string, Key>();
  const pairs = new Map<string, Pair>();
  for (let from = freeze + 1; from <= start.block; from += blockRange) {
    const logs = await provider.getLogs({
      address: DELEGATION_CONTRACT.contract,
      fromBlock: from,
      toBlock: Math.min(from + blockRange - 1, start.block),
      topics: [EVENT_TOPICS],
    });
    for (const log of logs) {
      const event = DELEGATIONS_IFACE.parseLog(log);
      if (!event) throw new Error("Unable to decode a delegation repair log");
      const sender = String(
        event.args.delegator ?? event.args.from,
      ).toLowerCase();
      const receiver = String(event.args.delegationAddress).toLowerCase();
      const collection = String(event.args.collectionAddress).toLowerCase();
      const useCase = Number(event.args.useCase);
      if (sender === receiver && useCase !== USE_CASE_PRIMARY_ADDRESS) continue;
      if (useCase === USE_CASE_CONSOLIDATION) {
        if (CONSOLIDATION_COLLECTIONS.includes(collection)) {
          const pair = [sender, receiver].sort() as Pair;
          pairs.set(pair.join(":"), pair);
        }
      } else {
        keys.set([sender, receiver, collection, useCase].join(":"), {
          from_address: sender,
          to_address: receiver,
          collection,
          use_case: useCase,
        });
      }
    }
  }

  const byTimestamp = new Map<number, Promise<number>>();
  const findRegistrationBlock = (timestamp: number) => {
    const existing = byTimestamp.get(timestamp);
    if (existing) return existing;
    const lookup = (async () => {
      // NFTDelegation was deployed after the Merge. Each canonical execution
      // block has its slot's unique timestamp.
      let lo = DELEGATION_CONTRACT.deploy_block;
      let hi = freeze;
      while (lo <= hi) {
        const mid = Math.floor((lo + hi) / 2);
        const block = await readBlock(mid);
        if (block.timestamp === timestamp) return mid;
        if (block.timestamp < timestamp) lo = mid + 1;
        else hi = mid - 1;
      }
      throw new Error("Missing registration block at the delegation freeze");
    })();
    byTimestamp.set(timestamp, lookup);
    return lookup;
  };
  const restore = async (key: Key): Promise<Registration[]> => {
    const query = {
      block: freeze,
      delegator: key.from_address,
      collection: key.collection,
      useCase: key.use_case,
    };
    const delegates = await reader.readDelegates(query);
    const count = delegates.filter(
      (d) => d.toLowerCase() === key.to_address,
    ).length;
    const entries = new Map<
      number,
      { expiry: number; allTokens: boolean; tokenId: bigint }[]
    >();
    for (let index = 0; index < count; index++) {
      const entry = await reader.readEntry(query, key.to_address, index);
      const timestamp = Number(entry.registeredAt);
      if (
        entry.delegator.toLowerCase() !== key.from_address ||
        entry.delegate.toLowerCase() !== key.to_address ||
        !Number.isSafeInteger(timestamp) ||
        timestamp <= 0 ||
        timestamp > anchor.timestamp
      )
        throw new Error("Invalid historical delegation registration");
      const atTime = entries.get(timestamp) ?? [];
      atTime.push({
        expiry: toExpirySeconds(entry.expiry),
        allTokens: entry.allTokens,
        tokenId: entry.tokenId,
      });
      entries.set(timestamp, atTime);
    }
    const rows: Registration[] = [];
    for (const [timestamp, atTime] of entries) {
      const block = await findRegistrationBlock(timestamp);
      const logs = await provider.getLogs({
        address: DELEGATION_CONTRACT.contract,
        fromBlock: block,
        toBlock: block,
        topics: [
          EVENT_TOPICS,
          ethers.zeroPadValue(key.from_address, 32),
          ethers.zeroPadValue(key.collection, 32),
          ethers.zeroPadValue(key.to_address, 32),
        ],
      });
      // Revocation removes all earlier slots, including registrations earlier
      // in this block. Repeated registrations may have identical token scope.
      const ordered = logs.slice().sort((a, b) => a.index - b.index);
      let lastRevoke = -1;
      ordered.forEach((log, index) => {
        const event = DELEGATIONS_IFACE.parseLog(log);
        if (
          event?.name.startsWith("Revoke") &&
          Number(event.args.useCase) === key.use_case
        )
          lastRevoke = index;
      });
      const mapped = await mapDelegationLogs(
        ordered.slice(lastRevoke + 1),
        async () => timestamp,
        () => {},
      );
      const matching = mapped.registrationLogs.filter(
        (log) => log.useCase === key.use_case,
      );
      if (matching.length !== atTime.length)
        throw new Error("Delegation slots do not match historical logs");
      atTime.forEach((entry, i) => {
        const log = matching[i];
        if (log.allTokens !== entry.allTokens || log.tokenId !== entry.tokenId)
          throw new Error(
            "Delegation token scope does not match historical logs",
          );
        rows.push({
          ...key,
          block,
          log_index: log.logIndex,
          registered_at: timestamp,
          all_tokens: entry.allTokens,
          token_id: entry.tokenId.toString(),
          expiry: entry.expiry,
        });
      });
    }
    return rows.sort((a, b) => a.block - b.block || a.log_index - b.log_index);
  };

  const registrations = new Map<Key, Registration[]>();
  for (const key of keys.values()) registrations.set(key, await restore(key));
  const consolidations = new Map<string, PairRepair>();
  for (const [key, pair] of pairs) {
    const [a, b] = pair;
    // The two collections share one Classic pair row. Replaying only the
    // slots still active at the freeze would miss a revoke on the other scope.
    // Find a block with no active slots in either scope, then replay the pair.
    let emptyAt = freeze;
    while (emptyAt >= DELEGATION_CONTRACT.deploy_block) {
      const registeredAt = await Promise.all(
        CONSOLIDATION_COLLECTIONS.flatMap((collection) =>
          [
            [a, b],
            [b, a],
          ].map(async ([delegator, delegate]) => {
            const query = {
              block: emptyAt,
              delegator,
              collection,
              useCase: USE_CASE_CONSOLIDATION,
            };
            const delegates = await reader.readDelegates(query);
            if (!delegates.some((wallet) => wallet.toLowerCase() === delegate))
              return null;
            const entry = await reader.readEntry(query, delegate, 0);
            if (
              entry.delegator.toLowerCase() !== delegator ||
              entry.delegate.toLowerCase() !== delegate
            )
              throw new Error(
                "Historical consolidation slot does not match its wallet pair",
              );
            return Number(entry.registeredAt);
          }),
        ),
      );
      const active = registeredAt.filter(
        (value): value is number => value !== null,
      );
      if (!active.length) break;
      const firstBlock = await findRegistrationBlock(Math.min(...active));
      if (firstBlock > emptyAt)
        throw new Error("Invalid historical consolidation timestamp");
      emptyAt = firstBlock - 1;
    }
    consolidations.set(key, { pair, emptyAt, row: null });
  }
  await replayAffectedPairs(
    provider,
    [...consolidations.values()],
    freeze,
    blockRange,
    async (height) => (await readBlock(height)).timestamp,
  );
  // eth_getBlockByNumber through send bypasses ethers' getBlock cache.
  const [currentAnchor, currentTip] = await Promise.all(
    [freeze, start.block].map((height) =>
      provider.send("eth_getBlockByNumber", [ethers.toQuantity(height), false]),
    ),
  );
  if (currentAnchor?.hash !== anchor.hash || currentTip?.hash !== tip.hash)
    throw new Error("Ethereum changed during delegation freeze repair");

  await retryReplayTransaction(db, onDatabaseWait, async (manager) => {
    const checkpoint = await manager
      .getRepository(NFTDelegationReplayBlock)
      .findOneByOrFail({ id: 1 });
    if (
      checkpoint.block !== start.block ||
      checkpoint.block_hash !== start.block_hash
    )
      throw new Error("Delegation checkpoint moved during freeze repair");
    const ledger = manager.getRepository(ReplayNativeDelegationRegistration);
    const projection = manager.getRepository(ReplayDelegation);
    for (const [key, rows] of registrations) {
      await ledger.delete(key);
      await projection.delete(key);
      if (rows.length) await ledger.save(rows, { chunk: 500 });
      await writeDelegations(
        projection,
        undefined,
        rows
          .filter((r) => BigInt(r.token_id) <= MAX_STORABLE_DELEGATION_TOKEN_ID)
          .map((r) => ({
            block: r.block,
            wallet1: r.from_address,
            wallet2: r.to_address,
            type: EventType.REGISTER,
            collection: r.collection,
            use_case: r.use_case,
            all_tokens: r.all_tokens,
            token_id: Number(r.token_id),
            expiry: r.expiry,
          })),
        [],
      );
    }
    const pairsRepo = manager.getRepository(ReplayConsolidation);
    for (const {
      pair: [a, b],
      row,
    } of consolidations.values()) {
      await pairsRepo.delete([
        { wallet1: a, wallet2: b },
        { wallet1: b, wallet2: a },
      ]);
      if (row) await pairsRepo.save(row);
    }
    await manager.getRepository(NFTDelegationReplayBlock).update(
      { id: 1 },
      {
        block: freeze,
        block_hash: anchor.hash,
        timestamp: anchor.timestamp,
        consolidations_changed:
          checkpoint.consolidations_changed || consolidations.size > 0,
      },
    );
    await manager
      .getRepository(NFTDelegationRecoveryPoint)
      .delete({ block: MoreThan(freeze) });
  });
}

/** Share historical windows across affected pairs, retaining event order per pair. */
async function replayAffectedPairs(
  provider: Provider,
  repairs: PairRepair[],
  freeze: number,
  blockRange: number,
  blockTimestamp: (height: number) => Promise<number>,
) {
  const ordered = repairs
    .filter((repair) => repair.emptyAt < freeze)
    .sort((a, b) => a.emptyAt - b.emptyAt);
  const collectionTopics = CONSOLIDATION_COLLECTIONS.map((collection) =>
    ethers.zeroPadValue(collection, 32),
  );
  // Bound the address filter size. Pairs with nearby anchors share a scan.
  for (let offset = 0; offset < ordered.length; offset += 16) {
    const batch = ordered.slice(offset, offset + 16);
    const pairByKey = new Map(
      batch.map((repair) => [repair.pair.join(":"), repair]),
    );
    const repairFor = (event: ConsolidationEvent) =>
      pairByKey.get([event.wallet1, event.wallet2].sort().join(":"));
    const ranges = [];
    for (let from = batch[0].emptyAt + 1; from <= freeze; from += blockRange)
      ranges.push({ from, to: Math.min(from + blockRange - 1, freeze) });
    // Fetch up to four windows concurrently and apply each set in chain order.
    for (
      let windowOffset = 0;
      windowOffset < ranges.length;
      windowOffset += 4
    ) {
      const windows = await Promise.all(
        ranges
          .slice(windowOffset, windowOffset + 4)
          .map(async ({ from, to }) => {
            const wallets = batch
              .filter((repair) => repair.emptyAt < to)
              .flatMap((repair) => repair.pair);
            if (!wallets.length) return [];
            const topics = [...new Set(wallets)].map((wallet) =>
              ethers.zeroPadValue(wallet, 32),
            );
            return provider.getLogs({
              address: DELEGATION_CONTRACT.contract,
              fromBlock: from,
              toBlock: to,
              topics: [EVENT_TOPICS, topics, collectionTopics, topics],
            });
          }),
      );
      // The mapper orders all returned logs by block number and log index.
      // Promise.all preserves the range order even when requests finish out of order.
      const { consolidations: events } = await mapDelegationLogs(
        windows.flat(),
        blockTimestamp,
        () => {},
        (event) => {
          const repair = repairFor(event);
          return repair !== undefined && event.block > repair.emptyAt;
        },
      );
      for (const event of events) {
        const repair = repairFor(event)!;
        const row = repair.row;
        const plan = planConsolidationEvent(
          event,
          row?.wallet1 === event.wallet1 ? row : null,
          row?.wallet2 === event.wallet1 ? row : null,
        );
        repair.row = plan.save[0] ?? (plan.remove.length ? null : row);
      }
    }
  }
}
