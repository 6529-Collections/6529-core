import { ethers } from "ethers";
import type { ContractCall } from "./delegation-registration-expiry";

const ARCHIVE_RPC = "https://eth.drpc.org";

/** Use the selected node unless it has pruned the requested historical state. */
export function createHistoricalDelegationCall(
  provider: Pick<ethers.JsonRpcProvider, "send" | "getBlock">,
  fetchArchive = fetch,
): ContractCall {
  let primaryPruned = false;
  return async (to, data, block) => {
    const call = { to, data };
    if (!primaryPruned) {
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
        primaryPruned = true;
      }
    }
    // Only public NFTDelegation calls go to the fallback. Use the selected
    // Ethereum node's canonical block hash, never an unpinned archive read.
    const anchor = await provider.getBlock(block);
    if (anchor?.number !== block || !anchor.hash)
      throw new Error("Missing Ethereum block hash for historical delegation");
    const response = await fetchArchive(ARCHIVE_RPC, {
      method: "POST",
      redirect: "error",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "eth_call",
        params: [call, { blockHash: anchor.hash, requireCanonical: true }],
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok)
      throw new Error(
        `Historical delegation archive returned HTTP ${response.status}`,
      );
    const body = await response.json();
    if (body?.error || typeof body?.result !== "string")
      throw new Error(
        "Historical delegation archive could not read the canonical block",
      );
    return body.result;
  };
}
