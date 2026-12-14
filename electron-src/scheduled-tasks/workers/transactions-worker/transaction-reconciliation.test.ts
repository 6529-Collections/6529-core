import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Transaction } from "../../../db/entities/ITransaction";
import {
  classifyReceiptTransaction,
  diffTransactions,
  excludeOrphansRepairedByIdentity,
  fetchRpcValueWithConfirmedAbsence,
  getTransactionIdentity,
  getTransactionTokenKeys,
  hasTransactionRepairs,
  isRpcLogRangeLimitError,
  isRetryableSqliteLockError,
  retryOnSqliteLock,
  scanRpcLogsBackward,
} from "./transaction-reconciliation";

const rpcBlockLimitError = Object.assign(
  new Error(
    'missing response for request (value=[{"error":{"code":-32602,"message":"call 1: query exceeds max block range 2000"},"id":null}])',
  ),
  { code: "BAD_DATA" },
);

function transaction(overrides: Partial<Transaction> = {}): Transaction {
  return {
    transaction: "0xhash",
    block: 100,
    transaction_date: 1_700_000_000,
    from_address: "0xfrom",
    to_address: "0xto",
    contract: "0xcontract",
    token_id: 1,
    token_count: 1,
    value: 0,
    primary_proceeds: 0,
    royalties: 0,
    gas_gwei: 0,
    gas_price: 0,
    gas_price_gwei: 0,
    gas: 0,
    eth_price_usd: 0,
    value_usd: 0,
    gas_usd: 0,
    ...overrides,
  };
}

describe("transaction reconciliation diff", () => {
  it("leaves chain-equivalent transactions untouched", () => {
    const chain = transaction();
    const local = transaction({ value: 2, royalties: 0.1 });

    const result = diffTransactions([chain], [local]);

    assert.deepEqual(result.unchanged, [local]);
    assert.equal(hasTransactionRepairs(result), false);
    assert.deepEqual(result.affectedTokens, []);
  });

  it("normalizes addresses and hashes when matching identities", () => {
    const chain = transaction({
      transaction: "0xABC",
      contract: "0xCONTRACT",
      from_address: "0xFROM",
      to_address: "0xTO",
    });
    const local = transaction({ transaction: "0xabc" });

    assert.equal(getTransactionIdentity(chain), getTransactionIdentity(local));
    assert.equal(diffTransactions([chain], [local]).unchanged.length, 1);
  });

  it("deduplicates affected contract and token pairs", () => {
    assert.deepEqual(
      getTransactionTokenKeys([
        transaction({ contract: "0xCONTRACT", token_id: 1 }),
        transaction({ transaction: "0xother", token_id: 1 }),
        transaction({ transaction: "0xthird", token_id: 2 }),
      ]),
      [
        { contract: "0xcontract", tokenId: 1 },
        { contract: "0xcontract", tokenId: 2 },
      ],
    );
  });

  it("never deletes an orphan identity that a canonical repair replaces", () => {
    const stale = transaction({ block: 100, token_count: 1 });
    const canonical = transaction({ block: 101, token_count: 2 });
    const unrelatedOrphan = transaction({ transaction: "0xorphan" });

    assert.deepEqual(
      excludeOrphansRepairedByIdentity(
        [stale, unrelatedOrphan],
        [canonical]
      ),
      [unrelatedOrphan]
    );
  });

  it("deletes a case-different database identity before inserting its canonical repair", () => {
    const stale = transaction({ transaction: "0xABC" });
    const canonical = transaction({ transaction: "0xabc" });

    assert.deepEqual(
      excludeOrphansRepairedByIdentity([stale], [canonical]),
      [stale]
    );
  });

  it("classifies missing, inconsistent, and orphaned transactions", () => {
    const missing = transaction({ transaction: "0xmissing", token_id: 1 });
    const inconsistentChain = transaction({
      transaction: "0xchanged",
      token_id: 2,
      token_count: 3,
    });
    const inconsistentLocal = transaction({
      transaction: "0xchanged",
      token_id: 2,
      token_count: 1,
    });
    const orphaned = transaction({
      transaction: "0xorphaned",
      token_id: 3,
    });

    const result = diffTransactions(
      [missing, inconsistentChain],
      [inconsistentLocal, orphaned]
    );

    assert.deepEqual(result.missing, [missing]);
    assert.deepEqual(result.inconsistent, [
      { local: inconsistentLocal, chain: inconsistentChain },
    ]);
    assert.deepEqual(result.orphaned, [orphaned]);
    assert.deepEqual(result.affectedTokens, [
      { contract: "0xcontract", tokenId: 1 },
      { contract: "0xcontract", tokenId: 2 },
      { contract: "0xcontract", tokenId: 3 },
    ]);
    assert.equal(hasTransactionRepairs(result), true);
  });

  it("treats receipts without decodable transfers as inconclusive", () => {
    assert.deepEqual(
      classifyReceiptTransaction(transaction(), [], 100, 200, 500),
      { status: "inconclusive" }
    );
  });

  it("distinguishes true orphans from omitted and relocated transfers", () => {
    const local = transaction();
    const otherTransfer = transaction({ token_id: 2 });

    assert.deepEqual(
      classifyReceiptTransaction(local, [otherTransfer], 100, 200, 500),
      { status: "orphaned" }
    );

    const omitted = transaction({ block: 150 });
    assert.deepEqual(
      classifyReceiptTransaction(local, [omitted], 100, 200, 500),
      { status: "omitted", canonical: omitted }
    );

    const relocated = transaction({ block: 90 });
    assert.deepEqual(
      classifyReceiptTransaction(local, [relocated], 100, 200, 500),
      { status: "relocated", canonical: relocated }
    );

    const beyondCheckpoint = transaction({ block: 501 });
    assert.deepEqual(
      classifyReceiptTransaction(local, [beyondCheckpoint], 100, 200, 500),
      { status: "beyond-checkpoint", canonical: beyondCheckpoint }
    );
  });

  it("recognizes provider log-result limit errors", () => {
    assert.equal(isRpcLogRangeLimitError(rpcBlockLimitError), true);
    assert.equal(
      isRpcLogRangeLimitError({
        info: { error: { code: -32005, message: "query limit" } },
      }),
      true
    );
    assert.equal(
      isRpcLogRangeLimitError(
        new Error("Log response size exceeded the provider result limit")
      ),
      true
    );
    assert.equal(
      isRpcLogRangeLimitError(new Error("network unavailable")),
      false
    );
    assert.equal(
      isRpcLogRangeLimitError(new Error("Too Many Requests")),
      false
    );
    assert.equal(
      isRpcLogRangeLimitError(new Error("too many concurrent requests")),
      false
    );
  });

  it("retries the rejected repair range and walks back without gaps or overlaps", async () => {
    const firstBlock = 26_590_273;
    const lastBlock = 26_615_273;
    const calls: [number, number][] = [];
    const completed: [number, number][] = [];
    const scan = scanRpcLogsBackward<[number, number]>(
      firstBlock,
      lastBlock,
      25_001,
      async (fromBlock, toBlock) => {
        calls.push([fromBlock, toBlock]);
        if (toBlock - fromBlock + 1 > 2_000) throw rpcBlockLimitError;
        return [[fromBlock, toBlock]];
      },
    );

    for await (const logs of scan) {
      completed.push(...logs);
    }

    assert.deepEqual(calls[0], [firstBlock, lastBlock]);
    assert.equal(completed[0]?.[1], lastBlock);
    assert.equal(completed.at(-1)?.[0], firstBlock);
    for (const [index, [fromBlock, toBlock]] of completed.entries()) {
      assert.ok(toBlock - fromBlock + 1 <= 2_000);
      if (index > 0) assert.equal(toBlock, completed[index - 1][0] - 1);
    }
    const firstSuccessfulCall = calls.findIndex(
      ([fromBlock, toBlock]) => toBlock - fromBlock + 1 <= 2_000,
    );
    assert.deepEqual(calls.slice(firstSuccessfulCall), completed);
  });

  it("stops on an unrelated RPC error after a successful range", async () => {
    const timeout = new Error("request timeout");
    const calls: [number, number][] = [];
    const failingScan = scanRpcLogsBackward(
      100,
      200,
      40,
      async (fromBlock, toBlock) => {
        calls.push([fromBlock, toBlock]);
        if (toBlock === 200) return [toBlock];
        throw timeout;
      },
    );

    assert.deepEqual(await failingScan.next(), { value: [200], done: false });
    await assert.rejects(failingScan.next(), (error) => error === timeout);
    assert.equal((await failingScan.next()).done, true);
    assert.deepEqual(calls, [[161, 200], [121, 160]]);
  });

  it("propagates a range limit at a single block", async () => {
    const limitScan = scanRpcLogsBackward(100, 101, 2, async () => {
      throw rpcBlockLimitError;
    });
    await assert.rejects(limitScan.next(), (error) => error === rpcBlockLimitError);
  });

  it("confirms a missing receipt only after every lookup returns null", async () => {
    let attempts = 0;
    const absent = await fetchRpcValueWithConfirmedAbsence(
      async () => {
        attempts++;
        return null;
      },
      3,
      async () => {},
    );

    assert.deepEqual(absent, { status: "absent" });
    assert.equal(attempts, 3);

    const receipt = { hash: "0xcanonical" };
    let responses = 0;
    const present = await fetchRpcValueWithConfirmedAbsence(
      async () => (++responses === 1 ? null : receipt),
      3,
      async () => {},
    );
    assert.deepEqual(present, { status: "present", value: receipt });
  });

  it("does not treat RPC failures as proof that a receipt is absent", async () => {
    const rpcError = new Error("network unavailable");
    let attempt = 0;
    await assert.rejects(
      fetchRpcValueWithConfirmedAbsence(
        async () => {
          attempt++;
          if (attempt === 2) {
            throw rpcError;
          }
          return null;
        },
        3,
        async () => {},
      ),
      rpcError,
    );
  });

  it("retries SQLite lock failures without retrying unrelated errors", async () => {
    let attempts = 0;
    await retryOnSqliteLock(
      async () => {
        attempts++;
        if (attempts === 1) {
          throw new Error("SQLITE_BUSY: database table is locked");
        }
      },
      2,
      0,
      "Test operation"
    );
    assert.equal(attempts, 2);
    assert.equal(
      isRetryableSqliteLockError(new Error("database is locked")),
      true
    );
    assert.equal(isRetryableSqliteLockError({ code: "SQLITE_BUSY" }), true);

    const unrelatedError = new Error("disk I/O error");
    await assert.rejects(
      retryOnSqliteLock(
        async () => {
          throw unrelatedError;
        },
        2,
        0,
        "Test operation"
      ),
      unrelatedError
    );

    let exhaustedAttempts = 0;
    await assert.rejects(
      retryOnSqliteLock(
        async () => {
          exhaustedAttempts++;
          throw new Error("database is locked");
        },
        2,
        0,
        "Test operation"
      ),
      /Test operation failed after 2 retries/
    );
    assert.equal(exhaustedAttempts, 2);
  });
});
