import {
  loadChainWalletGroups,
  type ChainTdhSource,
} from "./chain-wallet-groups";

export interface ConsolidationSettingsRequest {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly chain?: ChainTdhSource;
  readonly chainConfigurationError?: string;
}
export interface ConsolidationPolicy {
  readonly activationTimestamp: number;
  readonly maxWallets: number;
  readonly ungatedMaxWallets: number;
  readonly key: string;
  readonly chainWalletGroups?: ReadonlyMap<string, readonly string[]>;
  readonly chainSnapshotHeight?: number;
}

export function parseConsolidationPolicy(
  settings: unknown,
  settingsUrl: string,
): ConsolidationPolicy {
  const value =
    settings && typeof settings === "object"
      ? Reflect.get(settings, "consolidation")
      : null;
  const cutoff: unknown =
    value && typeof value === "object"
      ? Reflect.get(value, "four_wallet_activation_at")
      : null;
  if (
    typeof cutoff !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.000)?Z$/.test(cutoff)
  )
    throw new Error("Backend consolidation policy is unavailable or invalid");
  const maxWallets = Reflect.get(value, "max_wallets");
  const ungatedMaxWallets = Reflect.get(value, "ungated_max_wallets");
  if (
    typeof maxWallets !== "number" ||
    !Number.isSafeInteger(maxWallets) ||
    maxWallets < 2 ||
    typeof ungatedMaxWallets !== "number" ||
    !Number.isSafeInteger(ungatedMaxWallets) ||
    ungatedMaxWallets < 2 ||
    ungatedMaxWallets > maxWallets
  )
    throw new Error(
      "Backend consolidation wallet limits are unavailable or invalid",
    );
  const activationMs = Date.parse(cutoff);
  const normalized = cutoff.endsWith(".000Z")
    ? cutoff
    : cutoff.replace(/Z$/, ".000Z");
  if (
    !Number.isFinite(activationMs) ||
    new Date(activationMs).toISOString() !== normalized
  )
    throw new Error("Backend consolidation policy is invalid");
  return {
    activationTimestamp: activationMs / 1000,
    maxWallets,
    ungatedMaxWallets,
    key: `${settingsUrl}:${normalized}:${maxWallets}:${ungatedMaxWallets}`,
  };
}

/** One fresh snapshot per calculation, with no production-date fallback. */
export async function loadConsolidationPolicy(
  request: ConsolidationSettingsRequest | undefined,
  onChainSnapshotStart?: () => void,
): Promise<ConsolidationPolicy> {
  if (!request)
    throw new Error("Selected backend settings request is not configured");
  if (request.chainConfigurationError)
    throw new Error(request.chainConfigurationError);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(request.url, {
      headers: request.headers,
      signal: controller.signal,
    });
    if (!response.ok)
      throw new Error(`Backend settings request failed (${response.status})`);
    const policy = parseConsolidationPolicy(await response.json(), request.url);
    if (!request.chain) return policy;
    onChainSnapshotStart?.();
    const chain = await loadChainWalletGroups(request.chain, policy.maxWallets);
    return {
      ...policy,
      key: `${policy.key}:6529-chain:${request.chain.network}:${chain.height}:${chain.root}`,
      chainWalletGroups: chain.walletGroups,
      chainSnapshotHeight: chain.height,
    };
  } finally {
    clearTimeout(timeout);
  }
}
