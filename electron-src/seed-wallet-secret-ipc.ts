// The wallet-page IPC handlers that show or export a Classic seed wallet's
// secrets (6529 decision D256). They live apart from index.ts so their
// refusals can be tested with fake events: index.ts passes in the window,
// the frame check, the lock shared with the other wallet dialogs, and the
// native dialogs. Nothing in this module logs.
import { getAddress, isAddress } from "ethers";
import type {
  WalletKeystoreExport,
  WalletPasswordResult,
  WalletRecoveryField,
  WalletRecoveryResult,
} from "../shared/wallet-passwords";
import {
  exportSeedWalletKeystore,
  type KeystoreExportSteps,
} from "./seed-wallet-export";

/** The parts of the main window these handlers use. */
export interface SecretWindow {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  setContentProtection(enable: boolean): void;
}

interface Timers {
  readonly set: (run: () => void, ms: number) => unknown;
  readonly clear: (handle: unknown) => void;
  readonly now: () => number;
}

const DEFAULT_TIMERS: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => performance.now(),
};

/**
 * How long screen-capture protection stays on after the page has released
 * the last secret (it releases only once it has drawn without it).
 */
export const SECRET_PROTECTION_OFF_DELAY_MS = 500;

/**
 * How long it stays on after a reload or navigation. The window can keep
 * showing the old page's last frame, with the secret, until the new page
 * draws, which can take a few seconds on a slow machine.
 */
export const SECRET_PROTECTION_RESET_OFF_DELAY_MS = 5_000;

/**
 * Counts the recovery phrases and private keys on screen. While any is, the
 * window asks the system to keep it out of screenshots, recordings and
 * screen sharing (Windows and macOS; Linux ignores it). `hold` turns the
 * protection on at once. The last `release` turns it off a moment later;
 * `reset`, when the page changes, a few seconds later. A minimized or
 * hidden window keeps its last frame, which may still show the secret, so
 * the protection stays on while the window is off screen and for a full
 * delay after it is back (`windowShown`, or the next check that finds it on
 * screen).
 */
export function createSecretWindowProtection(
  getWindow: () => SecretWindow | null,
  offDelayMs: number = SECRET_PROTECTION_OFF_DELAY_MS,
  timers: Timers = DEFAULT_TIMERS,
  resetOffDelayMs: number = SECRET_PROTECTION_RESET_OFF_DELAY_MS,
) {
  let views = 0;
  let pendingOff: unknown = null;
  let pendingDelay = offDelayMs;
  let navigationGraceUntil = 0;
  let sawOffScreen = false;
  const apply = (enable: boolean) => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return;
    try {
      window.setContentProtection(enable);
    } catch {
      // Not supported on this system; nothing else to do.
    }
  };
  /** False while the window is minimized or hidden. */
  const onScreen = () => {
    const window = getWindow();
    if (!window || window.isDestroyed()) return true;
    try {
      return !window.isMinimized() && window.isVisible();
    } catch {
      return false;
    }
  };
  const cancelOff = () => {
    sawOffScreen = false;
    if (pendingOff === null) return;
    timers.clear(pendingOff);
    pendingOff = null;
  };
  const check = () => {
    pendingOff = null;
    if (views !== 0) return;
    if (!onScreen()) {
      // Still showing its last frame; check again after another delay.
      sawOffScreen = true;
      pendingOff = timers.set(check, pendingDelay);
      return;
    }
    if (sawOffScreen) {
      // Back on screen without a restore or show event: allow a full
      // delay for it to draw before turning the protection off.
      sawOffScreen = false;
      pendingOff = timers.set(check, pendingDelay);
      return;
    }
    apply(false);
  };
  const scheduleOff = (delay: number) => {
    cancelOff();
    pendingDelay = delay;
    pendingOff = timers.set(check, delay);
  };
  return {
    hold(): void {
      cancelOff();
      views += 1;
      apply(true);
    },
    release(): void {
      if (views === 0) return;
      views -= 1;
      if (views === 0) {
        scheduleOff(Math.max(offDelayMs, navigationGraceUntil - timers.now()));
      }
    },
    /** The page changed; a turn-off already counting down waits the longer delay. */
    reset(): void {
      if (views === 0 && pendingOff === null) return;
      views = 0;
      navigationGraceUntil = timers.now() + resetOffDelayMs;
      scheduleOff(resetOffDelayMs);
    },
    /**
     * The window was restored or shown. A turn-off still counting down
     * starts its delay again from now.
     */
    windowShown(): void {
      if (views === 0 && pendingOff !== null) scheduleOff(pendingDelay);
    },
    /** How many secrets are on screen. */
    count: (): number => views,
  };
}

export type SecretWindowProtection = ReturnType<
  typeof createSecretWindowProtection
>;

/** The lock shared with the other wallet dialogs (save prompt, system authentication). */
export interface WalletPromptLock {
  /** True while another wallet dialog is open. */
  readonly busy: () => boolean;
  readonly begin: (controller: AbortController) => void;
  readonly end: (controller: AbortController) => void;
}

export interface WalletSecretIpcOptions<Event, Window extends SecretWindow> {
  readonly window: () => Window | null;
  /** True only for the main window's main frame at the bound origin. */
  readonly isMainRenderer: (event: Event) => boolean;
  /** Changes on every main-frame navigation. */
  readonly navigation: () => number;
  readonly prompts: WalletPromptLock;
  readonly protection: SecretWindowProtection;
  /** `SeedWalletSession.recover`: the typed password, then `approve`, then decryption. */
  readonly recover: (
    address: string,
    field: WalletRecoveryField,
    password: unknown,
    approve: () => Promise<boolean>,
  ) => Promise<WalletPasswordResult<WalletRecoveryResult>>;
  /** The native warning before a phrase or private key is shown. */
  readonly confirmReveal: (
    owner: Window,
    displayAddress: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** The native warning before a keystore file is saved. */
  readonly confirmKeystore: (
    owner: Window,
    displayAddress: string,
    signal: AbortSignal,
  ) => Promise<boolean>;
  /** The native Save dialog; the chosen path, or null when cancelled. */
  readonly chooseKeystoreFile: (
    owner: Window,
    defaultName: string,
  ) => Promise<string | null>;
  readonly copyPrivateKey: (value: unknown) => Promise<boolean>;
  readonly now: () => Date;
  /** A cheaper scrypt or a different writer (tests). */
  readonly keystore?: Pick<KeystoreExportSteps, "scrypt" | "writeFile">;
}

/**
 * The handlers for `wallet-passwords:recover`, `:export-keystore`,
 * `:copy-private-key` and `:release-window-protection`. Each throws for a
 * sender other than the main window's main frame at the bound origin. The
 * two that open native dialogs also refuse while the window is hidden or
 * another wallet dialog is open.
 */
export function createWalletSecretIpc<Event, Window extends SecretWindow>(
  options: WalletSecretIpcOptions<Event, Window>,
) {
  const requireMainRenderer = (event: Event) => {
    if (!options.isMainRenderer(event)) {
      throw new Error("Wallet password request is not allowed");
    }
  };

  /** The main window, when it is on screen and no other wallet dialog is open. */
  const freeWindow = (): Window | null => {
    const owner = options.window();
    if (!owner || owner.isDestroyed() || !owner.isVisible()) return null;
    return options.prompts.busy() ? null : owner;
  };

  /** Takes the dialog lock for one request; `isCurrent` turns false once the page or window changes. */
  const begin = (event: Event, owner: Window) => {
    const navigation = options.navigation();
    const controller = new AbortController();
    options.prompts.begin(controller);
    const isCurrent = () =>
      !controller.signal.aborted &&
      navigation === options.navigation() &&
      options.isMainRenderer(event) &&
      !owner.isDestroyed();
    return { controller, isCurrent };
  };

  const recover = async (
    event: Event,
    address: unknown,
    field: unknown,
    password: unknown,
  ): Promise<WalletPasswordResult<WalletRecoveryResult>> => {
    requireMainRenderer(event);
    const owner = freeWindow();
    if (!owner) return { ok: false, code: "busy" };
    if (
      typeof address !== "string" ||
      !isAddress(address) ||
      (field !== "mnemonic" && field !== "privateKey")
    ) {
      return { ok: false, code: "failed" };
    }
    const displayAddress = getAddress(address);
    const { controller, isCurrent } = begin(event, owner);
    try {
      const result = await options.recover(
        address,
        field,
        password,
        async () =>
          isCurrent() &&
          (await options.confirmReveal(owner, displayAddress, controller.signal)) &&
          isCurrent(),
      );
      if (!isCurrent()) return { ok: false, code: "unavailable" };
      // Capture protection goes on before the secret leaves this process, so
      // the page never draws it unprotected. The page releases it once the
      // secret has left the screen; a navigation resets it.
      if (result.ok) options.protection.hold();
      return result;
    } finally {
      options.prompts.end(controller);
    }
  };

  const exportKeystore = async (
    event: Event,
    address: unknown,
    walletPassword: unknown,
    filePassword: unknown,
    confirmation: unknown,
  ): Promise<WalletPasswordResult<WalletKeystoreExport>> => {
    requireMainRenderer(event);
    const owner = freeWindow();
    if (!owner) return { ok: false, code: "busy" };
    if (typeof address !== "string" || !isAddress(address)) {
      return { ok: false, code: "failed" };
    }
    const displayAddress = getAddress(address);
    const { controller, isCurrent } = begin(event, owner);
    try {
      return await exportSeedWalletKeystore(address, filePassword, confirmation, {
        recoverPrivateKey: (approve) =>
          options.recover(address, "privateKey", walletPassword, approve),
        confirm: async () =>
          (await options.confirmKeystore(owner, displayAddress, controller.signal)) &&
          isCurrent(),
        chooseFile: (defaultName) => options.chooseKeystoreFile(owner, defaultName),
        isCurrent,
        now: options.now,
        ...options.keystore,
      });
    } finally {
      options.prompts.end(controller);
    }
  };

  const copyPrivateKey = (event: Event, value: unknown): Promise<boolean> => {
    requireMainRenderer(event);
    return options.copyPrivateKey(value);
  };

  const releaseWindowProtection = (event: Event): void => {
    requireMainRenderer(event);
    options.protection.release();
  };

  return { recover, exportKeystore, copyPrivateKey, releaseWindowProtection };
}
