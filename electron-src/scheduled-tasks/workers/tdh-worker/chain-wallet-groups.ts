export interface ChainTdhSource {
  readonly url: string;
  readonly network: string;
}

const HEX_ADDRESS = /^0x[0-9a-f]{40}$/;
const HEX_HASH = /^0x[0-9a-f]{64}$/;

export function getChainTdhSource(
  config: Record<string, unknown>,
): ChainTdhSource | undefined {
  const enabled = config.CORE_TDH_6529_CHAIN_ENABLED;
  if (enabled === "false" || enabled === undefined) return undefined;
  if (enabled !== "true")
    throw new Error("CORE_TDH_6529_CHAIN_ENABLED must be true or false");
  if (
    typeof config.CORE_TDH_6529_CHAIN_URL !== "string" ||
    !URL.canParse(config.CORE_TDH_6529_CHAIN_URL)
  )
    throw new Error(
      "CORE_TDH_6529_CHAIN_URL must be a valid HTTPS gateway URL",
    );
  const url = new URL(config.CORE_TDH_6529_CHAIN_URL);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw new Error(
      "CORE_TDH_6529_CHAIN_URL must be a public HTTPS gateway URL",
    );
  const network = config.CORE_TDH_6529_CHAIN_NETWORK;
  if (typeof network !== "string" || !HEX_HASH.test(network.toLowerCase()))
    throw new Error(
      "CORE_TDH_6529_CHAIN_NETWORK must be the expected 32-byte network id",
    );
  return { url: url.href.replace(/\/+$/, ""), network: network.toLowerCase() };
}

/** A calculation uses one finalized state for all wallet membership lookups. */
export async function loadChainWalletGroups(
  source: ChainTdhSource,
  maxWallets: number,
  fetchPage = fetch,
) {
  const read = async (path: string) => {
    const response = await fetchPage(source.url + path, {
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
      headers: { accept: "application/json" },
    });
    if (!response.ok)
      throw new Error(`6529 chain gateway request failed (${response.status})`);
    return await response.json();
  };
  const status = (await read("/v1/status"))?.data;
  const finalized = status?.finalized;
  const height = finalized?.height;
  const root =
    typeof finalized?.root === "string" ? finalized.root.toLowerCase() : "";
  if (
    status?.ready !== true ||
    finalized?.at !== "finalized" ||
    finalized?.network?.toLowerCase() !== source.network ||
    !Number.isSafeInteger(height) ||
    height < 1 ||
    !HEX_HASH.test(root)
  )
    throw new Error(
      "6529 chain gateway did not provide the expected finalized state",
    );

  const walletGroups = new Map<string, readonly string[]>();
  const principals = new Set<string>();
  const cursors = new Set<string>();
  let cursor: string | null = null;
  do {
    const params = new URLSearchParams({
      height: String(height),
      network: source.network,
      limit: "500",
    });
    if (cursor !== null) params.set("after", cursor);
    const page = await read(`/v1/identities?${params}`);
    const stamp = page?.read;
    if (
      stamp?.height !== height ||
      stamp.at !== "finalized" ||
      stamp.network?.toLowerCase() !== source.network ||
      stamp.root?.toLowerCase() !== root ||
      !Array.isArray(page.data) ||
      !(
        page.next === null ||
        (typeof page.next === "string" && page.next && !cursors.has(page.next))
      )
    )
      throw new Error(
        "6529 identity page does not match the finalized snapshot",
      );
    for (const identity of page.data) {
      const principal =
        typeof identity?.principalId === "string"
          ? identity.principalId.toLowerCase()
          : "";
      if (
        !HEX_HASH.test(principal) ||
        principals.has(principal) ||
        typeof identity.status !== "string" ||
        (identity.mergedInto != null &&
          (typeof identity.mergedInto !== "string" ||
            !HEX_HASH.test(identity.mergedInto.toLowerCase()))) ||
        !Array.isArray(identity.wallets)
      )
        throw new Error(
          "Invalid or duplicate identity in the 6529 chain snapshot",
        );
      principals.add(principal);
      if (identity.mergedInto || identity.status.toLowerCase() !== "active")
        continue;
      if (identity.wallets.length > maxWallets)
        throw new Error(
          "6529 chain wallet group exceeds the backend consolidation limit",
        );
      const wallets: string[] = identity.wallets.map((wallet: unknown) =>
        typeof wallet === "string" ? wallet.toLowerCase() : "",
      );
      wallets.sort();
      for (const wallet of wallets) {
        if (!HEX_ADDRESS.test(wallet) || walletGroups.has(wallet))
          throw new Error(
            "Invalid or duplicate wallet in the 6529 chain snapshot",
          );
        walletGroups.set(wallet, wallets);
      }
    }
    cursor = page.next;
    if (cursor !== null) cursors.add(cursor);
  } while (cursor !== null);
  if (!walletGroups.size)
    throw new Error("No wallets found in the finalized 6529 chain snapshot");
  return { height, root, walletGroups };
}
