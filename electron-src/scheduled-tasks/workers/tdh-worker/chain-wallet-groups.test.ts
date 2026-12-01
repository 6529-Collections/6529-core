import assert from "node:assert/strict";
import { test } from "node:test";
import {
  getChainTdhSource,
  loadChainWalletGroups,
} from "./chain-wallet-groups";
import { getTdhCheckpointWaitingMessage } from "./tdh-readiness";
import { NFT_DELEGATION_FREEZE_BLOCK } from "../../../../electron-constants";

const hex = (byte: string, length: number) => "0x" + byte.repeat(length);
const network = hex("ab", 32);
const root = hex("cd", 32);
const source = { url: "https://node.example", network };
const stamp = { network, root, height: 500, at: "finalized" };

test("the 6529 chain source defaults off and requires an explicit gateway and network", () => {
  assert.equal(getChainTdhSource({}), undefined);
  assert.equal(
    getChainTdhSource({ CORE_TDH_6529_CHAIN_ENABLED: "false" }),
    undefined,
  );
  assert.throws(
    () => getChainTdhSource({ CORE_TDH_6529_CHAIN_ENABLED: "true" }),
    /CORE_TDH_6529_CHAIN_URL/,
  );
  assert.throws(
    () =>
      getChainTdhSource({
        CORE_TDH_6529_CHAIN_ENABLED: "true",
        CORE_TDH_6529_CHAIN_NETWORK: network,
        CORE_TDH_6529_CHAIN_URL: "invalid URL",
      }),
    /CORE_TDH_6529_CHAIN_URL/,
  );
  assert.throws(
    () =>
      getChainTdhSource({
        CORE_TDH_6529_CHAIN_ENABLED: "true",
        CORE_TDH_6529_CHAIN_URL: source.url,
      }),
    /CORE_TDH_6529_CHAIN_NETWORK/,
  );
  assert.deepEqual(
    getChainTdhSource({
      CORE_TDH_6529_CHAIN_ENABLED: "true",
      CORE_TDH_6529_CHAIN_URL: source.url,
      CORE_TDH_6529_CHAIN_NETWORK: network,
    }),
    source,
  );
});

test("all identity pages use the same finalized height and produce sorted wallet groups", async () => {
  const [a, b, c] = [hex("11", 20), hex("22", 20), hex("33", 20)];
  const requests: string[] = [];
  const signals = new Set<AbortSignal>();
  const fetchPage: typeof fetch = async (input, options) => {
    assert.ok(options?.signal);
    signals.add(options.signal);
    const url = new URL(String(input));
    if (url.pathname === "/v1/status")
      return Response.json({ data: { ready: true, finalized: stamp } });
    assert.equal(url.searchParams.get("height"), "500");
    assert.equal(url.searchParams.get("network"), network);
    const after = url.searchParams.get("after") ?? "";
    requests.push(after);
    const identity = (principalId: string, wallets: string[]) => ({
      principalId,
      wallets,
      status: "active",
    });
    return after === ""
      ? Response.json({
          read: stamp,
          data: [identity(hex("01", 32), [b, a])],
          next: "page2",
        })
      : Response.json({
          read: stamp,
          data: [identity(hex("02", 32), [c])],
          next: null,
        });
  };
  const snapshot = await loadChainWalletGroups(source, 4, fetchPage);
  assert.equal(snapshot.height, 500);
  assert.equal(signals.size, 3);
  assert.deepEqual(requests, ["", "page2"]);
  assert.deepEqual(snapshot.walletGroups.get(a), [a, b]);
  assert.strictEqual(
    snapshot.walletGroups.get(a),
    snapshot.walletGroups.get(b),
  );
  assert.deepEqual(snapshot.walletGroups.get(c), [c]);
  await assert.rejects(
    loadChainWalletGroups(source, 1, fetchPage),
    /backend consolidation limit/,
  );
});

test("an invalid merge target cannot silently drop an active wallet group", async () => {
  const fetchPage: typeof fetch = async (input) =>
    String(input).endsWith("/v1/status")
      ? Response.json({ data: { ready: true, finalized: stamp } })
      : Response.json({
          read: stamp,
          data: [
            {
              principalId: hex("01", 32),
              wallets: [hex("11", 20)],
              status: "active",
              mergedInto: true,
            },
          ],
          next: null,
        });
  await assert.rejects(
    loadChainWalletGroups(source, 4, fetchPage),
    /Invalid or duplicate identity/,
  );
});

test("a page from a different state root cannot produce a partial wallet snapshot", async () => {
  const fetchPage: typeof fetch = async (input) =>
    String(input).endsWith("/v1/status")
      ? Response.json({ data: { ready: true, finalized: stamp } })
      : Response.json({
          read: { ...stamp, root: hex("ff", 32) },
          data: [],
          next: null,
        });
  await assert.rejects(
    loadChainWalletGroups(source, 4, fetchPage),
    /finalized snapshot/,
  );
});

test("TDH still requires the full Ethereum transaction checkpoint after the delegation freeze", () => {
  const freeze = NFT_DELEGATION_FREEZE_BLOCK;
  assert.equal(
    getTdhCheckpointWaitingMessage(freeze + 20, freeze + 20, freeze),
    null,
  );
  assert.match(
    getTdhCheckpointWaitingMessage(freeze + 20, freeze + 20, freeze - 1)!,
    /NFTDelegation/,
  );
  assert.match(
    getTdhCheckpointWaitingMessage(freeze + 20, freeze, freeze)!,
    /Transactions/,
  );
});
