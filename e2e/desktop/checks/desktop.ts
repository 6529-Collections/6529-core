// Desktop-only functions driven through the app's own preload bridge: the
// same IPC surface the renderer uses, so a narrowed preload or a moved main
// process has to keep these working.

import { accessSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";
import {
  DELETE_SEED_WALLET,
  GET_SEED_WALLET,
  GET_SEED_WALLETS,
  SEED_WALLET_TABLE,
} from "../../../electron-constants";
import { encryptSeedWalletSecrets } from "../../../electron-src/db/seed-wallet-secrets";
import { decryptData, getEncryptionVersion } from "../../../shared/encrypt";
import { SEED_WALLET_CONNECTION_STORE } from "../../../renderer/wagmiConfig/seedWalletConnectionState";
import type { ElectronSeedConnector } from "../../../shared/preload-types";
import { waitFor } from "../lib/app";
import { assert, skip } from "../lib/report";
import { apiGet, bridge, sendSync, type SuiteContext } from "./context";
import { expectRendered } from "./pages";

// Hardhat's published test account; never holds value.
const TEST_MNEMONIC = "test test test test test test test test test test test junk";
const WALLET_PASSWORD = "function-suite-password-1";

async function insertSavedWalletFixture(profileDir: string, imported: boolean) {
  // Only wallet fixtures need Node's SQLite module. Core's Node 20 types predate it.
  const { DatabaseSync } = createRequire(__filename)("node:sqlite");
  const wallet = ethers.Wallet.createRandom();
  assert(wallet.mnemonic, "fixture wallet has no recovery phrase");
  const secrets = await encryptSeedWalletSecrets(
    wallet.address,
    wallet.mnemonic.phrase,
    wallet.privateKey,
    WALLET_PASSWORD,
  );
  const databasePath = path.join(profileDir, "database.sqlite");
  accessSync(databasePath);
  const database = new DatabaseSync(databasePath);
  try {
    database.exec("PRAGMA busy_timeout = 5000");
    database.prepare(`
      INSERT INTO ${SEED_WALLET_TABLE} (address, address_hashed, name, mnemonic, private_key, imported)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      wallet.address,
      secrets.address_hashed,
      `Function suite wallet ${wallet.address}`,
      secrets.mnemonic,
      secrets.private_key,
      Number(imported),
    );
    return wallet.address;
  } finally {
    database.close();
  }
}

export async function runDesktopChecks(ctx: SuiteContext): Promise<void> {
  const { recorder: r, page } = ctx;

  // F2 desktop-only pages
  await r.check("F2", "core-info", "Core info page shows the app and IPFS ports", async () => {
    const text = await expectRendered(ctx, "/core/core-info");
    assert(/App Port/i.test(text), "no App Port on /core/core-info");
    return text.match(/v\d+\.\d+\.\d+/)?.[0];
  });
  await r.check("F2", "core-wallets", "Classic wallet page renders", async () => {
    await expectRendered(ctx, "/core/core-wallets");
    const setupButtons = page.getByRole("button", { name: /^(Create|Import) Wallet$/i });
    assert((await setupButtons.count()) === 0, "wallet setup is still available");
  });
  await r.check("F2", "retired-wallet-import", "The old import page redirects to Wallets", async () => {
    await page.goto(new URL("/core/core-wallets/import-wallet", ctx.baseUrl).href);
    await page.waitForURL("**/core/core-wallets");
  });
  for (const route of ["/core/eth-transactions", "/core/tdh-calculation"]) {
    await r.check("F2", `retired${route}`, `${route} redirects to About`, async () => {
      await page.goto(new URL(route, ctx.baseUrl).href);
      await page.waitForURL("**/core/core-info");
    });
  }

  // F3 seed wallets
  let createdAddress: string | undefined;
  await r.check("F3", "wallet-create", "Read a saved wallet with secrets stored in the v2 envelope", async () => {
    createdAddress = await insertSavedWalletFixture(ctx.app.options.profileDir, false);
    ctx.samples.seedWallet = createdAddress;
    const stored = await sendSync(page, GET_SEED_WALLET, createdAddress);
    assert(!stored.error && stored.data, "saved wallet not found");
    assert(getEncryptionVersion(stored.data.private_key) === 2, "private key not in the v2 envelope");
    assert(getEncryptionVersion(stored.data.mnemonic) === 2, "mnemonic not in the v2 envelope");
    return createdAddress;
  });
  await r.check("F3", "saved-wallet-export", "A saved wallet still links to its export controls", async () => {
    if (!createdAddress) skip("no created wallet");
    await expectRendered(ctx, "/core/core-wallets");
    await page.getByRole("link", { name: `Function suite wallet ${createdAddress}` }).click();
    await page.waitForURL(`**/core/core-wallets/${createdAddress}`);
    await page.getByRole("button", { name: "Save encrypted file" }).waitFor();
  });
  await r.check("F3", "wallet-decrypt-sign", "Decrypt the created wallet and sign a message", async () => {
    if (!createdAddress) skip("no created wallet");
    const stored = await sendSync(page, GET_SEED_WALLET, createdAddress);
    const mnemonic = await decryptData(createdAddress, stored.data.mnemonic, WALLET_PASSWORD);
    const privateKey = await decryptData(createdAddress, stored.data.private_key, WALLET_PASSWORD);
    assert(ethers.Wallet.fromPhrase(mnemonic).address === createdAddress, "mnemonic does not derive the address");
    const wallet = new ethers.Wallet(privateKey);
    assert(wallet.address === createdAddress, "private key does not match the address");
    const message = "6529 desktop function suite";
    const signature = await wallet.signMessage(message);
    assert(ethers.verifyMessage(message, signature) === createdAddress, "signature does not verify");
    let wrongPasswordRejected = false;
    try {
      await decryptData(createdAddress, stored.data.private_key, "wrong password");
    } catch {
      wrongPasswordRejected = true;
    }
    assert(wrongPasswordRejected, "a wrong password decrypted the key");
  });
  await r.check("F3", "wallet-main-sign", "Unlock and sign through the desktop wallet bridge", async () => {
    if (!createdAddress) skip("no created wallet");
    const address = createdAddress;
    const message = "6529 desktop signing bridge";
    const request = {
      requestId: "function-suite-wallet-sign",
      from: address,
      chainId: 1,
      method: "personal_sign",
      params: [ethers.hexlify(ethers.toUtf8Bytes(message)), address],
    };
    await bridge(page, "store", "set", SEED_WALLET_CONNECTION_STORE, JSON.stringify({
      accounts: [address],
      chainId: request.chainId,
    }));
    try {
      const unlocked = await bridge(page, "walletPasswords", "unlock", address, WALLET_PASSWORD);
      assert(unlocked?.ok === true && unlocked.value === null, "unlock did not return status only");
      const signed = await page.evaluate(async (pendingRequest) => {
        const connector = (window as Window & { seedConnector?: ElectronSeedConnector }).seedConnector;
        if (!connector) throw new Error("Desktop wallet bridge is missing");
        const unsubscribe = connector.onInitRequest((pending) => {
          if (pending.requestId === pendingRequest.requestId) {
            connector.confirm(pending.requestId);
          }
        });
        try {
          return await connector.initRequest(pendingRequest);
        } finally {
          unsubscribe();
        }
      }, request);
      assert(signed.ok && ethers.verifyMessage(message, signed.value) === address, "main-process signature does not verify");
    } finally {
      await bridge(page, "seedConnector", "disconnect");
    }
  });
  await r.check("F3", "wallet-import", "List and decrypt a previously imported wallet", async () => {
    const address = await insertSavedWalletFixture(ctx.app.options.profileDir, true);
    ctx.samples.importedSeedWallet = address;
    const list = await sendSync(page, GET_SEED_WALLETS);
    const row = (list.data as any[]).find((entry) => entry.address === address);
    assert(row && row.imported === true, "imported wallet missing from the list");
    const key = await decryptData(address, row.private_key, WALLET_PASSWORD);
    assert(new ethers.Wallet(key).address === address, "imported key does not round-trip");
  });

  // F5 IPFS
  let ipfs: { apiEndpoint?: string; gatewayEndpoint?: string; status?: string } = {};
  await r.check("F5", "ipfs-ready", "IPFS starts and reports its endpoints", async () => {
    ipfs = await bridge(page, "api", "getIpfsInfo");
    assert(ipfs.apiEndpoint && ipfs.gatewayEndpoint, `IPFS not available: ${JSON.stringify(ipfs)}`);
    return `${ipfs.status ?? "ready"}: api ${ipfs.apiEndpoint}, gateway ${ipfs.gatewayEndpoint}`;
  });
  await r.check("F5", "ipfs-add-read", "Add a file through the API and read it through the gateway", async () => {
    if (!ipfs.apiEndpoint) skip("IPFS unavailable");
    const content = `6529 desktop function suite ${Date.now()}`;
    const form = new FormData();
    form.append("file", new Blob([content]), "suite.txt");
    const added = await fetch(`${ipfs.apiEndpoint}/api/v0/add?pin=false`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(30_000),
    });
    assert(added.ok, `add: HTTP ${added.status}`);
    const { Hash } = (await added.json()) as { Hash: string };
    const read = await fetch(`${ipfs.gatewayEndpoint}/ipfs/${Hash}`, { signal: AbortSignal.timeout(30_000) });
    assert(read.ok, `gateway: HTTP ${read.status}`);
    assert((await read.text()) === content, "gateway returned different content");
    return Hash;
  });
  await r.check("F5", "ipfs-webui-window", "The IPFS WebUI opens in its own window", async () => {
    if (!ipfs.apiEndpoint) skip("IPFS unavailable");
    const webui = await fetch(`${ipfs.apiEndpoint}/webui`, { signal: AbortSignal.timeout(15_000) });
    assert(webui.ok, `webui: HTTP ${webui.status}`);
    const html = await webui.text();
    assert(/<div[^>]+id=["']root["']/.test(html) && /<script\b/.test(html), "WebUI did not return its app shell");
    await bridge(page, "api", "openExternal", `${ipfs.apiEndpoint}/webui`);
    // A redirect or an IPFS 504 error page must never count as success.
    const target = await waitFor(
      "the IPFS window",
      async () => (await ctx.app.cdpTargets()).find((entry) => entry.type === "page" && entry.url.startsWith(ipfs.apiEndpoint!)),
      20_000,
      500,
    );
    await waitFor("the rendered IPFS WebUI", async () => {
      const window = ctx.app.pages().find((candidate) => candidate.url().startsWith(ipfs.apiEndpoint!));
      return window && await window.locator("#root").innerText().then((text) => text.trim().length > 0).catch(() => false);
    }, 20_000, 500);
    await ctx.app.closeTarget(target.id);
    return target.url;
  });

  await r.check("F6", "fresh-local-storage", "A fresh profile has no legacy storage", async () => {
    const status = await bridge(page, "api", "getLegacyStorage");
    assert(status.hasLegacyData === false, "found legacy tables in a fresh profile");
    assert(status.compactionPending === false, "unexpected pending compaction");
  });
  await r.check("F6", "ipc-allowlist", "The page reaches only the listed IPC channels through the generic calls", async () => {
    // Only anonymous functions inside page.evaluate (see update-path.ts).
    const refused = await page.evaluate(async () => {
      try {
        await (window as any).api.invoke("store:get", "window-state");
        return "reached";
      } catch (error) {
        return String(error);
      }
    });
    assert(/not available to the page/.test(refused), `store:get through api.invoke: ${refused}`);
  });

  // F7 the renderer server answers on this machine only
  await r.check("F7", "server-loopback-only", "The renderer server is not reachable from the network", async () => {
    const port = new URL(ctx.baseUrl).port;
    const address = Object.values(os.networkInterfaces())
      .flat()
      .find((entry) => entry && entry.family === "IPv4" && !entry.internal)?.address;
    if (!address) skip("no non-loopback network address on this machine");
    const reached = await fetch(`http://${address}:${port}/api/version`, { signal: AbortSignal.timeout(5_000) }).then(
      (response) => `HTTP ${response.status}`,
      () => null,
    );
    assert(reached === null, `the renderer server answered on ${address}: ${reached}`);
    return `refused on ${address}`;
  });

  // F11 logs and crash dumps
  await r.check("F11", "logs-read", "Read the main log through the log viewer bridge", async () => {
    const main = await bridge(page, "api", "getMainWorker");
    const { lines } = await bridge(page, "api", "getLastLines", main.mainTask.logFile, 20);
    assert(Array.isArray(lines) && lines.length > 0, "no log lines");
  });
  await r.check("F11", "logs-window", "Open and close a log viewer window", async () => {
    const main = await bridge(page, "api", "getMainWorker");
    await bridge(page, "api", "openLogs", "6529 Desktop", main.mainTask.logFile);
    const logsPage = await waitFor(
      "the log window",
      () => ctx.app.pages().find((candidate) => candidate.url().includes("logs.html")),
      15_000,
    );
    await logsPage.close();
  });
  await r.check("F11", "crash-reports", "List local crash dumps", async () => {
    const reports = await bridge(page, "api", "getCrashReports");
    assert(Array.isArray(reports), "crash report list is not a list");
    return `${reports.length} dumps`;
  });

  // F12 sessions and connection sharing
  await r.check("F12", "native-auth", "The main-process session bridge is available", async () => {
    assert((await bridge(page, "nativeAuth", "isAvailable")) === true, "nativeAuth unavailable");
  });
  await r.check("F12", "sign-in-share", "Sign in with a seed wallet and create a connection share for a phone", async () => {
    if (ctx.backend !== "test") {
      skip("signed-in flows run only against the test backend");
    }
    const wallet = new ethers.Wallet(ethers.Wallet.fromPhrase(TEST_MNEMONIC).privateKey);
    const nonce = await apiGet(
      ctx,
      `auth/session-nonce?signer_address=${wallet.address}&client_type=desktop&chain_id=1`,
    );
    const clientSignature = await wallet.signMessage(nonce.signable_message);
    const login = await bridge(page, "nativeAuth", "sessionLogin", {
      client_type: "desktop",
      server_signature: nonce.server_signature,
      client_signature: clientSignature,
      client_address: wallet.address,
    });
    const token = login?.token ?? login?.access_token;
    assert(typeof token === "string" && token.length > 0, `no access token: ${Object.keys(login ?? {}).join(",")}`);
    assert(!login.native_refresh_token, "refresh token reached the renderer");
    const share = await bridge(page, "nativeAuth", "createConnectionShare", {
      access_token: token,
      target_client_type: "native",
      client_type: "desktop",
      client_address: wallet.address,
    });
    assert(share && Object.keys(share).length > 0, "no connection share returned");
    await bridge(page, "nativeAuth", "sessionLogout", {
      access_token: token,
      client_type: "desktop",
      client_address: wallet.address,
      all_sessions: false,
    });
    return `share fields: ${Object.keys(share).join(", ")}`;
  });
}

/** Deletes the wallets runDesktopChecks created; runs after the route pass. */
export async function runDesktopCleanup(ctx: SuiteContext): Promise<void> {
  const { recorder: r, page } = ctx;
  await r.check("F3", "wallet-delete", "Delete the suite's wallets", async () => {
    const addresses = [ctx.samples.seedWallet, ctx.samples.importedSeedWallet];
    for (const address of addresses) {
      if (!address) continue;
      const removed = await sendSync(page, DELETE_SEED_WALLET, address);
      assert(!removed.error, `delete ${address} failed`);
    }
    const list = await sendSync(page, GET_SEED_WALLETS);
    assert(!(list.data as any[]).some((entry) => addresses.includes(entry.address)), "wallet still listed");
  });
}
