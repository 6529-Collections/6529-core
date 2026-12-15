import Database from "better-sqlite3";
import {
  linkSync,
  mkdtempSync,
  openSync,
  closeSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { LegacyStorageResult } from "../../shared/legacy-storage";

// Use exact historical table names. The same database also holds seed wallets.
const archiveTables = [
  "transactions",
  "transactions_blocks",
  "nft_owners",
  "nfts",
  "delegations",
  "consolidations",
  "nft_delegation_blocks",
  "consolidations_replay",
  "delegations_replay",
  "nft_delegation_replay_blocks",
  "native_delegation_registrations",
  "native_delegation_registrations_replay",
  "nft_delegation_recovery_points",
  "tdh",
  "tdh_consolidation",
  "tdh_blocks",
  "tdh_merkle_root",
];
// RPC settings can include credentials. Neither settings nor migration metadata
// belongs in the archive.
const retiredTables = [...archiveTables, "rpc_providers", "core_migration"];
const pendingTable = "legacy_index_compaction_pending";

function inspectTables(db: Database.Database) {
  const tables = new Set(
    db
      .prepare<
        [],
        string
      >("SELECT name FROM sqlite_schema WHERE type = 'table'")
      .pluck()
      .all(),
  );
  return {
    retired: retiredTables.filter((name) => tables.has(name)),
    archive: archiveTables.filter((name) => tables.has(name)),
    compactionPending: tables.has(pendingTable),
  };
}

function databaseBytes(db: Database.Database): number {
  return (
    Number(db.pragma("page_count", { simple: true })) *
    Number(db.pragma("page_size", { simple: true }))
  );
}

export function getLegacyStorage(
  databasePath: string,
): LegacyStorageResult["status"] {
  const db = new Database(databasePath, { readonly: true });
  try {
    const { retired, archive, compactionPending } = inspectTables(db);
    const hasLegacyData = retired.length > 0;
    let estimatedBytes = 0;
    if (hasLegacyData) {
      const placeholders = retired.map(() => "?").join(", ");
      estimatedBytes = Number(
        db
          .prepare(
            `
        SELECT COALESCE(SUM(pgsize), 0)
        FROM dbstat
        WHERE name IN (SELECT name FROM sqlite_schema WHERE tbl_name IN (${placeholders}))
      `,
          )
          .pluck()
          .get(...retired),
      );
    }
    if (hasLegacyData || compactionPending) {
      estimatedBytes +=
        Number(db.pragma("freelist_count", { simple: true })) *
        Number(db.pragma("page_size", { simple: true }));
    }
    return {
      hasLegacyData,
      canExport: archive.length > 0,
      compactionPending,
      estimatedBytes,
    };
  } finally {
    db.close();
  }
}

export function exportLegacyStorage(
  databasePath: string,
  destination: string,
): LegacyStorageResult["export"] {
  const db = new Database(databasePath, { fileMustExist: true });
  let stagingDirectory: string | undefined;
  try {
    const { archive } = inspectTables(db);
    if (archive.length === 0)
      throw new Error("No legacy records are available to export");

    // Prefer the system temp directory. Hard links require the staging file and
    // destination to be on the same volume.
    const destinationDirectory = path.dirname(destination);
    const tempDirectory = tmpdir();
    const stagingParent =
      statSync(tempDirectory).dev === statSync(destinationDirectory).dev
        ? tempDirectory
        : destinationDirectory;
    stagingDirectory = mkdtempSync(
      path.join(stagingParent, ".classic-export-"),
    );
    const staged = path.join(stagingDirectory, "archive.sqlite");
    closeSync(openSync(staged, "wx", 0o600));
    db.prepare("ATTACH DATABASE ? AS archive").run(staged);
    db.transaction(() => {
      for (const name of archive) {
        db.exec(
          `CREATE TABLE archive."${name}" AS SELECT * FROM main."${name}"`,
        );
      }
    })();
    db.exec("DETACH DATABASE archive");
    db.close();
    // A hard link publishes the complete file without replacing an existing
    // file. On volumes without hard links, ask the user to select another drive.
    try {
      linkSync(staged, destination);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code &&
        ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV"].includes(code)
      ) {
        return { error: "unsupportedDestination" };
      }
      throw error;
    }
    return { fileName: path.basename(destination) };
  } finally {
    if (db.open) db.close();
    if (stagingDirectory) {
      try {
        rmSync(stagingDirectory, { recursive: true, force: true });
      } catch (error) {
        console.warn(
          "Could not remove the legacy export staging directory",
          error,
        );
      }
    }
  }
}

export function clearLegacyStorage(
  databasePath: string,
): LegacyStorageResult["clear"] {
  const db = new Database(databasePath, { fileMustExist: true });
  try {
    const before = databaseBytes(db);
    const needsCompaction = db
      .transaction(() => {
        const { retired, compactionPending } = inspectTables(db);
        if (retired.length === 0) return compactionPending;
        for (const name of retired) db.exec(`DROP TABLE "${name}"`);
        db.exec(
          `CREATE TABLE IF NOT EXISTS "${pendingTable}" (id INTEGER PRIMARY KEY)`,
        );
        return true;
      })
      .immediate();
    if (!needsCompaction) return { reclaimedBytes: 0 };

    // If vacuuming fails or is interrupted, the marker lets users retry compaction.
    db.exec("VACUUM");
    db.exec(`DROP TABLE "${pendingTable}"`);
    return { reclaimedBytes: Math.max(0, before - databaseBytes(db)) };
  } finally {
    db.close();
  }
}
