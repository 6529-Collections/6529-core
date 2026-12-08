import assert from "node:assert/strict";
import {
  createDecipheriv,
  scryptSync,
} from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { keccak256, Wallet } from "ethers";
import { MNEMONIC_NA } from "../electron-constants";
import { encryptData } from "../shared/encrypt";
import {
  checkKeystorePassword,
  isPrivateKeyText,
  KEYSTORE_PASSWORD_MAX_LENGTH,
  KEYSTORE_PASSWORD_MIN_LENGTH,
  normalizePrivateKey,
} from "../shared/seed-wallet-export";
import type { ISeedWallet } from "../shared/types";
import {
  createKeystoreJson,
  createPrivateKeyClipboard,
  exportSeedWalletKeystore,
  keystoreFileName,
  type KeystoreExportSteps,
  type PrivateFileSystem,
  writePrivateFile,
} from "./seed-wallet-export";
import { SeedWalletSession } from "./seed-wallet-session";

// Fast scrypt for tests. Production uses ethers' defaults, checked once below.
const FAST = { N: 1 << 10, r: 8, p: 1 } as const;
const FILE_PASSWORD = "correct horse battery";
const WALLET_PASSWORD = "throwaway-wallet-password";

/**
 * Decrypts a v3 keystore by the Web3 Secret Storage definition with
 * node:crypto, independently of ethers, as a strict reader would: it needs
 * the lowercase `crypto` member.
 */
function specDecrypt(json: string, password: string): string {
  const data = JSON.parse(json);
  assert.equal(data.version, 3);
  const { cipher, cipherparams, ciphertext, kdf, kdfparams, mac } = data.crypto;
  assert.equal(kdf, "scrypt");
  assert.equal(cipher, "aes-128-ctr");
  const derived = scryptSync(
    Buffer.from(password, "utf8"),
    Buffer.from(kdfparams.salt, "hex"),
    kdfparams.dklen,
    { N: kdfparams.n, r: kdfparams.r, p: kdfparams.p, maxmem: 512 * 1024 * 1024 },
  );
  const body = Buffer.from(ciphertext, "hex");
  const expectedMac = keccak256(Buffer.concat([derived.subarray(16, 32), body]));
  assert.equal(expectedMac.slice(2), mac, "MAC must match (wrong password or corrupt file)");
  const decipher = createDecipheriv(
    "aes-128-ctr",
    derived.subarray(0, 16),
    Buffer.from(cipherparams.iv, "hex"),
  );
  return `0x${Buffer.concat([decipher.update(body), decipher.final()]).toString("hex")}`;
}

async function walletFixture(withMnemonic = true, storedKeyPrefix = true) {
  const wallet = Wallet.createRandom();
  const mnemonic = wallet.mnemonic?.phrase ?? "";
  const storedKey = storedKeyPrefix ? wallet.privateKey : wallet.privateKey.slice(2);
  const record: ISeedWallet = {
    address: wallet.address,
    address_hashed: await encryptData(wallet.address, WALLET_PASSWORD),
    private_key: await encryptData(storedKey, WALLET_PASSWORD),
    mnemonic: withMnemonic ? await encryptData(mnemonic, WALLET_PASSWORD) : MNEMONIC_NA,
    name: "Throwaway",
    imported: false,
  };
  const session = new SeedWalletSession(
    async (address) => (address === record.address ? record : null),
    async () => ({ ok: false, code: "not-saved" }),
    () => undefined,
    () => undefined,
  );
  return { wallet, mnemonic, record, session };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "classic-export-test-"));
}

function steps(
  session: SeedWalletSession,
  address: string,
  walletPassword: string,
  overrides: Partial<KeystoreExportSteps> = {},
) {
  const calls = { confirm: 0, chooseFile: 0, writes: 0 };
  const dir = tempDir();
  const target = path.join(dir, "export.json");
  const value: KeystoreExportSteps = {
    recoverPrivateKey: (approve) =>
      session.recover(address, "privateKey", walletPassword, approve),
    confirm: async () => {
      calls.confirm++;
      return true;
    },
    chooseFile: async () => {
      calls.chooseFile++;
      return target;
    },
    isCurrent: () => true,
    now: () => new Date("2026-12-07T06:40:12.345Z"),
    writeFile: async (filePath, contents) => {
      calls.writes++;
      fs.writeFileSync(filePath, contents, { mode: 0o600 });
    },
    scrypt: FAST,
    ...overrides,
  };
  return { value, calls, dir, target };
}

describe("keystore file password rules", () => {
  it("accepts a long printable ASCII passphrase confirmed exactly", () => {
    assert.equal(checkKeystorePassword(FILE_PASSWORD, FILE_PASSWORD), null);
    const longest = "a".repeat(KEYSTORE_PASSWORD_MAX_LENGTH);
    assert.equal(checkKeystorePassword(longest, longest), null);
  });

  it("refuses short, long, non-ASCII, space-edged and unconfirmed passwords", () => {
    const short = "a".repeat(KEYSTORE_PASSWORD_MIN_LENGTH - 1);
    const long = "a".repeat(KEYSTORE_PASSWORD_MAX_LENGTH + 1);
    assert.equal(checkKeystorePassword(short, short), "too-short");
    assert.equal(checkKeystorePassword(long, long), "too-long");
    assert.equal(checkKeystorePassword("pässwörd-is-long", "pässwörd-is-long"), "characters");
    assert.equal(checkKeystorePassword("tab\tinside-long", "tab\tinside-long"), "characters");
    assert.equal(checkKeystorePassword(" leading-space-pw", " leading-space-pw"), "edge-space");
    assert.equal(checkKeystorePassword("trailing-space-pw ", "trailing-space-pw "), "edge-space");
    assert.equal(checkKeystorePassword(FILE_PASSWORD, `${FILE_PASSWORD}x`), "mismatch");
    assert.equal(checkKeystorePassword(undefined, undefined), "too-short");
  });

  it("recognises private key text only", () => {
    const key = Wallet.createRandom().privateKey;
    assert.equal(isPrivateKeyText(key), true);
    assert.equal(isPrivateKeyText(key.slice(2)), true);
    assert.equal(normalizePrivateKey(key.slice(2).toUpperCase()), key);
    assert.equal(normalizePrivateKey(`0X${key.slice(2)}`), key);
    assert.equal(normalizePrivateKey(`${key}00`), null);
    assert.equal(isPrivateKeyText("0x1234"), false);
    assert.equal(isPrivateKeyText("abandon ability able about above absent"), false);
    assert.equal(isPrivateKeyText(42), false);
  });
});

describe("keystore file name", () => {
  it("follows geth's UTC--time--address naming", () => {
    const wallet = Wallet.createRandom();
    assert.equal(
      keystoreFileName(wallet.address, new Date("2026-12-07T06:40:12.345Z")),
      `UTC--2026-12-07T06-40-12.345Z--${wallet.address.slice(2).toLowerCase()}.json`,
    );
  });
});

describe("createKeystoreJson", () => {
  it("writes a standard v3 keystore that opens to the same key", async () => {
    const wallet = Wallet.createRandom();
    const json = await createKeystoreJson(wallet.privateKey, wallet.address, FILE_PASSWORD, FAST);
    const data = JSON.parse(json);
    assert.deepEqual(Object.keys(data).sort(), ["address", "crypto", "id", "version"]);
    assert.equal(data.version, 3);
    assert.equal(data.address, wallet.address.slice(2).toLowerCase());
    assert.equal(data.crypto.kdfparams.n, FAST.N);
    assert.match(data.id, /^[0-9a-f-]{36}$/);
    assert.equal(json.includes("x-ethers"), false);
    assert.equal(json.includes("Crypto"), false);
    assert.equal(json.toLowerCase().includes(wallet.privateKey.slice(2).toLowerCase()), false);
    assert.equal(specDecrypt(json, FILE_PASSWORD), wallet.privateKey);
    const reopened = await Wallet.fromEncryptedJson(json, FILE_PASSWORD);
    assert.equal(reopened.address, wallet.address);
    assert.equal(reopened.privateKey, wallet.privateKey);
  });

  it("uses fresh randomness for every file", async () => {
    const wallet = Wallet.createRandom();
    const first = JSON.parse(await createKeystoreJson(wallet.privateKey, wallet.address, FILE_PASSWORD, FAST));
    const second = JSON.parse(await createKeystoreJson(wallet.privateKey, wallet.address, FILE_PASSWORD, FAST));
    assert.notEqual(first.crypto.kdfparams.salt, second.crypto.kdfparams.salt);
    assert.notEqual(first.crypto.cipherparams.iv, second.crypto.cipherparams.iv);
    assert.notEqual(first.id, second.id);
  });

  it("does not open with another password", async () => {
    const wallet = Wallet.createRandom();
    const json = await createKeystoreJson(wallet.privateKey, wallet.address, FILE_PASSWORD, FAST);
    await assert.rejects(Wallet.fromEncryptedJson(json, `${FILE_PASSWORD}!`));
    assert.throws(() => specDecrypt(json, `${FILE_PASSWORD}!`), /MAC must match/);
  });

  it("refuses a key that is not the wallet's", async () => {
    const wallet = Wallet.createRandom();
    const other = Wallet.createRandom();
    await assert.rejects(
      createKeystoreJson(wallet.privateKey, other.address, FILE_PASSWORD, FAST),
      /does not belong/,
    );
  });

  it("uses scrypt N=2^17, r=8, p=1 by default", async () => {
    const wallet = Wallet.createRandom();
    const json = await createKeystoreJson(wallet.privateKey, wallet.address, FILE_PASSWORD);
    const { kdfparams } = JSON.parse(json).crypto;
    assert.deepEqual(
      { n: kdfparams.n, r: kdfparams.r, p: kdfparams.p, dklen: kdfparams.dklen },
      { n: 131072, r: 8, p: 1, dklen: 32 },
    );
    assert.equal(specDecrypt(json, FILE_PASSWORD), wallet.privateKey);
  });
});

describe("exportSeedWalletKeystore", () => {
  it("saves a file that opens to the wallet's key and returns its name only", async () => {
    const { wallet, mnemonic, record, session } = await walletFixture();
    const { value, calls, dir, target } = steps(session, record.address, WALLET_PASSWORD);
    try {
      const result = await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, value);
      assert.deepEqual(result, { ok: true, value: { fileName: "export.json" } });
      assert.deepEqual(calls, { confirm: 1, chooseFile: 1, writes: 1 });
      const json = fs.readFileSync(target, "utf8");
      assert.equal(specDecrypt(json, FILE_PASSWORD), wallet.privateKey);
      assert.equal(json.includes(mnemonic.split(" ").slice(0, 3).join(" ")), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exports a wallet whose stored key has no 0x prefix", async () => {
    const { wallet, record, session } = await walletFixture(false, false);
    const { value, dir, target } = steps(session, record.address, WALLET_PASSWORD);
    try {
      const result = await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, value);
      assert.equal(result.ok, true);
      assert.equal(specDecrypt(fs.readFileSync(target, "utf8"), FILE_PASSWORD), wallet.privateKey);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the file password before the wallet password or any dialog", async () => {
    const { record, session } = await walletFixture();
    let recovers = 0;
    const { value, calls, dir } = steps(session, record.address, WALLET_PASSWORD, {
      recoverPrivateKey: async () => {
        recovers++;
        return { ok: false, code: "failed" };
      },
    });
    try {
      for (const [password, confirmation] of [
        ["short", "short"],
        [FILE_PASSWORD, "different password"],
        ["non-ascii-ünïcode", "non-ascii-ünïcode"],
      ]) {
        assert.deepEqual(
          await exportSeedWalletKeystore(record.address, password, confirmation, value),
          { ok: false, code: "keystore-password-invalid" },
        );
      }
      assert.equal(recovers, 0);
      assert.deepEqual(calls, { confirm: 0, chooseFile: 0, writes: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stops at a wrong wallet password without showing a dialog", async () => {
    const { record, session } = await walletFixture();
    const { value, calls, dir } = steps(session, record.address, "not-the-password");
    try {
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, value),
        { ok: false, code: "invalid-password" },
      );
      assert.deepEqual(calls, { confirm: 0, chooseFile: 0, writes: 0 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("writes nothing when the warning or the Save dialog is cancelled", async () => {
    const { record, session } = await walletFixture(false);
    const declined = steps(session, record.address, WALLET_PASSWORD, {
      confirm: async () => false,
    });
    const noFile = steps(session, record.address, WALLET_PASSWORD, {
      chooseFile: async () => null,
    });
    try {
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, declined.value),
        { ok: false, code: "cancelled" },
      );
      assert.equal(declined.calls.chooseFile, 0);
      assert.equal(declined.calls.writes, 0);
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, noFile.value),
        { ok: false, code: "cancelled" },
      );
      assert.equal(noFile.calls.writes, 0);
    } finally {
      fs.rmSync(declined.dir, { recursive: true, force: true });
      fs.rmSync(noFile.dir, { recursive: true, force: true });
    }
  });

  it("writes nothing when the request stops being current", async () => {
    const { record, session } = await walletFixture();
    let current = true;
    const atDialog = steps(session, record.address, WALLET_PASSWORD, {
      chooseFile: async () => {
        current = false;
        return path.join(os.tmpdir(), "never-written.json");
      },
      isCurrent: () => current,
    });
    let currentAfter = true;
    const afterDecrypt = steps(session, record.address, WALLET_PASSWORD, {
      recoverPrivateKey: async (approve) => {
        const result = await session.recover(record.address, "privateKey", WALLET_PASSWORD, approve);
        currentAfter = false;
        return result;
      },
      isCurrent: () => currentAfter,
    });
    try {
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, atDialog.value),
        { ok: false, code: "cancelled" },
      );
      assert.equal(atDialog.calls.writes, 0);
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, afterDecrypt.value),
        { ok: false, code: "unavailable" },
      );
      assert.equal(afterDecrypt.calls.writes, 0);
    } finally {
      fs.rmSync(atDialog.dir, { recursive: true, force: true });
      fs.rmSync(afterDecrypt.dir, { recursive: true, force: true });
    }
  });

  it("reports a failed write as a code, without details", async () => {
    const { record, session } = await walletFixture();
    const { value, dir } = steps(session, record.address, WALLET_PASSWORD, {
      writeFile: async () => {
        throw new Error("disk full");
      },
    });
    try {
      assert.deepEqual(
        await exportSeedWalletKeystore(record.address, FILE_PASSWORD, FILE_PASSWORD, value),
        { ok: false, code: "failed" },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an invalid address", async () => {
    const { record, session } = await walletFixture();
    const { value, dir } = steps(session, record.address, WALLET_PASSWORD);
    try {
      assert.deepEqual(
        await exportSeedWalletKeystore("0x1234", FILE_PASSWORD, FILE_PASSWORD, value),
        { ok: false, code: "failed" },
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("writePrivateFile", () => {
  const USER = 501;

  function errno(code: string): Error {
    return Object.assign(new Error(code), { code });
  }

  function recordingFiles(
    options: {
      exists?: boolean;
      replacedWhileWriting?: boolean;
      chmodError?: string;
      owner?: number;
      writeError?: string;
      onSync?: () => void;
    } = {},
  ) {
    const calls: string[] = [];
    let destinationReads = 0;
    const files: PrivateFileSystem = {
      open: async (_filePath, flags, mode) => {
        calls.push(`open ${flags} ${mode.toString(8)}`);
        return {
          chmod: async (value) => {
            calls.push(`chmod ${value.toString(8)}`);
            if (options.chmodError) throw errno(options.chmodError);
          },
          stat: async () => {
            calls.push("stat");
            return { uid: options.owner ?? USER };
          },
          writeFile: async () => {
            calls.push("write");
            if (options.writeError) throw errno(options.writeError);
          },
          sync: async () => {
            calls.push("sync");
            options.onSync?.();
          },
          close: async () => {
            calls.push("close");
          },
        };
      },
      lstat: async () => {
        destinationReads += 1;
        if (!options.exists) throw errno("ENOENT");
        return {
          isFile: () => true,
          uid: options.owner ?? USER,
          dev: 1,
          ino: 2,
          ctimeMs: options.replacedWhileWriting ? destinationReads : 100,
        };
      },
      mkdtemp: async () => "temp",
      rename: async () => {
        calls.push("rename");
      },
      rmdir: async () => {
        calls.push("rmdir");
      },
      unlink: async (filePath) => {
        calls.push(filePath === "keystore.json" ? "unlink" : "unlink temp");
      },
    };
    return { calls, files };
  }

  it("narrows the mode before writing on macOS and Linux", async () => {
    for (const platform of ["darwin", "linux"] as const) {
      const { calls, files } = recordingFiles();
      await writePrivateFile("keystore.json", "{}", { platform, files, uid: USER });
      assert.deepEqual(calls, ["open wx 600", "chmod 600", "write", "sync", "close"]);
    }
  });

  it("writes and syncs a private replacement before renaming it", async () => {
    const { calls, files } = recordingFiles({ exists: true });
    await writePrivateFile("keystore.json", "{}", { platform: "linux", files, uid: USER });
    assert.deepEqual(calls, [
      "open wx 600",
      "chmod 600",
      "write",
      "sync",
      "close",
      "rename",
      "unlink temp",
      "rmdir",
    ]);
  });

  it("leaves Windows permissions to the folder", async () => {
    const { calls, files } = recordingFiles();
    await writePrivateFile("keystore.json", "{}", { platform: "win32", files });
    assert.deepEqual(calls, ["open wx 600", "write", "sync", "close"]);
  });

  it("saves to a file system that refuses mode changes, for a file this user owns", async () => {
    for (const chmodError of ["EPERM", "ENOTSUP", "EINVAL"]) {
      const { calls, files } = recordingFiles({ chmodError });
      await writePrivateFile("keystore.json", "{}", { platform: "linux", files, uid: USER });
      assert.ok(calls.includes("stat"), `${chmodError}: owner checked`);
      assert.ok(calls.includes("write"), `${chmodError}: written`);
      assert.ok(!calls.includes("unlink"), `${chmodError}: kept`);
    }
  });

  it("leaves someone else's file whole", async () => {
    const { calls, files } = recordingFiles({ exists: true, owner: USER + 1 });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "linux", files, uid: USER }),
      /Cannot replace this keystore destination/,
    );
    assert.deepEqual(calls, []);
  });

  it("leaves a destination that changed during the save whole", async () => {
    const { calls, files } = recordingFiles({ exists: true, replacedWhileWriting: true });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "linux", files, uid: USER }),
      /destination changed/,
    );
    assert.ok(!calls.includes("rename"));
    assert.ok(!calls.includes("unlink"));
  });

  it("discards a staged replacement when the request ends during the write", async () => {
    let current = true;
    const { calls, files } = recordingFiles({
      exists: true,
      onSync: () => { current = false; },
    });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", {
        platform: "linux", files, uid: USER, isCurrent: () => current,
      }),
      /The keystore request ended/,
    );
    assert.ok(!calls.includes("rename"));
    assert.ok(!calls.includes("unlink"));
    assert.deepEqual(calls.slice(-2), ["unlink temp", "rmdir"]);
  });

  it("removes a new file whose owner check fails", async () => {
    const { calls, files } = recordingFiles({ chmodError: "EPERM", owner: USER + 1 });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "linux", files, uid: USER }),
      /EPERM/,
    );
    assert.deepEqual(calls, ["open wx 600", "chmod 600", "stat", "close", "unlink"]);
  });

  it("removes a file it created when the write fails, and keeps a file that was there before", async () => {
    const fresh = recordingFiles({ writeError: "ENOSPC" });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "linux", files: fresh.files, uid: USER }),
      /ENOSPC/,
    );
    assert.deepEqual(fresh.calls.slice(-2), ["close", "unlink"]);

    const failedMode = recordingFiles({ chmodError: "EACCES" });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "darwin", files: failedMode.files, uid: USER }),
      /EACCES/,
    );
    assert.ok(!failedMode.calls.includes("write"));
    assert.deepEqual(failedMode.calls.slice(-2), ["close", "unlink"]);

    const existing = recordingFiles({ exists: true, writeError: "ENOSPC" });
    await assert.rejects(
      writePrivateFile("keystore.json", "{}", { platform: "linux", files: existing.files, uid: USER }),
      /ENOSPC/,
    );
    assert.ok(!existing.calls.includes("unlink"));
    assert.ok(!existing.calls.includes("rename"));
  });

  it("replaces a longer existing file completely", async () => {
    const dir = tempDir();
    const target = path.join(dir, "keystore.json");
    try {
      fs.writeFileSync(target, "x".repeat(4096));
      await writePrivateFile(target, "{}");
      assert.equal(fs.readFileSync(target, "utf8"), "{}");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // Runs on macOS and Linux (the Linux pull-request build and the macOS
  // release build run these tests); Windows has no POSIX modes.
  it("writes the file readable by its owner only", { skip: process.platform === "win32" }, async () => {
    const dir = tempDir();
    const target = path.join(dir, "keystore.json");
    try {
      fs.writeFileSync(target, "old", { mode: 0o644 });
      await writePrivateFile(target, "{}");
      assert.equal(fs.readFileSync(target, "utf8"), "{}");
      assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("createPrivateKeyClipboard", () => {
  function fakeClipboard(quitTimeoutMs?: number) {
    let text = "";
    let failRead = false;
    const timers: Array<{ run: () => void; ms: number }> = [];
    const board = {
      readText: async () => {
        if (failRead) {
          failRead = false;
          throw new Error("clipboard temporarily unavailable");
        }
        return text;
      },
      writeText: async (value: string) => {
        text = value;
      },
      clear: () => {
        text = "";
      },
    };
    const guard = createPrivateKeyClipboard(board, 60_000, {
      set: (run, ms) => timers.push({ run, ms }),
      clear: () => undefined,
    }, quitTimeoutMs);
    return {
      board, guard, timers, read: () => text,
      failNextRead: () => { failRead = true; },
    };
  }

  it("clears the key after the delay if it is still on the clipboard", async () => {
    const { guard, timers, read } = fakeClipboard();
    const key = Wallet.createRandom().privateKey;
    assert.equal(await guard.copy(key), true);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 60_000);
    assert.equal(read(), key);
    timers[0].run();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(read(), "");
  });

  it("preserves newer clipboard content on both the timer and quit paths", async () => {
    const { board, guard, timers, read } = fakeClipboard();
    const key = Wallet.createRandom().privateKey;
    await guard.copy(key);
    await board.writeText("something else");
    timers[0].run();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(read(), "something else");
    await guard.copy(key);
    await board.writeText("copied again");
    await guard.clearAtQuit();
    assert.equal(read(), "copied again");
  });

  it("retries cleanup at quit after a timed read failure", async () => {
    const { guard, timers, read, failNextRead } = fakeClipboard();
    const key = Wallet.createRandom().privateKey;
    await guard.copy(key);
    failNextRead();
    timers[0].run();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(read(), key);
    assert.equal(guard.hasPendingCleanup(), true);
    await guard.clearAtQuit();
    assert.equal(read(), "");
  });

  it("stops a late clipboard read from clearing anything after quit cleanup expires", async () => {
    const { board, guard, read } = fakeClipboard(10);
    const key = Wallet.createRandom().privateKey;
    await guard.copy(key);
    let finishRead: (value: string) => void = () => undefined;
    board.readText = () => new Promise((resolve) => { finishRead = resolve; });
    await guard.clearAtQuit();
    finishRead(key);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(read(), key);
  });

  it("clears a copied key at quit and refuses non-key text", async () => {
    const { board, guard, read } = fakeClipboard();
    assert.equal(await guard.copy("abandon ability able"), false);
    assert.equal(read(), "");
    await guard.clearAtQuit();
    await board.writeText("kept: nothing was copied");
    await guard.clearAtQuit();
    assert.equal(read(), "kept: nothing was copied");
    await guard.copy(Wallet.createRandom().privateKey);
    await guard.clearAtQuit();
    assert.equal(read(), "");
  });
});

describe("export module hygiene", () => {
  it("never logs", () => {
    const source = fs.readFileSync(path.join(__dirname, "seed-wallet-export.ts"), "utf8");
    assert.doesNotMatch(source, /electron-log|console\.|Logger/);
  });
});
