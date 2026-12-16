// Exporting a Classic seed wallet so its owner can take it to another wallet
// app (6529 decision D256). Everything here runs in the main process. Nothing
// in this module logs: no key, password, file content or error object leaves
// it except through the return values described below.
import { promises as fs, type Stats } from "node:fs";
import path from "node:path";
import {
  decryptKeystoreJson,
  encryptKeystoreJson,
  getAddress,
  isAddress,
  Wallet,
} from "ethers";
import {
  checkKeystorePassword,
  isPrivateKeyText,
  normalizePrivateKey,
} from "../shared/seed-wallet-export";
import type {
  WalletKeystoreExport,
  WalletPasswordResult,
  WalletRecoveryResult,
} from "../shared/wallet-passwords";
import { runShutdownStepWithTimeout } from "./shutdown";

/** scrypt cost; production uses ethers' defaults (N=2^17, r=8, p=1). */
export interface KeystoreScrypt {
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

/**
 * geth's keystore file name, `UTC--<time>--<address>`, with `.json` added so
 * the operating system knows the file type.
 */
export function keystoreFileName(address: string, now: Date): string {
  const time = now.toISOString().replace(/:/g, "-");
  return `UTC--${time}--${getAddress(address).slice(2).toLowerCase()}.json`;
}

/**
 * A Web3 Secret Storage (v3) keystore for `privateKey`, protected by
 * `password`: scrypt, aes-128-ctr and a keccak-256 MAC, spelled with the
 * spec's lowercase `crypto` and without ethers' `x-ethers` extension, so
 * geth, MetaMask, MyEtherWallet and web3.js read it. The result is decrypted
 * again before it is returned; throws when the key is not `expectedAddress`'s
 * or the file would not open to the same key.
 */
export async function createKeystoreJson(
  privateKey: string,
  expectedAddress: string,
  password: string,
  scrypt?: KeystoreScrypt,
): Promise<string> {
  const wallet = new Wallet(privateKey);
  if (wallet.address !== getAddress(expectedAddress)) {
    throw new Error("The key does not belong to this wallet");
  }
  const encrypted = JSON.parse(
    await encryptKeystoreJson(
      { address: wallet.address, privateKey: wallet.privateKey },
      password,
      scrypt ? { scrypt } : {},
    ),
  ) as { address: string; id: string; version: number; Crypto: unknown };
  const json = JSON.stringify({
    version: 3,
    id: encrypted.id,
    address: encrypted.address,
    crypto: encrypted.Crypto,
  });
  const check = await decryptKeystoreJson(json, password);
  if (
    getAddress(check.address) !== wallet.address ||
    check.privateKey.toLowerCase() !== wallet.privateKey.toLowerCase()
  ) {
    throw new Error("The keystore did not open to the same key");
  }
  return json;
}

/** The calls `writePrivateFile` makes on an open file. */
export interface PrivateFileHandle {
  chmod(mode: number): Promise<void>;
  stat(): Promise<{ readonly uid: number }>;
  writeFile(contents: string, encoding: "utf8"): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

/** The file system calls `writePrivateFile` makes, so tests can check them. */
export interface PrivateFileSystem {
  open(filePath: string, flags: string, mode: number): Promise<PrivateFileHandle>;
  unlink(filePath: string): Promise<void>;
  lstat(filePath: string): Promise<ReplacementTarget>;
  mkdtemp(prefix: string): Promise<string>;
  rename(source: string, destination: string): Promise<void>;
  rmdir(directory: string): Promise<void>;
}

type ReplacementTarget = Pick<Stats, "isFile" | "uid" | "dev" | "ino" | "ctimeMs">;

export interface PrivateFileOptions {
  readonly platform?: NodeJS.Platform;
  readonly files?: PrivateFileSystem;
  /** The current user's id (macOS and Linux). */
  readonly uid?: number;
  /** Destination observed when the user chose it, when available. */
  readonly destination?: ReplacementTarget | null;
  readonly isCurrent?: () => boolean;
}

class StaleKeystoreRequestError extends Error {}

function requireCurrentRequest(isCurrent?: () => boolean): void {
  if (isCurrent && !isCurrent()) {
    throw new StaleKeystoreRequestError("The keystore request ended");
  }
}

function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  return typeof error.code === "string" ? error.code : undefined;
}

/** Codes a file system gives when it cannot store a mode change. */
const MODE_REFUSALS = new Set(["EPERM", "ENOTSUP", "EINVAL"]);

/**
 * Sets 0600 on an open file. Some file systems refuse a mode change, such
 * as CIFS network shares, ntfs-3g and other FUSE mounts (the kernel FAT and
 * exFAT drivers usually accept it and keep the mount's mode). A refusal on a
 * file this user owns lets the save go on with the mode the file system
 * gives; on someone else's file it stops the save.
 */
async function narrowMode(
  handle: PrivateFileHandle,
  uid: number | undefined,
): Promise<void> {
  try {
    await handle.chmod(0o600);
  } catch (error) {
    const refused = MODE_REFUSALS.has(errorCode(error) ?? "");
    if (refused && uid !== undefined && (await handle.stat()).uid === uid) {
      return;
    }
    throw error;
  }
}

async function writeNewPrivateFile(
  filePath: string,
  contents: string,
  files: PrivateFileSystem,
  platform: NodeJS.Platform,
  uid: number | undefined,
): Promise<void> {
  const handle = await files.open(filePath, "wx", 0o600);
  try {
    try {
      if (platform !== "win32") await narrowMode(handle, uid);
      await handle.writeFile(contents, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await files.unlink(filePath).catch(() => undefined);
    throw error;
  }
}

async function readDestination(
  files: PrivateFileSystem,
  filePath: string,
): Promise<ReplacementTarget | null> {
  try {
    return await files.lstat(filePath);
  } catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    return null;
  }
}

/**
 * New files are created exclusively. A confirmed replacement is written
 * and synced beside the destination before being renamed over it.
 */
export async function writePrivateFile(
  filePath: string,
  contents: string,
  options: PrivateFileOptions = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const files = options.files ?? fs;
  const uid = options.uid ?? process.getuid?.();
  const existing = options.destination === undefined
    ? await readDestination(files, filePath)
    : options.destination;
  if (existing === null) {
    requireCurrentRequest(options.isCurrent);
    await writeNewPrivateFile(filePath, contents, files, platform, uid);
    return;
  }
  if (!existing.isFile() || (platform !== "win32" && existing.uid !== uid)) {
    throw new Error("Cannot replace this keystore destination");
  }

  const temporaryDirectory = await files.mkdtemp(
    path.join(path.dirname(filePath), ".6529-keystore-"),
  );
  const temporaryFile = path.join(temporaryDirectory, path.basename(filePath));
  try {
    await writeNewPrivateFile(temporaryFile, contents, files, platform, uid);
    const current = await readDestination(files, filePath);
    if (
      !current?.isFile() ||
      current.dev !== existing.dev ||
      current.ino !== existing.ino ||
      current.ctimeMs !== existing.ctimeMs
    ) {
      throw new Error("The keystore destination changed");
    }
    requireCurrentRequest(options.isCurrent);
    await files.rename(temporaryFile, filePath);
  } finally {
    await files.unlink(temporaryFile).catch(() => undefined);
    await files.rmdir(temporaryDirectory).catch(() => undefined);
  }
}

export interface KeystoreExportSteps {
  /**
   * Checks the typed wallet password and, only when it is right and
   * `approve` resolves true, decrypts the private key
   * (`SeedWalletSession.recover` with field "privateKey").
   */
  readonly recoverPrivateKey: (
    approve: () => Promise<boolean>,
  ) => Promise<WalletPasswordResult<WalletRecoveryResult>>;
  /** The native warning; true when the user chooses to continue. */
  readonly confirm: () => Promise<boolean>;
  /** The native Save dialog; the chosen path, or null when cancelled. */
  readonly chooseFile: (defaultName: string) => Promise<string | null>;
  /** False once the window, page or wallet session the request came from has changed. */
  readonly isCurrent: () => boolean;
  readonly now: () => Date;
  readonly writeFile?: (filePath: string, contents: string) => Promise<void>;
  readonly scrypt?: KeystoreScrypt;
}

/**
 * Saves an encrypted keystore file for one Classic seed wallet. Order: the
 * file password rules, then the wallet password, then the warning and the
 * Save dialog, then decryption, encryption, verification and writing. The
 * result carries the file's name only, never key material.
 */
export async function exportSeedWalletKeystore(
  address: unknown,
  filePassword: unknown,
  confirmation: unknown,
  steps: KeystoreExportSteps,
): Promise<WalletPasswordResult<WalletKeystoreExport>> {
  if (typeof address !== "string" || !isAddress(address)) {
    return { ok: false, code: "failed" };
  }
  if (checkKeystorePassword(filePassword, confirmation) !== null) {
    return { ok: false, code: "keystore-password-invalid" };
  }
  const password = filePassword as string;
  try {
    let filePath: string | null = null;
    let destination: ReplacementTarget | null = null;
    const recovered = await steps.recoverPrivateKey(async () => {
      if (!steps.isCurrent() || !(await steps.confirm())) return false;
      if (!steps.isCurrent()) return false;
      filePath = await steps.chooseFile(keystoreFileName(address, steps.now()));
      if (filePath === null || !steps.isCurrent()) return false;
      if (!steps.writeFile) destination = await readDestination(fs, filePath);
      return steps.isCurrent();
    });
    if (!recovered.ok) return recovered;
    const privateKey = normalizePrivateKey(recovered.value.privateKey);
    if (filePath === null || privateKey === null) {
      return { ok: false, code: "failed" };
    }
    const json = await createKeystoreJson(
      privateKey,
      address,
      password,
      steps.scrypt,
    );
    if (!steps.isCurrent()) return { ok: false, code: "unavailable" };
    if (steps.writeFile) await steps.writeFile(filePath, json);
    else await writePrivateFile(filePath, json, {
      destination,
      isCurrent: steps.isCurrent,
    });
    return { ok: true, value: { fileName: path.basename(filePath) } };
  } catch (error) {
    return {
      ok: false,
      code: error instanceof StaleKeystoreRequestError ? "unavailable" : "failed",
    };
  }
}

export interface ClipboardLike {
  readText(): Promise<string> | string;
  writeText(text: string): Promise<void> | void;
  clear(): void;
}

const PRIVATE_KEY_CLIPBOARD_IO_TIMEOUT_MS = 750;

/**
 * Copies a private key the user chose to copy, and clears the clipboard
 * after `delayMs` or at quit if it still holds that key.
 */
export function createPrivateKeyClipboard(
  clipboard: ClipboardLike,
  delayMs: number,
  timers: {
    readonly set: (run: () => void, ms: number) => unknown;
    readonly clear: (handle: unknown) => void;
  } = {
    set: (run, ms) => setTimeout(run, ms),
    clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  },
  quitTimeoutMs = PRIVATE_KEY_CLIPBOARD_IO_TIMEOUT_MS,
) {
  let pending: { readonly text: string; readonly handle: unknown } | null =
    null;
  let writes = Promise.resolve();
  let writesPending = 0;
  let quitCleanup: Promise<void> | null = null;
  const forget = () => {
    if (pending) timers.clear(pending.handle);
    pending = null;
  };
  const clearIfUnchanged = async (signal?: AbortSignal) => {
    const current = pending;
    if (!current || signal?.aborted) return;
    try {
      const text = await runShutdownStepWithTimeout(
        "Reading the clipboard",
        async () => clipboard.readText(),
        PRIVATE_KEY_CLIPBOARD_IO_TIMEOUT_MS,
      );
      if (signal?.aborted || pending !== current || writesPending > 0) return;
      if (text === current.text) clipboard.clear();
      forget();
    } catch {
      // Keep the record so quit can retry a failed timer cleanup.
    }
  };
  const copy = async (value: unknown): Promise<boolean> => {
    if (quitCleanup || !isPrivateKeyText(value)) return false;
    writesPending += 1;
    const write = writes.then(async () => {
      await clipboard.writeText(value);
      forget();
      const handle = timers.set(() => {
        void writes.then(() => {
          if (pending?.handle === handle) return clearIfUnchanged();
        });
      }, delayMs);
      pending = { text: value, handle };
    }).finally(() => {
      writesPending -= 1;
    });
    writes = write.catch(() => undefined);
    await write;
    return true;
  };
  const hasPendingCleanup = () => pending !== null || writesPending > 0;
  const clearAtQuit = (): Promise<void> => {
    if (quitCleanup) return quitCleanup;
    if (!hasPendingCleanup()) return Promise.resolve();
    const controller = new AbortController();
    quitCleanup = runShutdownStepWithTimeout(
      "Cleaning up the clipboard",
      async () => {
        await writes;
        await clearIfUnchanged(controller.signal);
      },
      quitTimeoutMs,
    ).catch(() => undefined).finally(() => {
      controller.abort();
      quitCleanup = null;
    });
    return quitCleanup;
  };
  return { copy, hasPendingCleanup, clearAtQuit };
}
