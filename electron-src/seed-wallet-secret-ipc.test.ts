import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import { Wallet } from "ethers";
import ts from "typescript";
import type {
  WalletPasswordResult,
  WalletRecoveryResult,
} from "../shared/wallet-passwords";
import {
  createSecretWindowProtection,
  createWalletSecretIpc,
  type SecretWindow,
} from "./seed-wallet-secret-ipc";

const PORT = 3000;
const ADDRESS = "0x123456789012345678901234567890123456abcd";
const WALLET_PASSWORD = "throwaway-wallet-password";
const FILE_PASSWORD = "correct horse battery";
// The public BIP-39 test vector, not anyone's wallet.
const PHRASE = `${"abandon ".repeat(11)}about`;

const indexSource = fs.readFileSync(
  path.join(process.cwd(), "electron-src", "index.ts"),
  "utf8",
);

function fakeTimers() {
  const pending = new Map<number, { run: () => void; at: number; ms: number }>();
  let next = 0;
  let now = 0;
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        next += 1;
        pending.set(next, { run, at: now + ms, ms });
        return next;
      },
      clear: (handle: unknown) => {
        pending.delete(handle as number);
      },
      now: () => now,
    },
    pending: () => pending.size,
    delays: () => [...pending.values()].map((timer) => timer.ms),
    /** Moves the clock forward, running every timer that comes due. */
    advance: (ms: number) => {
      const until = now + ms;
      for (;;) {
        const due = [...pending.entries()]
          .filter(([, timer]) => timer.at <= until)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
    /** Runs the timers pending now, however far away they are. */
    runAll: () => {
      const runs = [...pending.values()];
      pending.clear();
      for (const timer of runs) {
        now = Math.max(now, timer.at);
        timer.run();
      }
    },
  };
}

interface FakeWindow extends SecretWindow {
  readonly webContents: { readonly mainFrame: { url: string } };
  visible: boolean;
  minimized: boolean;
  destroyed: boolean;
  readonly protection: boolean[];
}

function fakeWindow(): FakeWindow {
  const protection: boolean[] = [];
  const window: FakeWindow = {
    webContents: { mainFrame: { url: `http://localhost:${PORT}/core/core-wallets` } },
    visible: true,
    minimized: false,
    destroyed: false,
    protection,
    isDestroyed: () => window.destroyed,
    isMinimized: () => window.minimized,
    isVisible: () => window.visible,
    setContentProtection: (enable) => {
      protection.push(enable);
    },
  };
  return window;
}

/**
 * index.ts's own `isMainRenderer`, run against a fake main window, so the
 * frame and origin checks below are the shipped ones.
 */
function realIsMainRenderer(getWindow: () => FakeWindow | null) {
  const source = ts.createSourceFile("index.ts", indexSource, ts.ScriptTarget.Latest, true);
  const declaration = source.statements.find(
    (node) => ts.isFunctionDeclaration(node) && node.name?.text === "isMainRenderer",
  );
  assert.ok(declaration, "isMainRenderer not found in index.ts");
  const context = vm.createContext({ PORT, URL });
  Object.defineProperty(context, "mainWindow", { get: getWindow });
  vm.runInContext(
    ts.transpileModule(declaration.getText(source), {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText,
    context,
  );
  return context.isMainRenderer as (event: unknown) => boolean;
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function setup() {
  const window = fakeWindow();
  let current: FakeWindow | null = window;
  let navigation = 0;
  let prompt: AbortController | null = null;
  let authenticating = false;
  const clock = fakeTimers();
  const protection = createSecretWindowProtection(() => current, 500, clock.timers);
  const calls = { recover: 0, reveal: 0, keystore: 0, chooseFile: 0, copy: 0 };
  let reveal: () => Promise<boolean> = async () => true;
  const written: string[] = [];
  const wallet = Wallet.createRandom();
  const recoverSecret = async (
    _address: string,
    field: "mnemonic" | "privateKey",
    password: unknown,
    approve: () => Promise<boolean>,
  ): Promise<WalletPasswordResult<WalletRecoveryResult>> => {
    calls.recover += 1;
    if (password !== WALLET_PASSWORD) return { ok: false, code: "invalid-password" };
    if (!(await approve())) return { ok: false, code: "cancelled" };
    return field === "mnemonic"
      ? { ok: true, value: { mnemonic: PHRASE } }
      : { ok: true, value: { privateKey: wallet.privateKey } };
  };
  const ipc = createWalletSecretIpc<unknown, FakeWindow>({
    window: () => current,
    isMainRenderer: realIsMainRenderer(() => current),
    navigation: () => navigation,
    prompts: {
      busy: () => prompt !== null || authenticating,
      begin: (controller) => {
        prompt = controller;
      },
      end: (controller) => {
        if (prompt === controller) prompt = null;
      },
    },
    protection,
    recover: recoverSecret,
    confirmReveal: async () => {
      calls.reveal += 1;
      return reveal();
    },
    confirmKeystore: async () => {
      calls.keystore += 1;
      return true;
    },
    chooseKeystoreFile: async (_owner, defaultName) => {
      calls.chooseFile += 1;
      return defaultName;
    },
    copyPrivateKey: async () => {
      calls.copy += 1;
      return true;
    },
    now: () => new Date("2026-12-07T07:30:00.000Z"),
    keystore: {
      scrypt: { N: 1 << 10, r: 8, p: 1 },
      writeFile: async (filePath) => {
        written.push(filePath);
      },
    },
  });
  const owned = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  return {
    window,
    wallet,
    ipc,
    protection,
    clock,
    calls,
    written,
    owned,
    setReveal: (next: () => Promise<boolean>) => {
      reveal = next;
    },
    navigate: () => {
      navigation += 1;
      prompt?.abort();
    },
    setAuthenticating: (value: boolean) => {
      authenticating = value;
    },
    lockHeld: () => prompt !== null,
    closeWindow: () => {
      current = null;
    },
  };
}

describe("screen-capture protection for revealed secrets", () => {
  it("turns on at once, stays on while any secret is on screen, and turns off after a delay", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers);
    protection.hold();
    protection.hold();
    assert.deepEqual(window.protection, [true, true]);
    protection.release();
    assert.equal(protection.count(), 1);
    assert.equal(clock.pending(), 0);
    protection.release();
    assert.equal(protection.count(), 0);
    assert.deepEqual(window.protection, [true, true], "still on until the page has drawn without the secret");
    clock.runAll();
    assert.deepEqual(window.protection, [true, true, false]);
  });

  it("never counts below zero", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers);
    protection.release();
    protection.release();
    assert.equal(protection.count(), 0);
    assert.equal(clock.pending(), 0);
    protection.hold();
    assert.equal(protection.count(), 1);
    protection.release();
    clock.runAll();
    assert.deepEqual(window.protection, [true, false]);
  });

  it("resets on navigation, and a new secret before the delay keeps it on", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers);
    protection.hold();
    protection.hold();
    protection.reset();
    assert.equal(protection.count(), 0);
    protection.hold();
    clock.runAll();
    assert.deepEqual(window.protection, [true, true, true]);
    protection.reset();
    clock.runAll();
    assert.deepEqual(window.protection, [true, true, true, false]);
    protection.reset();
    assert.equal(clock.pending(), 0);
  });

  it("tolerates a missing or destroyed window and systems without the feature", () => {
    const clock = fakeTimers();
    assert.doesNotThrow(() => {
      createSecretWindowProtection(() => null, 500, clock.timers).hold();
    });
    const window = fakeWindow();
    window.destroyed = true;
    createSecretWindowProtection(() => window, 500, clock.timers).hold();
    assert.deepEqual(window.protection, []);
    const linux: SecretWindow = {
      isDestroyed: () => false,
      isMinimized: () => false,
      isVisible: () => true,
      setContentProtection: () => {
        throw new Error("not supported");
      },
    };
    assert.doesNotThrow(() => {
      createSecretWindowProtection(() => linux, 500, clock.timers).hold();
    });
  });

  it("stays on while the window is minimized or hidden, until it is shown again and has had time to draw", () => {
    for (const away of ["minimized", "hidden"] as const) {
      const window = fakeWindow();
      const clock = fakeTimers();
      const protection = createSecretWindowProtection(() => window, 500, clock.timers);
      const leave = (gone: boolean) => {
        if (away === "minimized") window.minimized = gone;
        else window.visible = !gone;
      };
      protection.hold();
      leave(true);
      protection.release();
      clock.advance(5_000);
      assert.deepEqual(window.protection, [true], `${away}: still on`);
      assert.equal(clock.pending(), 1, `${away}: checks again later`);
      leave(false);
      protection.windowShown();
      assert.deepEqual(clock.delays(), [500], `${away}: the delay starts when the window is shown`);
      clock.advance(499);
      assert.deepEqual(window.protection, [true]);
      clock.advance(1);
      assert.deepEqual(window.protection, [true, false], `${away}: off after the delay`);
      protection.windowShown();
      assert.equal(clock.pending(), 0, `${away}: nothing left to turn off`);
    }
  });

  it("turns off a full delay after the window is back on screen even without a restore or show event", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers);
    protection.hold();
    window.minimized = true;
    protection.release();
    clock.advance(500);
    clock.advance(500);
    assert.deepEqual(window.protection, [true]);
    window.minimized = false;
    clock.advance(500);
    assert.deepEqual(window.protection, [true], "the check that finds it back waits one more delay");
    clock.advance(500);
    assert.deepEqual(window.protection, [true, false]);
    assert.equal(clock.pending(), 0);
  });

  it("waits the longer delay after a reload or navigation, also for a turn-off already counting down", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers, 5_000);
    protection.hold();
    protection.reset();
    assert.deepEqual(clock.delays(), [5_000]);
    clock.advance(4_999);
    assert.deepEqual(window.protection, [true], "still on before the reset delay");
    clock.advance(1);
    assert.deepEqual(window.protection, [true, false]);

    protection.hold();
    protection.release();
    clock.advance(100);
    protection.reset();
    assert.deepEqual(clock.delays(), [5_000], "a pending release turn-off becomes the longer one");
    clock.advance(4_999);
    assert.deepEqual(window.protection, [true, false, true]);
    clock.advance(1);
    assert.deepEqual(window.protection, [true, false, true, false]);

    protection.reset();
    assert.equal(clock.pending(), 0, "nothing to reset");
  });

  it("keeps the navigation grace period through a new reveal and release", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers, 5_000);
    protection.hold();
    protection.reset();
    clock.advance(1_000);
    protection.hold();
    protection.release();
    clock.advance(3_999);
    assert.deepEqual(window.protection, [true, true]);
    clock.advance(1);
    assert.deepEqual(window.protection, [true, true, false]);
  });

  it("keeps the reset delay when the window comes back during it", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers, 5_000);
    protection.hold();
    window.minimized = true;
    protection.reset();
    clock.advance(5_000);
    assert.deepEqual(window.protection, [true]);
    window.minimized = false;
    protection.windowShown();
    assert.deepEqual(clock.delays(), [5_000]);
    clock.advance(4_999);
    assert.deepEqual(window.protection, [true]);
    clock.advance(1);
    assert.deepEqual(window.protection, [true, false]);
  });

  it("restarts the delay when the window comes back during it, and a new secret cancels a deferred turn-off", () => {
    const window = fakeWindow();
    const clock = fakeTimers();
    const protection = createSecretWindowProtection(() => window, 500, clock.timers);
    protection.hold();
    protection.release();
    window.minimized = true;
    window.minimized = false;
    protection.windowShown();
    assert.equal(clock.pending(), 1, "one countdown, restarted");
    clock.runAll();
    assert.deepEqual(window.protection, [true, false]);

    protection.hold();
    window.minimized = true;
    protection.release();
    clock.runAll();
    assert.equal(clock.pending(), 1, "checks again while minimized");
    protection.hold();
    assert.equal(clock.pending(), 0, "a new secret cancels the check");
    window.minimized = false;
    protection.windowShown();
    assert.equal(clock.pending(), 0, "a secret is on screen again");
    assert.deepEqual(window.protection, [true, false, true, true]);
  });
});

describe("wallet secret IPC", () => {
  it("refuses a subframe, another page, a foreign origin and a closed window on every channel", async () => {
    const context = setup();
    const { ipc, window, calls } = context;
    const subframe = { sender: window.webContents, senderFrame: { url: window.webContents.mainFrame.url } };
    const otherPage = { sender: {}, senderFrame: window.webContents.mainFrame };
    const noFrame = { sender: window.webContents, senderFrame: null };
    const attempts = (event: unknown) => [
      () => ipc.recover(event, ADDRESS, "mnemonic", WALLET_PASSWORD),
      () => ipc.exportKeystore(event, ADDRESS, WALLET_PASSWORD, FILE_PASSWORD, FILE_PASSWORD),
      () => ipc.copyPrivateKey(event, context.wallet.privateKey),
      () => ipc.releaseWindowProtection(event),
    ];
    const refuseAll = async (event: unknown) => {
      for (const attempt of attempts(event)) {
        await assert.rejects(async () => attempt(), /not allowed/);
      }
    };
    await refuseAll(subframe);
    await refuseAll(otherPage);
    await refuseAll(noFrame);
    window.webContents.mainFrame.url = "https://example.invalid/core/core-wallets";
    await refuseAll(context.owned);
    window.webContents.mainFrame.url = `http://localhost:${PORT + 1}/`;
    await refuseAll(context.owned);
    window.webContents.mainFrame.url = `http://localhost:${PORT}/`;
    context.closeWindow();
    await refuseAll(context.owned);
    assert.deepEqual(calls, { recover: 0, reveal: 0, keystore: 0, chooseFile: 0, copy: 0 });
    assert.deepEqual(window.protection, []);
  });

  it("turns capture protection on before the secret is returned, and only then", async () => {
    const { ipc, window, protection, clock, owned } = setup();
    const order: string[] = [];
    const originalSet = window.setContentProtection;
    window.setContentProtection = (enable) => {
      order.push(`protect ${enable}`);
      originalSet(enable);
    };
    const result = await ipc.recover(owned, ADDRESS, "mnemonic", WALLET_PASSWORD);
    order.push("returned");
    assert.deepEqual(result, { ok: true, value: { mnemonic: PHRASE } });
    assert.deepEqual(order, ["protect true", "returned"]);
    assert.equal(protection.count(), 1);

    const key = await ipc.recover(owned, ADDRESS, "privateKey", WALLET_PASSWORD);
    assert.equal(key.ok, true);
    assert.equal(protection.count(), 2);

    ipc.releaseWindowProtection(owned);
    ipc.releaseWindowProtection(owned);
    ipc.releaseWindowProtection(owned);
    assert.equal(protection.count(), 0);
    clock.runAll();
    assert.deepEqual(window.protection, [true, true, false]);
  });

  it("does not protect or return anything for a wrong password, a cancel, a navigation or an unknown field", async () => {
    const context = setup();
    const { ipc, protection, owned, calls } = context;
    assert.deepEqual(await ipc.recover(owned, ADDRESS, "mnemonic", "wrong"), {
      ok: false,
      code: "invalid-password",
    });
    assert.equal(calls.reveal, 0, "the native warning needs the right password first");
    context.setReveal(async () => false);
    assert.deepEqual(await ipc.recover(owned, ADDRESS, "mnemonic", WALLET_PASSWORD), {
      ok: false,
      code: "cancelled",
    });
    context.setReveal(async () => {
      context.navigate();
      return true;
    });
    assert.deepEqual(await ipc.recover(owned, ADDRESS, "privateKey", WALLET_PASSWORD), {
      ok: false,
      code: "unavailable",
    });
    const recoverCalls = calls.recover;
    for (const field of ["both", "", undefined]) {
      assert.deepEqual(await ipc.recover(owned, ADDRESS, field, WALLET_PASSWORD), {
        ok: false,
        code: "failed",
      });
    }
    assert.deepEqual(await ipc.recover(owned, "0x1234", "mnemonic", WALLET_PASSWORD), {
      ok: false,
      code: "failed",
    });
    assert.equal(calls.recover, recoverCalls);
    assert.equal(protection.count(), 0);
    assert.deepEqual(context.window.protection, []);
    assert.equal(context.lockHeld(), false);
  });

  it("refuses while the window is hidden or another wallet dialog is open", async () => {
    const context = setup();
    const { ipc, window, owned, calls } = context;
    const both = () =>
      Promise.all([
        ipc.recover(owned, ADDRESS, "mnemonic", WALLET_PASSWORD),
        ipc.exportKeystore(owned, ADDRESS, WALLET_PASSWORD, FILE_PASSWORD, FILE_PASSWORD),
      ]);
    const busy = { ok: false, code: "busy" };
    window.visible = false;
    assert.deepEqual(await both(), [busy, busy]);
    window.visible = true;
    context.setAuthenticating(true);
    assert.deepEqual(await both(), [busy, busy]);
    context.setAuthenticating(false);
    assert.equal(calls.recover, 0);
    assert.deepEqual(window.protection, []);
  });

  it("holds the dialog lock for the whole request and releases it afterwards", async () => {
    const context = setup();
    const { ipc, owned, calls } = context;
    const answer = deferred<boolean>();
    context.setReveal(() => answer.promise);
    const first = ipc.recover(owned, ADDRESS, "mnemonic", WALLET_PASSWORD);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(context.lockHeld(), true);
    const busy = { ok: false, code: "busy" };
    assert.deepEqual(await ipc.recover(owned, ADDRESS, "privateKey", WALLET_PASSWORD), busy);
    assert.deepEqual(
      await ipc.exportKeystore(owned, ADDRESS, WALLET_PASSWORD, FILE_PASSWORD, FILE_PASSWORD),
      busy,
    );
    assert.equal(calls.recover, 1);
    answer.resolve(true);
    assert.equal((await first).ok, true);
    assert.equal(context.lockHeld(), false);
    context.setReveal(async () => true);
    assert.equal((await ipc.recover(owned, ADDRESS, "privateKey", WALLET_PASSWORD)).ok, true);
  });

  it("saves a keystore without protecting the window or returning key material", async () => {
    const context = setup();
    const { ipc, owned, calls, written, protection } = context;
    const result = await ipc.exportKeystore(
      owned,
      context.wallet.address,
      WALLET_PASSWORD,
      FILE_PASSWORD,
      FILE_PASSWORD,
    );
    assert.equal(result.ok, true);
    assert.ok(result.ok && /^UTC--.+\.json$/.test(result.value.fileName));
    assert.deepEqual(Object.keys(result.ok ? result.value : {}), ["fileName"]);
    assert.equal(calls.keystore, 1);
    assert.equal(calls.chooseFile, 1);
    assert.equal(written.length, 1);
    assert.equal(protection.count(), 0);
    assert.equal(context.lockHeld(), false);
  });

  it("copies only through the owned frame", async () => {
    const { ipc, owned, calls, wallet } = setup();
    assert.equal(await ipc.copyPrivateKey(owned, wallet.privateKey), true);
    assert.equal(calls.copy, 1);
  });
});

describe("index.ts wiring", () => {
  it("routes the four channels through these handlers", () => {
    for (const [channel, handler] of [
      ["wallet-passwords:recover", "recover"],
      ["wallet-passwords:export-keystore", "exportKeystore"],
      ["wallet-passwords:copy-private-key", "copyPrivateKey"],
      ["wallet-passwords:release-window-protection", "releaseWindowProtection"],
    ]) {
      const pattern = new RegExp(
        `ipcMain\\.handle\\(\\s*"${channel}",\\s*walletSecretIpc\\.${handler},?\\s*\\)`,
      );
      assert.match(indexSource, pattern, `${channel} must use walletSecretIpc.${handler}`);
      assert.equal(
        indexSource.split(`"${channel}"`).length,
        2,
        `${channel} must be registered once`,
      );
    }
    const options = indexSource.match(/createWalletSecretIpc<[^>]+>\(\{([\s\S]*?)\n\}\);/)?.[1];
    assert.ok(options, "createWalletSecretIpc call not found in index.ts");
    assert.match(options, /^\s*isMainRenderer,\s*$/m);
    assert.match(options, /^\s*protection: secretWindowProtection,\s*$/m);
  });

  it("resets the protection when the page navigates or its renderer is gone", () => {
    assert.match(
      indexSource,
      /mw\.webContents\.on\("did-navigate", \(\) => secretWindowProtection\.reset\(\)\)/,
    );
    assert.match(
      indexSource,
      /mw\.webContents\.on\("render-process-gone", \(\) => \{\s*seedWalletSession\.lock\(\);\s*secretWindowProtection\.reset\(\);/,
    );
  });

  it("tells the protection when the window is restored or shown", () => {
    for (const event of ["restore", "show"]) {
      assert.match(
        indexSource,
        new RegExp(`mw\\.on\\("${event}", \\(\\) => secretWindowProtection\\.windowShown\\(\\)\\)`),
      );
    }
  });

  it("the handler module never logs", () => {
    const source = fs.readFileSync(
      path.join(process.cwd(), "electron-src", "seed-wallet-secret-ipc.ts"),
      "utf8",
    );
    assert.doesNotMatch(source, /electron-log|console\.|Logger/);
  });
});
