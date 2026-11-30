import { ethers } from "ethers";
import { setTimeout as wait } from "node:timers/promises";
import type { ContractCall } from "./delegation-registration-expiry";

const ARCHIVE_RPC = "https://eth.drpc.org";
const ARCHIVE_ATTEMPTS = 3;

function archiveRetryDelay(response: Response | undefined, attempt: number) {
  const header = response?.headers.get("retry-after");
  if (!header) return 500 * 2 ** attempt;
  const delay = /^\d+$/.test(header)
    ? Number(header) * 1_000
    : Date.parse(header) - Date.now();
  return Number.isFinite(delay)
    ? Math.min(5_000, Math.max(0, delay))
    : 500 * 2 ** attempt;
}

async function readArchive(
  fetchArchive: typeof fetch,
  call: { to: string; data: string },
  blockHash: string,
): Promise<string> {
  for (let attempt = 0; attempt < ARCHIVE_ATTEMPTS; attempt++) {
    const canRetry = attempt + 1 < ARCHIVE_ATTEMPTS;
    let response: Response | undefined;
    let body;
    try {
      response = await fetchArchive(ARCHIVE_RPC, {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "eth_call",
          params: [call, { blockHash, requireCanonical: true }],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) body = await response.json();
    } catch (error) {
      if (
        !canRetry ||
        !(error instanceof Error) ||
        !["TypeError", "TimeoutError", "AbortError"].includes(error.name)
      )
        throw error;
      await wait(archiveRetryDelay(response, attempt));
      continue;
    }
    if (!response.ok) {
      if (canRetry && (response.status === 429 || response.status >= 500)) {
        await response.body?.cancel().catch(() => {});
        await wait(archiveRetryDelay(response, attempt));
        continue;
      }
      throw new Error(
        `Historical delegation archive returned HTTP ${response.status}`,
      );
    }
    if (
      canRetry &&
      (body?.error?.code === 429 || body?.error?.code === -32005)
    ) {
      await wait(archiveRetryDelay(response, attempt));
      continue;
    }
    if (body?.error || typeof body?.result !== "string")
      throw new Error(
        "Historical delegation archive could not read the canonical block",
      );
    return body.result;
  }
  throw new Error("Historical delegation archive retry limit exceeded");
}

/** Use the selected node unless it has pruned the requested historical state. */
export function createHistoricalDelegationCall(
  provider: Pick<ethers.JsonRpcProvider, "send" | "getBlock">,
  fetchArchive = fetch,
): ContractCall {
  const prunedBlocks = new Set<number>();
  return async (to, data, block) => {
    const call = { to, data };
    if (!prunedBlocks.has(block)) {
      try {
        return await provider.send("eth_call", [
          call,
          ethers.toQuantity(block),
        ]);
      } catch (error) {
        const info = error as {
          info?: { error?: { code?: number; message?: string } };
          message?: string;
        };
        const rpcError = info?.info?.error;
        if (
          rpcError?.code !== 4444 &&
          !/pruned history|historical state unavailable|missing trie node/i.test(
            rpcError?.message ?? info?.message ?? "",
          )
        )
          throw error;
        prunedBlocks.add(block);
      }
    }
    // Only public NFTDelegation calls go to the fallback. Use the selected
    // Ethereum node's canonical block hash, never an unpinned archive read.
    const anchor = await provider.getBlock(block);
    if (anchor?.number !== block || !anchor.hash)
      throw new Error("Missing Ethereum block hash for historical delegation");
    return readArchive(fetchArchive, call, anchor.hash);
  };
}
