import "reflect-metadata";
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DataSource } from "typeorm";
import type { ethers } from "ethers";
import { DELEGATIONS_IFACE } from "../../../../shared/abis/delegations";
import { MEMES_CONTRACT } from "../../../../shared/abis/memes";
import {
  Consolidation,
  Delegation,
  EventType,
  NFTDelegationBlock,
  NFTDelegationReplayBlock,
  ReplayConsolidation,
  ReplayDelegation,
  NativeDelegationRegistration,
  ReplayNativeDelegationRegistration,
  NFTDelegationRecoveryPoint,
} from "../../../db/entities/IDelegation";
import { TransactionBlock } from "../../../db/entities/ITransaction";
import {
  completeTdhConsolidations,
  getPendingPartialTdhConsolidations,
  getPendingTdhConsolidations,
  needsTdhRecalculation,
} from "../../../db/tdh-recalculation";
import { ConsolidatedTDH } from "../../../db/entities/ITDH";
import {
  completeNativeDelegationReplay,
  getLatestNFTDBlock,
  isNativeDelegationIndexReady,
  persistNftDelegations,
  resetNativeDelegationReplay,
} from "./nftdelegation-worker.db";
import {
  expandAffectedConsolidationWallets,
  retrieveWalletConsolidations,
} from "../tdh-worker/tdh-worker.db";
import { NativeDelegationScan } from "./delegation-logs";
import {
  getPendingDelegationGroups,
  getStagedDelegationRegistrations,
  persistReconciledDelegationGroup,
  prepareNativeDelegationReplay,
} from "./staged-delegation-sync.db";
import { syncNativeDelegations as syncWithConfirmations } from "./delegation-sync";
import {
  captureDelegationRecoveryPoint,
  recoverDelegationCheckpoint,
} from "./delegation-recovery";
// Historical fixtures model a fixed chain tip; confirmation lag has dedicated
// coverage below using the production default rather than shifting every clock.
const syncNativeDelegations = (
  ...args: Parameters<typeof syncWithConfirmations>
) =>
  syncWithConfirmations(args[0], args[1], args[2], args[3], args[4], args[5], {
    confirmationDepth: 0,
  });
import { DelegationStateReader } from "./delegation-registration-expiry";
import { retryReplayTransaction } from "./replay-transaction";
import { repairStagedDelegationsAtFreeze } from "./delegation-freeze-repair";
import { restoreFrozenDelegationSnapshot } from "./delegation-freeze-snapshot";
import {
  DELEGATION_ALL_ADDRESS,
  DELEGATION_CONTRACT,
  NATIVE_DELEGATION_INDEX_VERSION,
  NFT_DELEGATION_FREEZE_BLOCK,
} from "../../../../electron-constants";

async function resolveFixtureGroups(db: DataSource, block: number) {
  for (const group of await getPendingDelegationGroups(db)) {
    const registrations = await getStagedDelegationRegistrations(db, group);
    await persistReconciledDelegationGroup(
      db,
      block,
      registrations.map((r) => ({ ...r, expiry: 1234 })),
    );
  }
}
async function completeFixtureReplay(db: DataSource, block: number) {
  const checkpoint = await db
    .getRepository(NFTDelegationReplayBlock)
    .findOneByOrFail({ id: 1 });
  if (checkpoint.block === block) await resolveFixtureGroups(db, block);
  await completeNativeDelegationReplay(db, block);
}

// Exercise real TypeORM repositories and SQLite transactions without rebuilding
// the app's better-sqlite3 binary (which is compiled for Electron's Node ABI).
interface Statement {
  columns(): unknown[];
  all(...parameters: unknown[]): unknown[];
  run(...parameters: unknown[]): { changes: number; lastInsertRowid: number };
}
const { DatabaseSync } = require("node:sqlite") as {
  DatabaseSync: new (path: string) => {
    prepare(sql: string): Statement;
    close(): void;
  };
};
class FixtureDriver {
  private database;
  constructor(path = ":memory:") {
    this.database = new DatabaseSync(path);
  }
  prepare(sql: string) {
    const statement = this.database.prepare(sql);
    return {
      reader: statement.columns().length > 0,
      all: (...args: unknown[]) =>
        statement.all(...args).map((row) => ({ ...(row as object) })),
      run: (...args: unknown[]) => statement.run(...args),
    };
  }
  pragma(sql: string) {
    return this.database.prepare(`PRAGMA ${sql}`).all();
  }
  close() {
    this.database.close();
  }
}
const scan = (
  wallet1 = "a",
  wallet2 = "b",
  timestamp = 1792022400,
): NativeDelegationScan => ({
  consolidations: [
    { wallet1, wallet2, block: 100, timestamp, type: EventType.REGISTER },
  ],
  registrations: [
    {
      wallet1,
      wallet2,
      block: 100,
      type: EventType.REGISTER,
      collection: "memes",
      use_case: 2,
      all_tokens: false,
      token_id: 0,
      expiry: 1234,
    },
  ],
  revocations: [],
  registrationLogs: [
    {
      block: 100,
      logIndex: wallet1 === "b" ? 1 : 0,
      delegator: wallet1,
      delegate: wallet2,
      collection: "memes",
      useCase: 2,
      allTokens: false,
      tokenId: BigInt(0),
      timestamp,
    },
  ],
});

const frozenSnapshotFile = join(
  __dirname,
  "../../../../config/nftdelegation-ethereum-26517182.json.gz",
);

describe("native delegation persistence and resumable atomic replay", () => {
  let db: DataSource;
  let temporaryDirectory: string | undefined;
  beforeEach(async () => {
    db = new DataSource({
      type: "better-sqlite3",
      database: ":memory:",
      driver: FixtureDriver,
      synchronize: true,
      // Start with pre-upgrade tables: schema sync must preserve the legacy
      // pair/checkpoint while adding nullable times and a default-zero version.
      prepareDatabase: (connection: FixtureDriver) => {
        connection
          .prepare(
            "CREATE TABLE consolidations (created_at datetime NOT NULL DEFAULT (datetime('now')), block integer NOT NULL, wallet1 varchar(50) NOT NULL, wallet2 varchar(50) NOT NULL, confirmed boolean NOT NULL DEFAULT (0), PRIMARY KEY(wallet1, wallet2))",
          )
          .run();
        connection
          .prepare(
            "INSERT INTO consolidations (block, wallet1, wallet2, confirmed) VALUES (10, 'old', 'legacy', 1)",
          )
          .run();
        connection
          .prepare(
            "CREATE TABLE nft_delegation_blocks (id integer PRIMARY KEY NOT NULL, block integer NOT NULL, timestamp bigint NOT NULL)",
          )
          .run();
        connection
          .prepare("INSERT INTO nft_delegation_blocks VALUES (1, 10, 10)")
          .run();
      },
      entities: [
        NFTDelegationRecoveryPoint,
        Consolidation,
        Delegation,
        NFTDelegationBlock,
        ReplayConsolidation,
        ReplayDelegation,
        NativeDelegationRegistration,
        ReplayNativeDelegationRegistration,
        NFTDelegationReplayBlock,
        NativeDelegationRegistration,
        ReplayNativeDelegationRegistration,
        TransactionBlock,
        ConsolidatedTDH,
      ],
    });
    await db.initialize();
    await db
      .getRepository(TransactionBlock)
      .save({ id: 1, block: 100, timestamp: 1000 });
  });
  afterEach(async () => {
    if (db?.isInitialized) await db.destroy();
    if (temporaryDirectory) {
      rmSync(temporaryDirectory, { recursive: true, force: true });
      temporaryDirectory = undefined;
    }
  });

  it("publishes the bundled freeze over post-freeze state and skips a verified second run", async () => {
    const laterBlock = NFT_DELEGATION_FREEZE_BLOCK + 100;
    await db.getRepository(NFTDelegationBlock).update(1, {
      block: laterBlock,
      block_hash: "old-checkpoint",
      index_version: NATIVE_DELEGATION_INDEX_VERSION,
    });
    await prepareNativeDelegationReplay(db);
    await db.getRepository(NFTDelegationRecoveryPoint).insert({
      block: laterBlock,
      block_hash: "old-checkpoint",
      state: "{}",
    });

    assert.equal(
      await restoreFrozenDelegationSnapshot(db, undefined, frozenSnapshotFile),
      true,
    );
    const frozen = await db
      .getRepository(NFTDelegationBlock)
      .findOneByOrFail({ id: 1 });
    assert.equal(frozen.block, NFT_DELEGATION_FREEZE_BLOCK);
    assert.equal(
      frozen.block_hash,
      "0xec5cead25cdcdf79c35f98abd8d34fcec0b1f0d1f5c6eeadcd917c57f9afaf0f",
    );
    assert.equal(frozen.index_version, NATIVE_DELEGATION_INDEX_VERSION);
    assert.equal(await db.getRepository(Consolidation).count(), 1458);
    assert.equal(await db.getRepository(Delegation).count(), 1683);
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      1684,
    );
    assert.equal(
      await db.getRepository(Consolidation).existsBy({ wallet1: "old" }),
      false,
    );
    assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    assert.equal(await db.getRepository(NFTDelegationRecoveryPoint).count(), 0);
    const transactionBlock = db.getRepository(TransactionBlock);
    assert.equal(
      (await transactionBlock.findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      true,
    );

    await transactionBlock.update(1, { tdh_needs_recalculation: false });
    assert.equal(
      await restoreFrozenDelegationSnapshot(db, undefined, "unused.gz"),
      false,
    );
    assert.equal(
      (await transactionBlock.findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      false,
    );
  });

  it("leaves queued consolidations for full TDH after restoring the snapshot", async () => {
    await persistNftDelegations(db, 100, 2000, scan());
    const pending = await getPendingTdhConsolidations(db.manager);
    assert.deepEqual(pending?.wallets, ["a", "b"]);
    assert.deepEqual(
      await getPendingPartialTdhConsolidations(db.manager),
      pending,
    );

    await restoreFrozenDelegationSnapshot(db, undefined, frozenSnapshotFile);
    assert.equal(
      await restoreFrozenDelegationSnapshot(db, undefined, "unused.gz"),
      false,
    );
    assert.equal(await getPendingPartialTdhConsolidations(db.manager), null);
    assert.deepEqual(await getPendingTdhConsolidations(db.manager), pending);

    const transactionBlock = db.getRepository(TransactionBlock);
    await transactionBlock.update(1, {
      tdh_needs_recalculation: false,
      tdh_run_incomplete: true,
    });
    assert.equal(await getPendingPartialTdhConsolidations(db.manager), null);
    await transactionBlock.update(1, { tdh_run_incomplete: false });
    assert.deepEqual(
      await getPendingPartialTdhConsolidations(db.manager),
      pending,
    );
  });

  it("rejects corrupted snapshot bytes and preserves the existing delegation checkpoint", async () => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), "classic-invalid-freeze-"));
    const file = join(temporaryDirectory, "snapshot.gz");
    writeFileSync(file, "corrupted snapshot");

    await assert.rejects(
      restoreFrozenDelegationSnapshot(db, undefined, file),
      /checksum mismatch/,
    );
    assert.equal(
      (await db.getRepository(NFTDelegationBlock).findOneByOrFail({ id: 1 }))
        .block,
      10,
    );
    assert.equal(
      await db.getRepository(Consolidation).existsBy({ wallet1: "old" }),
      true,
    );
  });

  it("rolls back the snapshot import if publishing its checkpoint fails", async () => {
    await prepareNativeDelegationReplay(db);
    const replay = await db
      .getRepository(NFTDelegationReplayBlock)
      .findOneByOrFail({ id: 1 });
    await db.query(`CREATE TRIGGER reject_freeze BEFORE UPDATE ON nft_delegation_blocks
      WHEN NEW.block = ${NFT_DELEGATION_FREEZE_BLOCK}
      BEGIN SELECT RAISE(ABORT, 'test checkpoint failure'); END`);

    await assert.rejects(
      restoreFrozenDelegationSnapshot(db, undefined, frozenSnapshotFile),
      /test checkpoint failure/,
    );
    assert.equal(
      (await db.getRepository(NFTDelegationBlock).findOneByOrFail({ id: 1 }))
        .block,
      10,
    );
    assert.deepEqual(
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      replay,
    );
    assert.equal(
      await db.getRepository(Consolidation).existsBy({ wallet1: "old" }),
      true,
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      0,
    );
    assert.equal(
      (await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      false,
    );
  });

  it("repairs a later checkpoint with shared historical windows and shuffled logs", async () => {
    const [a, b, c, d, e, f] = ["11", "22", "33", "44", "55", "66"].map(
      (byte) => "0x" + byte.repeat(20),
    );
    const old = DELEGATION_CONTRACT.deploy_block + 1;
    const freeze = old + 4;
    const tip = freeze + 4;
    const timestamp = (block: number) => block * 12;
    const hash = (block: number) => "block-" + block;
    let logIndex = 0;
    const event = (
      name: string,
      blockNumber: number,
      from: string,
      to: string,
      useCase: number,
      collection = DELEGATION_ALL_ADDRESS,
    ) =>
      ({
        ...DELEGATIONS_IFACE.encodeEventLog(DELEGATIONS_IFACE.getEvent(name)!, [
          from,
          collection,
          to,
          useCase,
          ...(name.startsWith("Register") ? [true, 0] : []),
        ]),
        blockNumber,
        index: logIndex++,
      }) as unknown as ethers.Log;
    const logs = [
      event("RegisterDelegation", old, a, a, 997),
      event("RegisterDelegation", old, c, d, 999),
      event("RegisterDelegation", old, e, f, 999),
      event("RegisterDelegation", old + 1, d, c, 999),
      event("RegisterDelegation", old + 1, f, e, 999),
      event("RevokeDelegation", old + 2, c, d, 999),
      event("RegisterDelegation", old + 2, e, c, 999),
      event("RegisterDelegation", old + 3, c, d, 999, MEMES_CONTRACT),
      event("RegisterDelegation", freeze + 1, a, b, 999),
      event("RegisterDelegation", freeze + 2, b, a, 999),
      event("RevokeDelegation", freeze + 3, a, a, 997),
      event("RevokeDelegation", freeze + 3, c, d, 999, MEMES_CONTRACT),
      event("RevokeDelegation", tip, e, f, 999),
    ];
    const ranges: [number, number][] = [];
    let currentTipHash = hash(tip);
    const provider = {
      getBlockNumber: async () => tip + 5_000,
      send: async (method: string, params: unknown[]) => {
        assert.equal(method, "eth_getBlockByNumber");
        const block = Number(params[0]);
        return { hash: block === tip ? currentTipHash : hash(block) };
      },
      getBlock: async (block: number) =>
        ({
          number: block,
          timestamp: timestamp(block),
          hash: hash(block),
        }) as ethers.Block,
      getLogs: async (filter: ethers.Filter) => {
        const from = Number(filter.fromBlock);
        const to = Number(filter.toBlock);
        ranges.push([from, to]);
        return logs
          .slice()
          .reverse()
          .filter(
            (log) =>
              from <= log.blockNumber &&
              log.blockNumber <= to &&
              (filter.topics ?? []).every(
                (topic, i) =>
                  topic === null ||
                  (Array.isArray(topic)
                    ? topic.includes(log.topics[i])
                    : topic === log.topics[i]),
              ),
          );
      },
    };
    const slots = [
      {
        from: a,
        to: a,
        useCase: 997,
        first: old,
        last: freeze,
        collection: DELEGATION_ALL_ADDRESS,
      },
      {
        from: c,
        to: d,
        useCase: 999,
        first: old,
        last: old + 1,
        collection: DELEGATION_ALL_ADDRESS,
      },
      {
        from: d,
        to: c,
        useCase: 999,
        first: old + 1,
        last: freeze,
        collection: DELEGATION_ALL_ADDRESS,
      },
      {
        from: c,
        to: d,
        useCase: 999,
        first: old + 3,
        last: freeze,
        collection: MEMES_CONTRACT,
      },
      {
        from: e,
        to: f,
        useCase: 999,
        first: old,
        last: freeze,
        collection: DELEGATION_ALL_ADDRESS,
      },
      {
        from: f,
        to: e,
        useCase: 999,
        first: old + 1,
        last: freeze,
        collection: DELEGATION_ALL_ADDRESS,
      },
    ];
    const activeSlots = (
      query: Parameters<DelegationStateReader["readDelegates"]>[0],
    ) =>
      slots.filter(
        (slot) =>
          slot.from === query.delegator &&
          slot.useCase === query.useCase &&
          slot.collection === query.collection &&
          slot.first <= query.block &&
          query.block <= slot.last,
      );
    const reader: DelegationStateReader = {
      readDelegates: async (query) => activeSlots(query).map((slot) => slot.to),
      readEntry: async (query, delegate) => {
        const slot = activeSlots(query).find((entry) => entry.to === delegate);
        assert.ok(slot, "RPC can only read an active slot");
        return {
          delegator: slot.from,
          delegate: slot.to,
          allTokens: true,
          registeredAt: BigInt(timestamp(slot.first)),
          expiry: 123n,
          tokenId: 0n,
        };
      },
    };
    const live = db.getRepository(NFTDelegationBlock);
    await live.save({
      id: 1,
      block: tip,
      timestamp: timestamp(tip),
      block_hash: hash(tip),
      index_version: NATIVE_DELEGATION_INDEX_VERSION,
    });
    await db
      .getRepository(Consolidation)
      .save({ wallet1: a, wallet2: b, confirmed: true, block: freeze + 2 });
    const sync = (repairReader: DelegationStateReader) =>
      syncWithConfirmations(
        db,
        provider,
        reader,
        async () => assert.fail("must not scan beyond the freeze"),
        () => {},
        undefined,
        {
          freeze: {
            block: freeze,
            repair: (start) =>
              repairStagedDelegationsAtFreeze(
                db,
                provider,
                repairReader,
                start,
                freeze,
                2,
              ),
          },
        },
      );
    await assert.rejects(
      sync({
        ...reader,
        readEntry: async () => {
          throw new Error("historical state unavailable");
        },
      }),
      /historical state unavailable/,
    );
    assert.equal(await getLatestNFTDBlock(db), tip);
    assert.equal(
      await db.getRepository(Consolidation).countBy({ wallet1: a, wallet2: b }),
      1,
    );
    currentTipHash = "reorganized";
    await assert.rejects(
      sync(reader),
      /Ethereum changed during delegation freeze repair/,
    );
    assert.equal(await getLatestNFTDBlock(db), tip);
    currentTipHash = hash(tip);
    ranges.length = 0;
    assert.deepEqual(await sync(reader), { block: freeze, upgrade: false });
    assert.deepEqual(ranges, [
      [freeze + 1, freeze + 2],
      [freeze + 3, tip],
      [old, old],
      [old, old + 1],
      [old + 2, old + 3],
      [freeze, freeze],
    ]);
    assert.equal(await getLatestNFTDBlock(db), freeze);
    assert.equal(
      await db.getRepository(Consolidation).countBy({ wallet1: a, wallet2: b }),
      0,
    );
    const pairs = db.getRepository(Consolidation);
    assert.equal(
      (await pairs.findOneByOrFail({ wallet1: d, wallet2: c, confirmed: true }))
        .block,
      old + 3,
    );
    assert.equal(
      (await pairs.findOneByOrFail({ wallet1: e, wallet2: f, confirmed: true }))
        .block,
      old + 1,
    );
    assert.equal(await pairs.countBy({ wallet1: e, wallet2: c }), 0);
    const restored = await db
      .getRepository(NativeDelegationRegistration)
      .findOneByOrFail({ from_address: a, use_case: 997 });
    assert.equal(restored.block, old);
    assert.equal(restored.expiry, 123);
    assert.equal(
      await db
        .getRepository(Delegation)
        .countBy({ from_address: a, block: old }),
      1,
    );
    assert.deepEqual((await getPendingTdhConsolidations(db.manager))?.wallets, [
      a,
      b,
      c,
      d,
      e,
      f,
    ]);
    ranges.length = 0;
    await sync(reader);
    assert.deepEqual(ranges, []);
  });

  async function openCompetingConnection() {
    const options = db.options;
    if (options.type !== "better-sqlite3") {
      throw new Error("Lock fixture requires SQLite");
    }
    await db.destroy();
    temporaryDirectory = mkdtempSync(join(tmpdir(), "core-replay-lock-"));
    const path = join(temporaryDirectory, "fixture.sqlite");
    db = await new DataSource({ ...options, database: path }).initialize();
    await db.query("PRAGMA busy_timeout = 0");
    await db
      .getRepository(TransactionBlock)
      .save({ id: 1, block: 100, timestamp: 1000 });
    const competitor = new FixtureDriver(path);
    competitor.pragma("busy_timeout = 0");
    return competitor;
  }

  it("retries a real competing writer after rollback without rereading contract state", async () => {
    const competitor = await openCompetingConnection();
    try {
      await prepareNativeDelegationReplay(db);
      await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
      competitor.prepare("BEGIN IMMEDIATE").run();
      const waits: boolean[] = [];
      let reads = 0;
      const reader: DelegationStateReader = {
        readDelegates: async () => {
          reads++;
          return ["b"];
        },
        readEntry: async () => {
          reads++;
          return {
            delegator: "a",
            delegate: "b",
            registeredAt: BigInt(1792022400),
            expiry: BigInt(1234),
            allTokens: false,
            tokenId: BigInt(0),
          };
        },
      };
      await syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => 100,
          getBlock: async () => ({ hash: "100" }),
        },
        reader,
        async () => {
          throw new Error("unexpected rescan");
        },
        () => {},
        (waiting) => {
          waits.push(waiting);
          if (waiting) {
            assert.equal(db.createQueryRunner().isTransactionActive, false);
            assert.deepEqual(
              competitor
                .prepare(
                  "SELECT expiry FROM native_delegation_registrations_replay",
                )
                .all(),
              [{ expiry: null }],
            );
            competitor.prepare("ROLLBACK").run();
          }
        },
      );
      assert.deepEqual(waits, [true, false]);
      assert.equal(reads, 2);
      assert.equal(await isNativeDelegationIndexReady(db), true);
      assert.equal(
        (
          await db
            .getRepository(Delegation)
            .findOneByOrFail({ from_address: "a" })
        ).expiry,
        1234,
      );
    } finally {
      competitor.close();
    }
  });

  it("rolls back a blocked publication commit, preserving all tables before retry", async () => {
    const competitor = await openCompetingConnection();
    try {
      await prepareNativeDelegationReplay(db);
      await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
      await resolveFixtureGroups(db, 100);
      competitor.prepare("BEGIN").run();
      competitor.prepare("SELECT * FROM nft_delegation_blocks").all();
      const waits: boolean[] = [];
      await completeNativeDelegationReplay(db, 100, (waiting) => {
        waits.push(waiting);
        if (waiting) {
          assert.deepEqual(
            competitor
              .prepare("SELECT block, index_version FROM nft_delegation_blocks")
              .all(),
            [{ block: 10, index_version: 0 }],
          );
          for (const [live, staged] of [
            ["consolidations", "consolidations_replay"],
            ["delegations", "delegations_replay"],
            [
              "native_delegation_registrations",
              "native_delegation_registrations_replay",
            ],
          ]) {
            const expectedLive = live === "consolidations" ? 1 : 0;
            assert.deepEqual(
              competitor.prepare(`SELECT COUNT(*) AS n FROM ${live}`).all(),
              [{ n: expectedLive }],
            );
            assert.deepEqual(
              competitor.prepare(`SELECT COUNT(*) AS n FROM ${staged}`).all(),
              [{ n: 1 }],
            );
          }
          assert.deepEqual(
            competitor
              .prepare("SELECT block FROM nft_delegation_replay_blocks")
              .all(),
            [{ block: 100 }],
          );
          competitor.prepare("ROLLBACK").run();
        }
      });
      assert.deepEqual(waits, [true, false]);
      assert.equal(await isNativeDelegationIndexReady(db), true);
      for (const entity of [
        Consolidation,
        Delegation,
        NativeDelegationRegistration,
      ]) {
        assert.equal(await db.getRepository(entity).count(), 1);
      }
      assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    } finally {
      competitor.close();
    }
  });

  it("bounds persistent real contention and does not retry unrelated failures", async () => {
    const competitor = await openCompetingConnection();
    try {
      competitor.prepare("BEGIN IMMEDIATE").run();
      let attempts = 0;
      const waits: boolean[] = [];
      await assert.rejects(
        retryReplayTransaction(
          db,
          (waiting) => waits.push(waiting),
          async (manager) => {
            attempts++;
            await manager
              .getRepository(NFTDelegationBlock)
              .findOneByOrFail({ id: 1 });
            await manager
              .getRepository(NFTDelegationBlock)
              .update({ id: 1 }, { block: 200 });
          },
          { maxAttempts: 3, baseDelayMs: 1 },
        ),
        /database is locked/,
      );
      assert.equal(attempts, 3);
      assert.deepEqual(waits, [true, true]);
      competitor.prepare("ROLLBACK").run();
      assert.equal(await getLatestNFTDBlock(db), 10);
      attempts = 0;
      const failure = new Error("invalid reconciliation metadata");
      await assert.rejects(
        retryReplayTransaction(db, undefined, async () => {
          attempts++;
          throw failure;
        }),
        (error) => error === failure,
      );
      assert.equal(attempts, 1);
    } finally {
      competitor.close();
    }
  });

  it("preserves legacy rows during chunks, resumes by checkpoint, then replaces atomically", async () => {
    assert.equal(await isNativeDelegationIndexReady(db), false);
    const legacy = await db
      .getRepository(Consolidation)
      .findOneByOrFail({ wallet1: "old" });
    assert.equal(legacy.wallet1_registered_at, null);
    await persistNftDelegations(db, 100, 2000, scan(), 5, 100, true);
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await db.getRepository(Consolidation).count(), 1);
    assert.equal(
      (
        await db
          .getRepository(NFTDelegationReplayBlock)
          .findOneByOrFail({ id: 1 })
      ).block,
      100,
    );
    await persistNftDelegations(
      db,
      101,
      2100,
      scan("b", "a", 1792022401),
      5,
      100,
      true,
    );
    await completeFixtureReplay(db, 101);
    assert.equal(await isNativeDelegationIndexReady(db), true);
    assert.equal(await getLatestNFTDBlock(db), 101);
    assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    const link = await db
      .getRepository(Consolidation)
      .findOneByOrFail({ wallet1: "a" });
    assert.equal(link.confirmed, true);
    assert.deepEqual(
      [link.wallet1_registered_at, link.wallet2_registered_at],
      [1792022400, 1792022401],
    );
    const delegation = await db
      .getRepository(Delegation)
      .findOneByOrFail({ from_address: "a" });
    assert.deepEqual(
      [delegation.all_tokens, delegation.token_id, delegation.expiry],
      [false, 0, 1234],
    );
    assert.equal(
      (await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      true,
    );
  });

  it("rolls back an incomplete chunk and never advances its checkpoint", async () => {
    const invalid = scan();
    invalid.consolidations.push({
      wallet1: "c",
      wallet2: "d",
      block: 100,
      type: EventType.REGISTER,
    });
    await assert.rejects(
      persistNftDelegations(db, 100, 2000, invalid, 1, 0, true),
      /Missing consolidation/,
    );
    assert.equal(await db.getRepository(ReplayConsolidation).count(), 0);
    assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    assert.equal(await db.getRepository(Consolidation).count(), 1);
  });

  it("rolls back the live swap on failure and keeps the replay resumable", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 5, 100, true);
    await db.query(
      "CREATE TRIGGER fail_swap BEFORE INSERT ON delegations BEGIN SELECT RAISE(ABORT, 'fixture failure'); END",
    );
    await assert.rejects(completeFixtureReplay(db, 100), /fixture failure/);
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "old",
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await isNativeDelegationIndexReady(db), false);
    assert.equal(await db.getRepository(ReplayConsolidation).count(), 1);
    await db.query("DROP TRIGGER fail_swap");
    await completeFixtureReplay(db, 100);
    await resetNativeDelegationReplay(db);
    assert.equal(await isNativeDelegationIndexReady(db), false);
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "a",
    );
  });

  it("rejects a replay target mismatch without changing live rows or progress", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 5, 100, true);
    await assert.rejects(
      completeFixtureReplay(db, 101),
      /checkpoint incomplete/,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await isNativeDelegationIndexReady(db), false);
    assert.equal(await db.getRepository(ReplayConsolidation).count(), 1);
  });

  it("fails safely if live and shadow column sets drift", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 5, 100, true);
    await resolveFixtureGroups(db, 100);
    for (const target of [
      ReplayConsolidation,
      ReplayDelegation,
      ReplayNativeDelegationRegistration,
    ]) {
      const metadata = db.getMetadata(target);
      const originalColumns = metadata.columns;
      const extraColumn = Object.assign(
        Object.create(
          Object.getPrototypeOf(originalColumns[0]),
        ) as (typeof originalColumns)[0],
        originalColumns[0],
        { databaseName: "unexpected_column" },
      );
      metadata.columns = [...originalColumns, extraColumn];
      try {
        await assert.rejects(
          completeFixtureReplay(db, 100),
          /replay column mismatch/,
        );
      } finally {
        metadata.columns = originalColumns;
      }
      assert.equal(
        (await db.getRepository(Consolidation).find())[0].wallet1,
        "old",
      );
      assert.equal(await getLatestNFTDBlock(db), 10);
      assert.equal(await isNativeDelegationIndexReady(db), false);
      assert.equal(await db.getRepository(ReplayConsolidation).count(), 1);
    }
    await completeFixtureReplay(db, 100);
    assert.equal(await isNativeDelegationIndexReady(db), true);
  });

  it("fresh sync and Reset work with old logs and only recent state, resuming after interruption", async () => {
    const deploy = DELEGATION_CONTRACT.deploy_block;
    const head = deploy + 1000;
    const events = scan();
    events.consolidations[0].block = deploy + 1;
    events.registrations[0].block = deploy + 1;
    events.registrationLogs[0].block = deploy + 1;
    const reads: number[] = [];
    const reader: DelegationStateReader = {
      readDelegates: async (query) => {
        reads.push(query.block);
        if (query.block < head - 64)
          throw new Error("historical state unavailable");
        return ["b"];
      },
      readEntry: async (query) => {
        reads.push(query.block);
        if (query.block < head - 64)
          throw new Error("historical state unavailable");
        return {
          delegator: "a",
          delegate: "b",
          registeredAt: BigInt(1792022400),
          expiry: BigInt(1234),
          allTokens: false,
          tokenId: BigInt(0),
        };
      },
    };
    const provider = {
      getBlockNumber: async () => head,
      getBlock: async (block: number) => ({ hash: `hash-${block}` }),
    };
    await assert.rejects(
      syncNativeDelegations(
        db,
        provider,
        reader,
        async (from) => {
          assert.equal(from, deploy);
          await persistNftDelegations(
            db,
            deploy + 20,
            2000,
            events,
            1,
            0,
            true,
          );
          throw new Error("interrupted scan");
        },
        () => {},
      ),
      /interrupted scan/,
    );
    assert.equal(reads.length, 0);
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await db.getRepository(Consolidation).count(), 1);
    const resumed = await syncNativeDelegations(
      db,
      provider,
      reader,
      async (from, to) => {
        assert.equal(from, deploy + 21);
        await persistNftDelegations(
          db,
          to,
          3000,
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          1,
          0,
          true,
        );
      },
      () => {},
    );
    assert.equal(resumed.upgrade, true);
    assert.deepEqual(reads, [head, head]);
    assert.equal(
      (
        await db
          .getRepository(Delegation)
          .findOneByOrFail({ from_address: "a" })
      ).expiry,
      1234,
    );
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      1,
    );
    assert.equal(await isNativeDelegationIndexReady(db), true);
    await resetNativeDelegationReplay(db);
    assert.equal(await db.getRepository(Delegation).count(), 1);
    await syncNativeDelegations(
      db,
      provider,
      reader,
      async (from, to) => {
        assert.equal(from, deploy);
        await persistNftDelegations(db, to, 3000, events, 1, 0, true);
      },
      () => {},
    );
    assert.equal(await isNativeDelegationIndexReady(db), true);
    assert.equal(await db.getRepository(Delegation).count(), 1);
  });

  it("projects the last representable same-key slot while retaining every exact ledger entry", async () => {
    const events = scan();
    const base = events.registrationLogs[0];
    const oversized = (BigInt(1) << BigInt(256)) - BigInt(1);
    events.registrationLogs = [
      { ...base, logIndex: 0, tokenId: BigInt(7) },
      { ...base, logIndex: 1, tokenId: oversized },
      { ...base, logIndex: 2, tokenId: BigInt(61) },
      { ...base, logIndex: 3, tokenId: oversized - BigInt(1) },
    ];
    await persistNftDelegations(db, 100, 2000, events, 1, 0, true);
    const [group] = await getPendingDelegationGroups(db);
    const staged = await getStagedDelegationRegistrations(db, group);
    // Reconciliation must normalize input order before projecting its legacy key.
    await persistReconciledDelegationGroup(
      db,
      100,
      staged.map((r) => ({ ...r, expiry: 1000 + r.log_index })).reverse(),
    );
    assert.equal(await db.getRepository(Delegation).count(), 0);
    await completeNativeDelegationReplay(db, 100);
    const rows = await db.getRepository(Delegation).find();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].all_tokens, false);
    assert.equal(rows[0].token_id, 61);
    assert.equal(rows[0].expiry, 1002);
    const ledger = await db.getRepository(NativeDelegationRegistration).find({
      order: { block: "ASC", log_index: "ASC" },
    });
    assert.deepEqual(
      ledger.map((r) => [r.token_id, r.expiry]),
      [
        ["7", 1000],
        [oversized.toString(), 1001],
        ["61", 1002],
        [(oversized - BigInt(1)).toString(), 1003],
      ],
    );
  });

  it("incremental sync applies same-block revoke/re-register order and keeps oversized slots aligned", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    await completeFixtureReplay(db, 100);
    await db
      .getRepository(TransactionBlock)
      .update({ id: 1 }, { tdh_needs_recalculation: false });
    const events = scan();
    events.consolidations = [];
    const r = events.registrationLogs[0];
    events.registrationLogs = [
      { ...r, block: 101, logIndex: 0, tokenId: BigInt(1) },
      { ...r, block: 101, logIndex: 2, tokenId: BigInt(2147483648) },
      { ...r, block: 101, logIndex: 3, tokenId: BigInt(7) },
    ];
    events.revocations = [
      {
        ...events.registrations[0],
        block: 101,
        log_index: 1,
        type: EventType.REVOKE,
      },
    ];
    const provider = {
      getBlockNumber: async () => 101,
      getBlock: async () => ({ hash: "101" }),
    };
    const reader: DelegationStateReader = {
      readDelegates: async () => ["b", "b"],
      readEntry: async (_q, _delegate, index) => ({
        delegator: "a",
        delegate: "b",
        registeredAt: BigInt(r.timestamp),
        expiry: BigInt(2000 + index),
        allTokens: false,
        tokenId: index === 0 ? BigInt(2147483648) : BigInt(7),
      }),
    };
    const result = await syncNativeDelegations(
      db,
      provider,
      reader,
      async (from, to) => {
        assert.equal(from, 101);
        await persistNftDelegations(db, to, 3000, events, 1, 0, true);
      },
      () => {},
    );
    assert.equal(result.upgrade, false);
    const rows = await db.getRepository(Delegation).find();
    assert.equal(rows.length, 1);
    assert.deepEqual(
      [rows[0].block, rows[0].token_id, rows[0].all_tokens, rows[0].expiry],
      [101, 7, false, 2001],
    );
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      2,
    );
    assert.equal(
      (await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      false,
    );
    // A later revocation needs no expiry lookup and removes every stored slot.
    await syncNativeDelegations(
      db,
      {
        getBlockNumber: async () => 102,
        getBlock: async () => ({ hash: "102" }),
      },
      {
        readDelegates: async () => {
          throw new Error("unexpected state read");
        },
        readEntry: reader.readEntry,
      },
      async (_from, to) => {
        await persistNftDelegations(
          db,
          to,
          4000,
          {
            consolidations: [],
            registrations: [],
            registrationLogs: [],
            revocations: [
              { ...events.revocations[0], block: 102, log_index: 0 },
            ],
          },
          1,
          0,
          true,
        );
      },
      () => {},
    );
    assert.equal(await db.getRepository(Delegation).count(), 0);
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      0,
    );
  });

  it("failed state reads and aged/reorganized snapshots preserve live data and pending reconciliation", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    const provider = {
      getBlockNumber: async () => 100,
      getBlock: async () => ({ hash: "100" }),
    };
    const slots = {
      readDelegates: async () => ["b"],
      readEntry: async () => ({
        delegator: "a",
        delegate: "b",
        registeredAt: BigInt(1792022400),
        expiry: BigInt(1234),
        allTokens: false,
        tokenId: BigInt(0),
      }),
    };
    const noScan = async () => {
      throw new Error("unexpected rescan");
    };
    await assert.rejects(
      syncNativeDelegations(
        db,
        provider,
        {
          ...slots,
          readEntry: async () => {
            throw new Error("RPC failure");
          },
        },
        noScan,
        () => {},
      ),
      /RPC failure/,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(
      (await db.getRepository(ReplayNativeDelegationRegistration).find())[0]
        .expiry,
      null,
    );
    let hashes = 0;
    await assert.rejects(
      syncNativeDelegations(
        db,
        { ...provider, getBlock: async () => ({ hash: String(++hashes) }) },
        slots,
        noScan,
        () => {},
      ),
      /snapshot changed/,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    let aged = false;
    await assert.rejects(
      syncNativeDelegations(
        db,
        { ...provider, getBlockNumber: async () => (aged ? 165 : 100) },
        {
          ...slots,
          readEntry: async () => {
            aged = true;
            return slots.readEntry();
          },
        },
        noScan,
        () => {},
      ),
      /no longer recent/,
    );
    assert.equal(
      (await db.getRepository(ReplayNativeDelegationRegistration).find())[0]
        .expiry,
      null,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    const snapshots: number[] = [];
    await syncNativeDelegations(
      db,
      { ...provider, getBlockNumber: async () => 165 },
      {
        readDelegates: async (query) => {
          snapshots.push(query.block);
          return slots.readDelegates();
        },
        readEntry: async (query) => {
          snapshots.push(query.block);
          return slots.readEntry();
        },
      },
      async (from, to) => {
        assert.deepEqual([from, to], [101, 165]);
        assert.equal(await getLatestNFTDBlock(db), 10);
        await persistNftDelegations(
          db,
          to,
          3000,
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          1,
          0,
          true,
        );
      },
      () => {},
    );
    assert.deepEqual(snapshots, [165, 165]);
    assert.equal(await getLatestNFTDBlock(db), 165);
    assert.equal(
      (await db.getRepository(NativeDelegationRegistration).find())[0].expiry,
      1234,
    );
    assert.equal(await isNativeDelegationIndexReady(db), true);
  });

  it("catches logs up before expiry reads if a long replay exceeds the full-node window", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    let head = 100;
    const snapshots: number[] = [];
    const provider = {
      getBlockNumber: async () => {
        const result = head;
        head = 200;
        return result;
      },
      getBlock: async () => ({ hash: "200" }),
    };
    await syncNativeDelegations(
      db,
      provider,
      {
        readDelegates: async (q) => {
          snapshots.push(q.block);
          return ["b"];
        },
        readEntry: async () => ({
          delegator: "a",
          delegate: "b",
          registeredAt: BigInt(1792022400),
          expiry: BigInt(1234),
          allTokens: false,
          tokenId: BigInt(0),
        }),
      },
      async (from, to) => {
        assert.deepEqual([from, to], [101, 200]);
        await persistNftDelegations(
          db,
          to,
          3000,
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          1,
          0,
          true,
        );
      },
      () => {},
    );
    assert.deepEqual(snapshots, [200]);
    assert.equal(await getLatestNFTDBlock(db), 200);
  });

  for (const staleHash of [null, "stale-v1-hash"]) {
    it(`discards an older replay format with ${staleHash ?? "no hash"} while preserving live rows`, async () => {
      await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
      await db.getRepository(NFTDelegationReplayBlock).update(
        { id: 1 },
        {
          index_version: 1,
          block_hash: staleHash,
          upgrade: false,
          consolidations_changed: true,
        },
      );
      await db
        .getRepository(NFTDelegationBlock)
        .update({ id: 1 }, { index_version: 1 });
      const checkpoint = await prepareNativeDelegationReplay(db);
      assert.equal(checkpoint.block, DELEGATION_CONTRACT.deploy_block - 1);
      assert.equal(checkpoint.index_version, NATIVE_DELEGATION_INDEX_VERSION);
      assert.equal(checkpoint.block_hash, null);
      assert.equal(checkpoint.upgrade, true);
      assert.equal(checkpoint.consolidations_changed, false);
      assert.equal(checkpoint.timestamp, 0);
      assert.equal(
        await db.getRepository(ReplayNativeDelegationRegistration).count(),
        0,
      );
      assert.equal(await getLatestNFTDBlock(db), 10);
      assert.equal(await db.getRepository(Consolidation).count(), 1);
      assert.equal(await isNativeDelegationIndexReady(db), false);
    });
  }

  it("resumes expiry batches without rereading verified groups or exposing partial live rows", async () => {
    const logs = Array.from({ length: 21 }, (_, index) => ({
      block: 100,
      logIndex: index,
      delegator: `a${String(index).padStart(2, "0")}`,
      delegate: "b",
      collection: "memes",
      useCase: 2,
      allTokens: false,
      tokenId: BigInt(index),
      timestamp: 1792022400 + index,
    }));
    await persistNftDelegations(
      db,
      100,
      2000,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: logs,
      },
      1,
      0,
      true,
    );
    let fail = true;
    const reads: string[] = [];
    const reader: DelegationStateReader = {
      readDelegates: async () => ["b"],
      readEntry: async (query) => {
        reads.push(query.delegator);
        if (fail && query.delegator === "a20")
          throw new Error("last batch interrupted");
        const index = Number(query.delegator.slice(1));
        return {
          delegator: query.delegator,
          delegate: "b",
          registeredAt: BigInt(1792022400 + index),
          expiry: BigInt(1234 + index),
          allTokens: false,
          tokenId: BigInt(index),
        };
      },
    };
    const provider = {
      getBlockNumber: async () => 100,
      getBlock: async () => ({ hash: "100" }),
    };
    const noScan = async () => {
      throw new Error("unexpected rescan");
    };
    const progress: [number, number][] = [];
    const recordProgress = (completed: number, total: number) => {
      progress.push([completed, total]);
    };
    await assert.rejects(
      syncNativeDelegations(db, provider, reader, noScan, recordProgress),
      /last batch interrupted/,
    );
    assert.deepEqual(progress, [
      [0, 21],
      [20, 21],
    ]);
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await db.getRepository(Delegation).count(), 0);
    assert.equal(await db.getRepository(ReplayDelegation).count(), 20);
    fail = false;
    reads.length = 0;
    progress.length = 0;
    await syncNativeDelegations(db, provider, reader, noScan, recordProgress);
    assert.deepEqual(progress, [[20, 21]]);
    assert.deepEqual(reads, ["a20"]);
    assert.equal(await db.getRepository(Delegation).count(), 21);
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      21,
    );
    assert.equal(await isNativeDelegationIndexReady(db), true);
  });

  it("advances durable reconciliation across several batches while the chain head moves", async () => {
    const logs = Array.from({ length: 45 }, (_, index) => ({
      ...scan().registrationLogs[0],
      logIndex: index,
      delegator: `a${String(index).padStart(2, "0")}`,
      tokenId: BigInt(index),
    }));
    const empty = {
      consolidations: [],
      registrations: [],
      revocations: [],
      registrationLogs: [],
    };
    await persistNftDelegations(
      db,
      100,
      2000,
      { ...empty, registrationLogs: logs },
      1,
      0,
      true,
      "hash-100",
    );
    let head = 100;
    const reads = new Map<string, number>();
    const snapshots = new Map<number, number>();
    const catchups: [number, number][] = [];
    const progress: [number, number][] = [];
    const result = await syncNativeDelegations(
      db,
      {
        getBlockNumber: async () => head,
        getBlock: async (block) => ({ hash: `hash-${block}` }),
      },
      {
        readDelegates: async () => {
          head++; // Model twelve seconds of chain movement per RPC request.
          return ["b"];
        },
        readEntry: async (query) => {
          head++;
          reads.set(query.delegator, (reads.get(query.delegator) ?? 0) + 1);
          snapshots.set(query.block, (snapshots.get(query.block) ?? 0) + 1);
          const index = Number(query.delegator.slice(1));
          return {
            delegator: query.delegator,
            delegate: "b",
            registeredAt: BigInt(logs[index].timestamp),
            expiry: BigInt(1234 + index),
            allTokens: false,
            tokenId: BigInt(index),
          };
        },
      },
      async (from, to) => {
        catchups.push([from, to]);
        assert.equal(await getLatestNFTDBlock(db), 10);
        const verified = await db
          .getRepository(ReplayNativeDelegationRegistration)
          .createQueryBuilder("r")
          .where("r.expiry IS NOT NULL")
          .getCount();
        assert.equal(verified, catchups.length * 20);
        await persistNftDelegations(
          db,
          to,
          3000,
          empty,
          1,
          0,
          true,
          `hash-${to}`,
        );
      },
      (completed, total) => {
        progress.push([completed, total]);
      },
    );
    assert.deepEqual(progress, [
      [0, 45],
      [20, 45],
      [40, 45],
    ]);
    assert.deepEqual(catchups, [
      [101, 140],
      [141, 180],
    ]);
    assert.deepEqual(
      [...snapshots],
      [
        [100, 20],
        [140, 20],
        [180, 5],
      ],
    );
    assert.equal(reads.size, 45);
    assert.ok([...reads.values()].every((count) => count === 1));
    assert.deepEqual(result, { block: 180, upgrade: true });
    assert.equal(head, 190);
    assert.equal(await getLatestNFTDBlock(db), 180);
    const live = await db.getRepository(NativeDelegationRegistration).find();
    assert.equal(live.length, 45);
    assert.ok(
      live.every((r) => r.expiry === 1234 + Number(r.from_address.slice(1))),
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      0,
    );
    assert.equal(await isNativeDelegationIndexReady(db), true);
  });

  it("partitions pending state reads by all three tuple fields and writes canonical decimal token IDs", async () => {
    const base = scan().registrationLogs[0];
    const logs = [
      { ...base, logIndex: 0, tokenId: BigInt("0x07") },
      { ...base, logIndex: 1, tokenId: BigInt("0008") },
      { ...base, logIndex: 2, delegator: "c" },
      { ...base, logIndex: 3, collection: "other" },
      { ...base, logIndex: 4, useCase: 3 },
    ];
    await persistNftDelegations(
      db,
      100,
      2000,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: logs,
      },
      1,
      0,
      true,
    );
    const groups = await getPendingDelegationGroups(db);
    assert.equal(groups.length, 4);
    let rows = 0;
    for (const group of groups) {
      const records = await getStagedDelegationRegistrations(db, group);
      rows += records.length;
      assert.ok(
        records.every(
          (r) =>
            r.from_address === group.from_address &&
            r.collection === group.collection &&
            r.use_case === group.use_case,
        ),
      );
      assert.ok(records.every((r) => /^(0|[1-9][0-9]*)$/.test(r.token_id)));
    }
    assert.equal(rows, 5);
    assert.deepEqual(
      (
        await getStagedDelegationRegistrations(db, {
          from_address: "a",
          collection: "memes",
          use_case: 2,
        })
      ).map((r) => r.token_id),
      ["7", "8"],
    );
  });

  it("a pruning failure during reconciliation reports a resumable age error and leaves live rows intact", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    let head = 100;
    await assert.rejects(
      syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => head,
          getBlock: async () => ({ hash: "100" }),
        },
        {
          readDelegates: async () => {
            head = 229;
            throw new Error("historical state unavailable");
          },
          readEntry: async () => {
            throw new Error("unexpected entry read");
          },
        },
        async () => {
          throw new Error("unexpected scan");
        },
        () => {},
      ),
      /no longer recent/,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(
      (await db.getRepository(ReplayNativeDelegationRegistration).find())[0]
        .expiry,
      null,
    );
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "old",
    );
  });

  it("resumes without Reset after missing checkpoint or snapshot blocks", async () => {
    await persistNftDelegations(
      db,
      100,
      2000,
      scan(),
      1,
      0,
      true,
      "original-hash",
    );
    const checkpoint = await db
      .getRepository(NFTDelegationReplayBlock)
      .findOneByOrFail({ id: 1 });
    const noScan = async () => {
      throw new Error("unexpected scan");
    };
    let reads = 0;
    const reader: DelegationStateReader = {
      readDelegates: async () => {
        reads++;
        return ["b"];
      },
      readEntry: async () => {
        reads++;
        return {
          delegator: "a",
          delegate: "b",
          registeredAt: BigInt(1792022400),
          expiry: BigInt(1234),
          allTokens: false,
          tokenId: BigInt(0),
        };
      },
    };
    for (const missingBlock of [null, { hash: null }]) {
      // Saved checkpoint, snapshot before reads, and snapshot after reads.
      for (const missingAt of [1, 2, 3]) {
        let blocks = 0;
        reads = 0;
        await assert.rejects(
          syncNativeDelegations(
            db,
            {
              getBlockNumber: async () => 100,
              getBlock: async () =>
                ++blocks === missingAt
                  ? missingBlock
                  : { hash: "original-hash" },
            },
            reader,
            noScan,
            () => {},
          ),
          (error: unknown) => {
            assert.ok(error instanceof Error);
            assert.match(
              error.message,
              /Missing delegation .* block 100; retry/,
            );
            assert.doesNotMatch(error.message, /Reset/);
            return true;
          },
        );
        assert.equal(reads, missingAt === 3 ? 2 : 0);
        assert.equal(await getLatestNFTDBlock(db), 10);
        assert.deepEqual(
          await db
            .getRepository(NFTDelegationReplayBlock)
            .findOneByOrFail({ id: 1 }),
          checkpoint,
        );
        assert.equal(
          (await db.getRepository(ReplayNativeDelegationRegistration).find())[0]
            .expiry,
          null,
        );
      }
    }
    await syncNativeDelegations(
      db,
      {
        getBlockNumber: async () => 100,
        getBlock: async () => ({ hash: "original-hash" }),
      },
      reader,
      noScan,
      () => {},
    );
    assert.equal(await getLatestNFTDBlock(db), 100);
    assert.equal(await isNativeDelegationIndexReady(db), true);
    assert.equal(
      (await db.getRepository(NativeDelegationRegistration).find())[0].expiry,
      1234,
    );
  });

  it("does not extend an orphaned checkpoint between batches and schedules automatic shadow rebuild", async () => {
    await persistNftDelegations(
      db,
      100,
      2000,
      scan(),
      1,
      0,
      true,
      "original-hash",
    );
    let hashes = 0;
    let advanced = false;
    let reads = 0;
    await assert.rejects(
      syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => (advanced ? 200 : 100),
          getBlock: async () => {
            hashes++;
            if (hashes === 3) advanced = true;
            return { hash: hashes > 3 ? "other-fork" : "original-hash" };
          },
        },
        {
          readDelegates: async () => {
            reads++;
            return ["b"];
          },
          readEntry: async () => {
            reads++;
            return {
              delegator: "a",
              delegate: "b",
              registeredAt: BigInt(1792022400),
              expiry: BigInt(1234),
              allTokens: false,
              tokenId: BigInt(0),
            };
          },
        },
        async () => {
          throw new Error("orphaned checkpoint must not be extended");
        },
        () => {},
      ),
      /rebuilding unverified history automatically/,
    );
    assert.equal(reads, 2);
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    assert.equal(
      await db.getRepository(NativeDelegationRegistration).count(),
      0,
    );
  });

  it("recovers an older build without checkpoints automatically, preserving live rows and withholding TDH", async () => {
    await persistNftDelegations(
      db,
      100,
      2000,
      scan(),
      1,
      0,
      true,
      "original-hash",
    );
    await assert.rejects(
      syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => 100,
          getBlock: async () => ({ hash: "other-fork" }),
        },
        {
          readDelegates: async () => {
            throw new Error("unexpected call");
          },
          readEntry: async () => {
            throw new Error("unexpected call");
          },
        },
        async () => {
          throw new Error("unexpected scan");
        },
        () => {},
      ),
      /rebuilding unverified history automatically/,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
    assert.equal(await db.getRepository(NFTDelegationReplayBlock).count(), 0);
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "old",
    );
    assert.equal(await isNativeDelegationIndexReady(db), false);
  });

  it("scans sixteen blocks behind the real tip, retaining the actual state-age guard", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(
      db,
      100,
      2000,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: [],
      },
      1,
      0,
      true,
      "hash-100",
    );
    const ranges: number[][] = [];
    await syncWithConfirmations(
      db,
      {
        getBlockNumber: async () => 132,
        getBlock: async (block) => ({ hash: `hash-${block}` }),
      },
      {
        readDelegates: async () => {
          throw new Error("unexpected state read");
        },
        readEntry: async () => {
          throw new Error("unexpected state read");
        },
      },
      async (from, to) => {
        ranges.push([from, to]);
        await persistNftDelegations(
          db,
          to,
          2016,
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          1,
          0,
          true,
          `hash-${to}`,
        );
      },
      () => {},
    );
    assert.deepEqual(ranges, [[101, 116]]);
    assert.equal(await getLatestNFTDBlock(db), 116);
  });

  it("restores revoked entries, expiry slots and both consolidation directions together, then resumes only the tail", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true, "hash-100");
    await persistNftDelegations(
      db,
      100,
      2000,
      scan("b", "a"),
      1,
      0,
      true,
      "hash-100",
    );
    await resolveFixtureGroups(db, 100);
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    const originalRows = await db
      .getRepository(ReplayNativeDelegationRegistration)
      .find();
    const changed = scan("a", "b", 1792022410);
    changed.consolidations[0].type = EventType.REVOKE;
    changed.consolidations[0].block = 110;
    changed.registrations = [];
    changed.registrationLogs = [];
    changed.revocations = [
      {
        ...changed.consolidations[0],
        log_index: 0,
        collection: "memes",
        use_case: 2,
      },
    ];
    await persistNftDelegations(
      db,
      110,
      2010,
      changed,
      1,
      0,
      true,
      "orphan-110",
    );
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      1,
    );
    await assert.rejects(
      syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => 120,
          getBlock: async (block) => ({ hash: `hash-${block}` }),
        },
        {
          readDelegates: async () => {
            throw new Error("unexpected state read");
          },
          readEntry: async () => {
            throw new Error("unexpected state read");
          },
        },
        async () => {
          throw new Error("must rewind before scan");
        },
        () => {},
      ),
      /restored block 100/,
    );
    assert.deepEqual(
      await db.getRepository(ReplayNativeDelegationRegistration).find(),
      originalRows,
    );
    assert.equal(
      (await db.getRepository(ReplayConsolidation).find())[0].wallet1,
      "a",
    );
    assert.equal(
      (await db.getRepository(ReplayConsolidation).find())[0].confirmed,
      true,
    );
    assert.equal(await isNativeDelegationIndexReady(db), false);
    assert.equal(await db.getRepository(NFTDelegationRecoveryPoint).count(), 1);
    const ranges: number[][] = [];
    const result = await syncNativeDelegations(
      db,
      {
        getBlockNumber: async () => 120,
        getBlock: async (block) => ({ hash: `hash-${block}` }),
      },
      {
        readDelegates: async () => {
          throw new Error("verified expiry survives recovery");
        },
        readEntry: async () => {
          throw new Error("verified expiry survives recovery");
        },
      },
      async (from, to) => {
        ranges.push([from, to]);
        await persistNftDelegations(
          db,
          to,
          2020,
          {
            consolidations: [],
            registrations: [],
            revocations: [],
            registrationLogs: [],
          },
          1,
          0,
          true,
          `hash-${to}`,
        );
      },
      () => {},
    );
    assert.deepEqual(ranges, [[101, 120]]);
    assert.equal(result.upgrade, true);
    assert.equal(await isNativeDelegationIndexReady(db), true);
    assert.equal(
      (await db.getRepository(NativeDelegationRegistration).find())[0].expiry,
      1234,
    );
  });

  it("keeps recovery state untouched when the RPC cannot verify a retained anchor", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true, "hash-100");
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    await persistNftDelegations(
      db,
      110,
      2010,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: [],
      },
      1,
      0,
      true,
      "orphan-110",
    );
    await assert.rejects(
      recoverDelegationCheckpoint(db, {
        getBlock: async (block) =>
          block === 110 ? { hash: "canonical-110" } : null,
      }),
      /Missing delegation recovery block/,
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      1,
    );
    assert.equal(await db.getRepository(NFTDelegationRecoveryPoint).count(), 1);
  });

  it("does not rewrite data after a transient RPC hash disagreement", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true, "hash-100");
    let calls = 0;
    await assert.rejects(
      syncNativeDelegations(
        db,
        {
          getBlockNumber: async () => 120,
          getBlock: async () => ({
            hash: ++calls === 1 ? "transient-fork" : "hash-100",
          }),
        },
        {
          readDelegates: async () => [],
          readEntry: async () => {
            throw new Error("unexpected read");
          },
        },
        async () => {
          throw new Error("unexpected scan");
        },
        () => {},
      ),
      /inconsistent; retry/,
    );
    assert.equal(
      (
        await db
          .getRepository(NFTDelegationReplayBlock)
          .findOneByOrFail({ id: 1 })
      ).block_hash,
      "hash-100",
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      1,
    );
  });

  it("rolls back a failed recovery restore instead of exposing mixed tables", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true, "hash-100");
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    await persistNftDelegations(
      db,
      110,
      2010,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: [],
      },
      1,
      0,
      true,
      "orphan-110",
    );
    await db.query(
      "CREATE TRIGGER fail_recovery BEFORE INSERT ON native_delegation_registrations_replay BEGIN SELECT RAISE(ABORT, 'recovery write failed'); END",
    );
    await assert.rejects(
      recoverDelegationCheckpoint(db, {
        getBlock: async (block) => ({ hash: `hash-${block}` }),
      }),
      /recovery write failed/,
    );
    assert.equal(
      (
        await db
          .getRepository(NFTDelegationReplayBlock)
          .findOneByOrFail({ id: 1 })
      ).block,
      110,
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      1,
    );
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "old",
    );
  });

  it("retains recovery copies across database close/reopen", async () => {
    const competitor = await openCompetingConnection();
    competitor.close();
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true, "hash-100");
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    await persistNftDelegations(
      db,
      110,
      2010,
      {
        consolidations: [],
        registrations: [],
        revocations: [],
        registrationLogs: [],
      },
      1,
      0,
      true,
      "orphan-110",
    );
    const options = db.options;
    if (options.type !== "better-sqlite3") {
      throw new Error("Recovery fixture requires SQLite");
    }
    await db.destroy();
    db = await new DataSource({
      ...options,
      prepareDatabase: undefined,
    }).initialize();
    assert.equal(
      await recoverDelegationCheckpoint(db, {
        getBlock: async (block) => ({ hash: `hash-${block}` }),
      }),
      100,
    );
    assert.equal(
      await db.getRepository(ReplayNativeDelegationRegistration).count(),
      1,
    );
  });

  it("bounds recovery storage and clears it on an explicit Reset", async () => {
    await prepareNativeDelegationReplay(db);
    for (let block = 100; block < 140; block++) {
      await persistNftDelegations(
        db,
        block,
        block,
        {
          consolidations: [],
          registrations: [],
          revocations: [],
          registrationLogs: [],
        },
        1,
        0,
        true,
        `hash-${block}`,
      );
      await captureDelegationRecoveryPoint(
        db,
        await db
          .getRepository(NFTDelegationReplayBlock)
          .findOneByOrFail({ id: 1 }),
        150,
      );
    }
    assert.equal(
      await db.getRepository(NFTDelegationRecoveryPoint).count(),
      32,
    );
    await resetNativeDelegationReplay(db);
    assert.equal(await db.getRepository(NFTDelegationRecoveryPoint).count(), 0);
  });

  it("automatically rebuilds shadow history when a fork exceeds every retained anchor", async () => {
    await prepareNativeDelegationReplay(db);
    await persistNftDelegations(
      db,
      100,
      2000,
      scan(),
      1,
      0,
      true,
      "orphan-100",
    );
    await captureDelegationRecoveryPoint(
      db,
      await db
        .getRepository(NFTDelegationReplayBlock)
        .findOneByOrFail({ id: 1 }),
      120,
    );
    assert.equal(
      await recoverDelegationCheckpoint(db, {
        getBlock: async () => ({ hash: "canonical-fork" }),
      }),
      null,
    );
    const restart = await prepareNativeDelegationReplay(db);
    assert.equal(restart.block, DELEGATION_CONTRACT.deploy_block - 1);
    assert.equal(restart.upgrade, true);
    assert.equal(await db.getRepository(NFTDelegationRecoveryPoint).count(), 0);
    assert.equal(
      (await db.getRepository(Consolidation).find())[0].wallet1,
      "old",
    );
  });

  it("cannot publish unresolved expiry and rolls a mismatched group back without losing slots", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    await assert.rejects(
      completeNativeDelegationReplay(db, 100),
      /reconciliation incomplete/,
    );
    const staged = await db
      .getRepository(ReplayNativeDelegationRegistration)
      .find();
    await assert.rejects(
      persistReconciledDelegationGroup(
        db,
        100,
        staged.map((r) => ({ ...r, expiry: 1234, token_id: "99" })),
      ),
      /does not match/,
    );
    assert.equal(staged.length, 1);
    assert.equal(
      (await db.getRepository(ReplayNativeDelegationRegistration).find())[0]
        .expiry,
      null,
    );
    assert.equal(await getLatestNFTDBlock(db), 10);
  });

  it("ordinary delegation scope updates do not invalidate token holding TDH", async () => {
    const changes = scan();
    changes.consolidations = [];
    await persistNftDelegations(db, 100, 2000, changes);
    assert.equal(
      (await db.getRepository(Delegation).find())[0].all_tokens,
      false,
    );
    assert.equal(
      (await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }))
        .tdh_needs_recalculation,
      false,
    );
    assert.equal(await getPendingTdhConsolidations(db.manager), null);
  });

  it("clears a successful consolidation recalculation without requiring a full TDH run", async () => {
    await persistNftDelegations(db, 100, 2000, scan());
    const pending = await getPendingTdhConsolidations(db.manager);
    assert.deepEqual(pending?.wallets, ["a", "b"]);
    const state = await db
      .getRepository(TransactionBlock)
      .findOneByOrFail({ id: 1 });
    assert.equal(state.tdh_needs_recalculation, false);
    assert.equal(needsTdhRecalculation(state), true);

    await completeTdhConsolidations(db.manager, pending);
    assert.equal(
      needsTdhRecalculation(
        await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }),
      ),
      false,
    );
  });

  it("preserves transaction repairs and interrupted full TDH runs after reconsolidation", async () => {
    await persistNftDelegations(db, 100, 2000, scan());
    const pending = await getPendingTdhConsolidations(db.manager);
    await db.getRepository(TransactionBlock).update(
      { id: 1 },
      {
        tdh_needs_recalculation: true,
        tdh_run_incomplete: true,
      },
    );
    await completeTdhConsolidations(db.manager, pending);
    const state = await db
      .getRepository(TransactionBlock)
      .findOneByOrFail({ id: 1 });
    assert.equal(state.tdh_needs_recalculation, true);
    assert.equal(state.tdh_run_incomplete, true);
    assert.equal(state.tdh_pending_consolidations, null);
    assert.equal(needsTdhRecalculation(state), true);

    state.tdh_needs_recalculation = false;
    assert.equal(needsTdhRecalculation(state), true);
    state.tdh_run_incomplete = false;
    assert.equal(needsTdhRecalculation(state), false);
  });

  it("retains pending wallets across a restart and a scan with no new changes", async () => {
    const competitor = await openCompetingConnection();
    competitor.close();
    await persistNftDelegations(db, 100, 2000, scan());
    const pending = await getPendingTdhConsolidations(db.manager);
    const options = db.options;
    if (options.type !== "better-sqlite3")
      throw new Error("Expected SQLite fixture");
    await db.destroy();
    db = await new DataSource({
      ...options,
      prepareDatabase: undefined,
    }).initialize();
    // A later scan can contain no new consolidation events. Its persisted
    // pending batch still supplies all wallets needed to retry the calculation.
    const noChanges = scan();
    noChanges.consolidations = [];
    await persistNftDelegations(db, 101, 2100, noChanges);
    assert.deepEqual(await getPendingTdhConsolidations(db.manager), pending);
    assert.equal(
      needsTdhRecalculation(
        await db.getRepository(TransactionBlock).findOneByOrFail({ id: 1 }),
      ),
      true,
    );
    await completeTdhConsolidations(db.manager, pending);
    assert.equal(await getPendingTdhConsolidations(db.manager), null);
  });

  it("does not clear a newer consolidation publication, even for the same wallets", async () => {
    await persistNftDelegations(db, 100, 2000, scan());
    const previous = await getPendingTdhConsolidations(db.manager);
    await persistNftDelegations(db, 101, 2100, scan());
    const latest = await getPendingTdhConsolidations(db.manager);
    assert.notEqual(latest?.revision, previous?.revision);
    await completeTdhConsolidations(db.manager, previous);
    assert.deepEqual(await getPendingTdhConsolidations(db.manager), latest);
  });

  it("queues removed consolidation links when a resumed incremental replay publishes", async () => {
    await persistNftDelegations(db, 100, 2000, scan(), 1, 0, true);
    await completeFixtureReplay(db, 100);
    await db
      .getRepository(TransactionBlock)
      .update({ id: 1 }, { tdh_needs_recalculation: false });
    await prepareNativeDelegationReplay(db);
    const removal = scan();
    removal.consolidations[0].type = EventType.REVOKE;
    await persistNftDelegations(db, 101, 2100, removal, 1, 0, true);
    assert.equal(await getPendingTdhConsolidations(db.manager), null);
    // Completion reads the durable shadow tables rather than this run's
    // in-memory events, which are unavailable after restarting the worker.
    await completeFixtureReplay(db, 101);
    const state = await db
      .getRepository(TransactionBlock)
      .findOneByOrFail({ id: 1 });
    assert.equal(state.tdh_needs_recalculation, false);
    assert.deepEqual(state.tdh_pending_consolidations?.wallets, ["a", "b"]);
    assert.equal(needsTdhRecalculation(state), true);
  });

  it("SQL preserves registration times and partial recalculation closes over old/current groups", async () => {
    await db.getRepository(Consolidation).clear();
    const pairs = [
      ["a", "b"],
      ["a", "c"],
      ["b", "c"],
      ["a", "d"],
      ["b", "d"],
    ];
    for (const [wallet1, wallet2] of pairs) {
      await db.getRepository(Consolidation).save({
        wallet1,
        wallet2,
        block: wallet2 === "d" ? 200 : 100,
        confirmed: true,
        wallet1_registered_at: 1792022400,
        wallet2_registered_at: 1792022400,
      });
    }
    assert.deepEqual(
      (
        await retrieveWalletConsolidations(db, "A", {
          activationTimestamp: Date.parse("2026-10-15T00:00:00Z") / 1000,
          maxWallets: 4,
          ungatedMaxWallets: 3,
          key: "test",
        })
      ).sort(),
      ["a", "b", "d"],
    );
    assert.deepEqual(
      await retrieveWalletConsolidations(db, "c", {
        activationTimestamp: Date.parse("2026-10-15T00:00:00Z") / 1000,
        maxWallets: 4,
        ungatedMaxWallets: 3,
        key: "test",
      }),
      ["c"],
    );
    // Only the wallet list is needed; raw SQL avoids inventing unrelated TDH fields.
    await db.query(
      "INSERT INTO tdh_consolidation (consolidation_key, wallets, balance, unique_memes, memes_cards_sets, tdh, boost, boosted_tdh, tdh__raw, tdh_rank, date, tdh_rank_memes, tdh_rank_gradients, tdh_rank_nextgen, genesis, nakamoto, boosted_memes_tdh, memes_tdh, memes_tdh__raw, memes_balance, boosted_gradients_tdh, gradients_tdh, gradients_tdh__raw, gradients_balance, boosted_nextgen_tdh, nextgen_tdh, nextgen_tdh__raw, nextgen_balance, block) VALUES ('c-e', '[\"c\",\"e\"]', 0,0,0,0,0,0,0,0, CURRENT_TIMESTAMP,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,100)",
    );
    assert.deepEqual(await expandAffectedConsolidationWallets(db, ["D"]), [
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });
});
