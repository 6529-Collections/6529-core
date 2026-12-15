import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs, { mkdtempSync, rmSync, statSync } from "node:fs";
import { buildSync } from "esbuild";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import Database from "better-sqlite3";
import { Wallet, verifyMessage } from "ethers";
import { DataSource } from "typeorm";
import { decryptData } from "../../shared/encrypt";
import { SeedWallet } from "./entities/ISeedWallet";
import {
  clearLegacyStorage,
  exportLegacyStorage,
  getLegacyStorage,
} from "./legacy-storage";
import { encryptSeedWalletSecrets } from "./seed-wallet-secrets";

function fixture(t: TestContext) {
  const directory = mkdtempSync(path.join(os.tmpdir(), "classic-storage-"));
  const stores: DataSource[] = [];
  t.after(async () => {
    for (const store of stores) {
      if (store.isInitialized) await store.destroy();
    }
    rmSync(directory, { recursive: true, force: true });
  });
  const database = path.join(directory, "database.sqlite");
  const walletStore = async () => {
    const store = await new DataSource({
      type: "better-sqlite3",
      database,
      entities: [SeedWallet],
      synchronize: true,
    }).initialize();
    stores.push(store);
    return store;
  };
  return {
    directory,
    database,
    archive: path.join(directory, "archive.sqlite"),
    walletStore,
  };
}

test("fresh wallet storage has no indexing tables to export or clear", async (t) => {
  const { database, walletStore } = fixture(t);
  const store = await walletStore();
  await store.destroy();
  assert.deepEqual(getLegacyStorage(database), {
    hasLegacyData: false,
    canExport: false,
    compactionPending: false,
    estimatedBytes: 0,
  });
  assert.deepEqual(clearLegacyStorage(database), { reclaimedBytes: 0 });
});

test("upgrading preserves legacy tables until cleanup, and a saved wallet still unlocks and signs", async (t) => {
  const { database, archive, walletStore } = fixture(t);
  const password = "disposable test password";
  const wallet = Wallet.createRandom();
  assert.ok(wallet.mnemonic);
  const secrets = await encryptSeedWalletSecrets(
    wallet.address,
    wallet.mnemonic.phrase,
    wallet.privateKey,
    password,
  );
  const original = await walletStore();
  await original.manager.insert(SeedWallet, {
    name: "Test wallet",
    address: wallet.address,
    imported: true,
    ...secrets,
  });
  await original.destroy();

  const oldDatabase = new Database(database);
  oldDatabase.exec(`
    CREATE TABLE transactions (id INTEGER PRIMARY KEY, payload BLOB);
    INSERT INTO transactions VALUES (1, zeroblob(131072));
    CREATE TABLE native_delegation_registrations_replay (id INTEGER);
    INSERT INTO native_delegation_registrations_replay VALUES (123);
    CREATE TABLE rpc_providers (url TEXT);
    INSERT INTO rpc_providers VALUES ('https://rpc.example/secret');
    CREATE TABLE unrelated_data (id INTEGER);
    INSERT INTO unrelated_data VALUES (42);
  `);
  oldDatabase.close();

  const upgraded = await walletStore();
  assert.equal(getLegacyStorage(database).canExport, true);
  assert.ok(getLegacyStorage(database).estimatedBytes >= 131072);

  const before = statSync(database).size;
  assert.deepEqual(exportLegacyStorage(database, archive), {
    fileName: "archive.sqlite",
  });
  assert.throws(() => exportLegacyStorage(database, archive), /exist/i);
  assert.throws(() => exportLegacyStorage(database, database), /exist/i);
  const exported = new Database(archive, { readonly: true });
  try {
    assert.deepEqual(
      exported
        .prepare(
          "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
        )
        .pluck()
        .all(),
      ["native_delegation_registrations_replay", "transactions"],
    );
    assert.equal(
      exported
        .prepare("SELECT length(payload) FROM transactions")
        .pluck()
        .get(),
      131072,
    );
  } finally {
    exported.close();
  }

  const cleared = clearLegacyStorage(database);
  assert.ok(cleared.reclaimedBytes >= 131072);
  assert.equal(cleared.reclaimedBytes, before - statSync(database).size);
  assert.equal(getLegacyStorage(database).hasLegacyData, false);
  assert.equal(
    await upgraded
      .query("SELECT id FROM unrelated_data")
      .then((rows) => rows[0].id),
    42,
  );

  const saved = await upgraded.manager.findOneByOrFail(SeedWallet, {
    address: wallet.address,
  });
  assert.equal(saved.private_key, secrets.private_key);
  assert.equal(saved.mnemonic, secrets.mnemonic);
  const key = await decryptData(saved.address, saved.private_key, password);
  const signer = new Wallet(key);
  const message = "Classic wallet after legacy storage cleanup";
  assert.equal(
    verifyMessage(message, await signer.signMessage(message)),
    wallet.address,
  );
});

test("an interrupted cleanup can resume compaction without recreating old tables", (t) => {
  const { database } = fixture(t);
  const db = new Database(database);
  db.exec(`
    CREATE TABLE legacy_index_compaction_pending (id INTEGER PRIMARY KEY);
    CREATE TABLE junk (data BLOB);
    INSERT INTO junk VALUES (zeroblob(65536));
    DROP TABLE junk;
  `);
  db.close();
  assert.equal(getLegacyStorage(database).compactionPending, true);
  assert.ok(clearLegacyStorage(database).reclaimedBytes >= 65536);
  assert.equal(getLegacyStorage(database).compactionPending, false);
});

test("the legacy size excludes free space elsewhere in the database", (t) => {
  const { database } = fixture(t);
  const local = new Database(database);
  try {
    local.exec("CREATE TABLE transactions (id INTEGER)");
    const size = getLegacyStorage(database).estimatedBytes;
    assert.ok(size > 0);
    local.exec(`
      CREATE TABLE scratch (data BLOB);
      INSERT INTO scratch VALUES (zeroblob(131072));
      DROP TABLE scratch;
    `);
    assert.ok(Number(local.pragma("freelist_count", { simple: true })) > 0);
    assert.equal(getLegacyStorage(database).estimatedBytes, size);
  } finally {
    local.close();
  }
});

test("export reports unsupported destinations and removes the staged archive", (t) => {
  const { database, archive } = fixture(t);
  const local = new Database(database);
  local.exec("CREATE TABLE transactions (id INTEGER)");
  local.close();
  let stagedPath: fs.PathLike | undefined;
  t.mock.method(fs, "linkSync", (staged: fs.PathLike) => {
    stagedPath = staged;
    throw Object.assign(new Error("volume does not support hard links"), {
      code: "ENOTSUP",
    });
  });
  assert.deepEqual(exportLegacyStorage(database, archive), {
    error: "unsupportedDestination",
  });
  assert.ok(stagedPath);
  assert.equal(fs.existsSync(stagedPath), false);
  assert.equal(fs.existsSync(archive), false);
});

test("the bundled main entry starts the storage worker and reports worker errors", (t) => {
  const { directory, database, archive } = fixture(t);
  const local = new Database(database);
  local.exec(`
    CREATE TABLE seed_wallets (id INTEGER);
    INSERT INTO seed_wallets VALUES (9);
    CREATE TABLE transactions (data BLOB);
    INSERT INTO transactions VALUES (zeroblob(65536));
  `);
  local.close();

  const mainDirectory = path.join(directory, "main", "electron-src");
  const mainEntry = path.join(mainDirectory, "index.js");
  const workerEntry = path.join(
    mainDirectory,
    "db",
    "legacy-storage-worker.js",
  );
  const bundleOptions = {
    bundle: true,
    platform: "node",
    format: "cjs",
  } as const;

  buildSync({
    ...bundleOptions,
    external: ["better-sqlite3"],
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        const assert = require("node:assert/strict");
        const { runLegacyStorage } = require("./electron-src/legacy-storage-runner.ts");
        const [database, archive] = process.argv.slice(2);
        (async () => {
          assert.equal((await runLegacyStorage(database, { action: "status" })).hasLegacyData, true);
          assert.equal((await runLegacyStorage(database, { action: "export", destination: archive })).fileName, "archive.sqlite");
          assert.ok((await runLegacyStorage(database, { action: "clear" })).reclaimedBytes > 0);
          assert.equal((await runLegacyStorage(database, { action: "status" })).hasLegacyData, false);
          await assert.rejects(runLegacyStorage(database + ".missing", { action: "status" }), /unable to open|does not exist/i);
        })().catch((error) => { console.error(error); process.exitCode = 1; });
      `,
    },
    outfile: mainEntry,
  });
  buildSync({
    ...bundleOptions,
    external: ["better-sqlite3"],
    entryPoints: ["electron-src/db/legacy-storage-worker.ts"],
    outfile: workerEntry,
  });

  execFileSync(process.execPath, [mainEntry, database, archive], {
    env: { ...process.env, NODE_PATH: path.resolve("node_modules") },
  });
  const retained = new Database(database, { readonly: true });
  assert.equal(
    retained.prepare("SELECT id FROM seed_wallets").pluck().get(),
    9,
  );
  retained.close();
});
