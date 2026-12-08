"use client";

// Taking a Classic seed wallet to another wallet app (6529 decision D256).
// The encrypted file is made and written by the main process; this page only
// collects the passwords and never sees the private key on that path. The
// recovery phrase and the private key are each shown once, in a dialog with
// copying blocked, and only for a few minutes.

import {
  ConfirmModalShell,
  confirmBtnPrimary,
  confirmBtnSecondary,
  confirmBtnSecondarySmall,
  confirmInputClass,
} from "@/components/shared/ConfirmModalShell";
import { useConfirm } from "@/contexts/ConfirmContext";
import { useToast } from "@/contexts/ToastContext";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import type { SupportedLocale } from "@/i18n/locales";
import { t } from "@/i18n/messages";
import {
  checkKeystorePassword,
  KEYSTORE_PASSWORD_MAX_LENGTH,
  KEYSTORE_PASSWORD_MIN_LENGTH,
  type KeystorePasswordProblem,
} from "@/shared/seed-wallet-export";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { SEED_MIN_PASS_LENGTH } from "./SeedWalletModal";

/** A recovery phrase or private key dialog closes by itself after this long. */
const SECRET_DIALOG_MINUTES = 5;
const SECRET_DIALOG_WARNING_SECONDS = 30;

/** Tells main that a secret it returned has left the screen. */
function releaseWindowProtection(): void {
  try {
    void window.walletPasswords?.releaseWindowProtection().catch(() => undefined);
  } catch {
    // Main resets the protection when the page changes.
  }
}

/**
 * Releases once the page is visible and has drawn two more frames, so a
 * frame without the secret is on screen before capture is allowed again. A
 * hidden or minimized page draws nothing, so it waits until it is shown.
 */
function releaseWhenRedrawn(): void {
  const nextFrame = (run: () => void) => {
    if (typeof globalThis.requestAnimationFrame === "function") {
      globalThis.requestAnimationFrame(() => run());
    } else {
      setTimeout(run, 16);
    }
  };
  const afterTwoFrames = () => nextFrame(() => nextFrame(releaseWindowProtection));
  if (document.visibilityState !== "hidden") {
    afterTwoFrames();
    return;
  }
  const onVisible = () => {
    if (document.visibilityState === "hidden") return;
    document.removeEventListener("visibilitychange", onVisible);
    afterTwoFrames();
  };
  document.addEventListener("visibilitychange", onVisible);
}

function isEmptySecret(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  return (typeof value === "string" || Array.isArray(value)) && value.length === 0;
}

/**
 * A recovery phrase or private key that `walletPasswords.recover` returned.
 * Main turned on screen-capture protection before returning it, so the
 * secret is never drawn unprotected; this hook tells main when the secret
 * has left the screen: after `close` or unmount once the page has drawn
 * without it, and at once when another secret replaces it. A result without
 * the secret (missing or empty), or one that arrives after unmount, is
 * released at once, since it was never drawn.
 */
export function useRevealedSecret<T>(): {
  readonly secret: T | null;
  readonly open: (value: T | null | undefined) => void;
  readonly close: () => void;
} {
  const [secret, setSecret] = useState<T | null>(null);
  const held = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (held.current) {
        held.current = false;
        releaseWhenRedrawn();
      }
    };
  }, []);

  const open = useCallback((value: T | null | undefined) => {
    if (isEmptySecret(value) || !mounted.current) {
      releaseWindowProtection();
      return;
    }
    if (held.current) releaseWindowProtection();
    held.current = true;
    setSecret(value as T);
  }, []);

  const close = useCallback(() => {
    setSecret(null);
    if (held.current) {
      held.current = false;
      releaseWhenRedrawn();
    }
  }, []);

  return { secret, open, close };
}

const BLOCKED_EVENTS = ["copy", "cut", "contextmenu", "dragstart"] as const;

/**
 * While a secret dialog is open: blocks copying, cutting, dragging and the
 * context menu on the whole page (a copy goes to the node where the
 * selection starts, which may be outside the secret), and closes the dialog
 * after a few minutes or when the window is hidden or minimized. While it
 * stays visible, the user can extend the timer.
 */
function useSecretDialogGuards(show: boolean, onClose: () => void) {
  const [copyBlocked, setCopyBlocked] = useState(false);
  const [expiring, setExpiring] = useState(false);
  const restartTimer = useRef<() => void>(() => undefined);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!show) {
      setCopyBlocked(false);
      setExpiring(false);
      return undefined;
    }
    const block = (event: Event) => {
      event.preventDefault();
      setCopyBlocked(true);
    };
    const close = () => onCloseRef.current();
    const closeWhenHidden = () => {
      if (document.visibilityState === "hidden") close();
    };
    for (const name of BLOCKED_EVENTS) {
      document.addEventListener(name, block, true);
    }
    document.addEventListener("visibilitychange", closeWhenHidden);
    // Keep an extendable warning interval even when the renderer timer was
    // delayed. Hiding or minimizing the window still closes it immediately.
    let warningTimer: ReturnType<typeof setTimeout> | undefined;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    const clearTimers = () => {
      clearTimeout(warningTimer);
      clearTimeout(closeTimer);
    };
    restartTimer.current = () => {
      clearTimers();
      setExpiring(false);
      warningTimer = setTimeout(() => {
        setExpiring(true);
        closeTimer = setTimeout(close, SECRET_DIALOG_WARNING_SECONDS * 1000);
      }, SECRET_DIALOG_MINUTES * 60_000 - SECRET_DIALOG_WARNING_SECONDS * 1000);
    };
    restartTimer.current();
    // The window may already be hidden when the secret arrives.
    closeWhenHidden();
    return () => {
      for (const name of BLOCKED_EVENTS) {
        document.removeEventListener(name, block, true);
      }
      document.removeEventListener("visibilitychange", closeWhenHidden);
      clearTimers();
      restartTimer.current = () => undefined;
    };
  }, [show]);

  return { copyBlocked, expiring, extend: () => restartTimer.current() };
}

function SecretDialogTimeout({
  expiring,
  extend,
  locale,
}: Readonly<{
  expiring: boolean;
  extend: () => void;
  locale: SupportedLocale;
}>) {
  return (
    <>
      <p className="tw-mb-2 tw-mt-2 tw-text-sm tw-text-amber-300" role="status">
        {expiring
          ? t(locale, "desktop.walletExport.timeoutWarning", {
              seconds: SECRET_DIALOG_WARNING_SECONDS,
            })
          : null}
      </p>
      <button
        type="button"
        className={confirmBtnSecondarySmall}
        onClick={extend}
      >
        {t(locale, "desktop.walletExport.extendTimeout")}
      </button>
    </>
  );
}

const PROBLEM_KEYS = {
  "too-short": "desktop.walletExport.problem.tooShort",
  "too-long": "desktop.walletExport.problem.tooLong",
  characters: "desktop.walletExport.problem.characters",
  "edge-space": "desktop.walletExport.problem.edgeSpace",
  mismatch: "desktop.walletExport.problem.mismatch",
} as const satisfies Record<KeystorePasswordProblem, string>;

/** The message for a file password problem, or null before the user types. */
function keystorePasswordMessage(
  locale: SupportedLocale,
  problem: KeystorePasswordProblem | null,
  password: string,
  confirmation: string
): string | null {
  if (!password) return null;
  if (!problem || (problem === "mismatch" && !confirmation)) return null;
  return t(locale, PROBLEM_KEYS[problem], {
    count:
      problem === "too-long"
        ? KEYSTORE_PASSWORD_MAX_LENGTH
        : KEYSTORE_PASSWORD_MIN_LENGTH,
  });
}

export function ExportKeystoreModal(
  props: Readonly<{
    show: boolean;
    address: string;
    name: string;
    onHide: () => void;
  }>
) {
  const locale = useBrowserLocale();
  const { showToast } = useToast();
  const ids = useId();
  const [walletPass, setWalletPass] = useState("");
  const [filePass, setFilePass] = useState("");
  const [filePassAgain, setFilePassAgain] = useState("");
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [wrongWalletPassword, setWrongWalletPassword] = useState(false);

  const reset = () => {
    setWalletPass("");
    setFilePass("");
    setFilePassAgain("");
    setAcknowledged(false);
    setError("");
    setWrongWalletPassword(false);
  };

  const hide = () => {
    if (saving) return;
    reset();
    props.onHide();
  };

  const passwordProblem = checkKeystorePassword(filePass, filePassAgain);
  const passwordMessage = keystorePasswordMessage(
    locale,
    passwordProblem,
    filePass,
    filePassAgain
  );
  const canSave =
    !saving &&
    acknowledged &&
    walletPass.length >= SEED_MIN_PASS_LENGTH &&
    passwordProblem === null;

  const save = async () => {
    if (!canSave) return;
    setError("");
    setWrongWalletPassword(false);
    setSaving(true);
    try {
      const result = await window.walletPasswords?.exportKeystore(
        props.address,
        walletPass,
        filePass,
        filePassAgain
      );
      if (result?.ok) {
        showToast(
          t(locale, "desktop.walletExport.saved", {
            fileName: result.value.fileName,
          }),
          "success"
        );
        reset();
        props.onHide();
        return;
      }
      if (result?.code === "cancelled") return;
      setWrongWalletPassword(result?.code === "invalid-password");
      setError(
        t(
          locale,
          result?.code === "invalid-password"
            ? "desktop.walletPasswords.unlockFailed"
            : result?.code === "busy"
              ? "desktop.walletExport.busy"
              : "desktop.walletExport.saveFailed"
        )
      );
    } catch {
      setError(t(locale, "desktop.walletExport.saveFailed"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <ConfirmModalShell
      show={props.show}
      title={t(locale, "desktop.walletExport.keystoreTitle")}
      descriptionId={`${ids}-intro`}
      onBackdropClick={hide}
      footer={
        <>
          <button
            type="button"
            disabled={saving}
            onClick={hide}
            className={confirmBtnSecondary}
          >
            {t(locale, "desktop.walletPasswords.cancel")}
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => void save()}
            className={confirmBtnPrimary}
          >
            {t(
              locale,
              saving
                ? "desktop.walletExport.saving"
                : "desktop.walletExport.save"
            )}
          </button>
        </>
      }
    >
      <p id={`${ids}-intro`} className="tw-mb-3 tw-mt-0 tw-text-sm">
        {t(locale, "desktop.walletExport.keystoreIntro", { name: props.name })}
      </p>
      <label htmlFor={`${ids}-wallet`} className="tw-block tw-pb-1">
        {t(locale, "desktop.walletPasswords.walletPassword")}
      </label>
      <input
        id={`${ids}-wallet`}
        type="password"
        autoComplete="current-password"
        autoFocus
        readOnly={saving}
        aria-invalid={wrongWalletPassword || undefined}
        aria-describedby={wrongWalletPassword ? `${ids}-error` : undefined}
        value={walletPass}
        className={confirmInputClass}
        onChange={(event) => {
          setWalletPass(event.target.value.replace(/\s/g, ""));
          if (wrongWalletPassword) {
            setWrongWalletPassword(false);
            setError("");
          }
        }}
      />
      <label htmlFor={`${ids}-file`} className="tw-block tw-pb-1 tw-pt-3">
        {t(locale, "desktop.walletExport.filePassword")}
      </label>
      <input
        id={`${ids}-file`}
        type="password"
        autoComplete="new-password"
        readOnly={saving}
        aria-invalid={!!passwordMessage && passwordProblem !== "mismatch"}
        aria-describedby={`${ids}-help ${ids}-problem`}
        maxLength={KEYSTORE_PASSWORD_MAX_LENGTH + 1}
        value={filePass}
        className={confirmInputClass}
        onChange={(event) => setFilePass(event.target.value)}
      />
      <label htmlFor={`${ids}-again`} className="tw-block tw-pb-1 tw-pt-3">
        {t(locale, "desktop.walletExport.filePasswordConfirm")}
      </label>
      <input
        id={`${ids}-again`}
        type="password"
        autoComplete="new-password"
        readOnly={saving}
        aria-invalid={!!passwordMessage && passwordProblem === "mismatch"}
        aria-describedby={`${ids}-problem`}
        maxLength={KEYSTORE_PASSWORD_MAX_LENGTH + 1}
        value={filePassAgain}
        className={confirmInputClass}
        onChange={(event) => setFilePassAgain(event.target.value)}
      />
      <p
        id={`${ids}-help`}
        className="tw-mb-0 tw-mt-2 tw-text-sm tw-text-iron-400"
      >
        {t(locale, "desktop.walletExport.filePasswordHelp", {
          count: KEYSTORE_PASSWORD_MIN_LENGTH,
        })}
      </p>
      <p
        id={`${ids}-problem`}
        className="tw-text-red-400 tw-mb-0 tw-mt-1 tw-min-h-5 tw-text-sm"
        aria-live="polite"
      >
        {passwordMessage}
      </p>
      <label className="tw-mt-3 tw-flex tw-items-start tw-gap-2 tw-text-sm">
        <input
          type="checkbox"
          className="tw-mt-0.5 tw-size-4 tw-shrink-0"
          checked={acknowledged}
          disabled={saving}
          onChange={(event) => setAcknowledged(event.target.checked)}
        />
        {t(locale, "desktop.walletExport.acknowledge")}
      </label>
      <p
        id={`${ids}-error`}
        className="tw-mb-1 tw-mt-3 tw-text-sm"
        aria-live="polite"
      >
        {error ? <span className="tw-text-red-400">{error}</span> : null}
      </p>
    </ConfirmModalShell>
  );
}

/**
 * The recovery phrase, shown once after the wallet password and the native
 * warning. Copying, cutting, dragging and the context menu are blocked, the
 * window blocks screen capture while it is open (main turned that on before
 * the words arrived), and it closes after a few minutes or when the window
 * is hidden. Closing drops the words: seeing them again needs the password
 * again.
 */
export function RecoveryPhraseDialog(
  props: Readonly<{
    words: readonly string[] | null;
    name: string;
    onClose: () => void;
  }>
) {
  const locale = useBrowserLocale();
  const ids = useId();
  const [confirmed, setConfirmed] = useState(false);
  const show = props.words !== null && props.words.length > 0;
  const { copyBlocked, expiring, extend } = useSecretDialogGuards(
    show,
    props.onClose
  );

  useEffect(() => {
    if (!show) setConfirmed(false);
  }, [show]);

  const words = (props.words ?? []).map((word, index) => ({
    position: index + 1,
    word,
  }));
  return (
    <ConfirmModalShell
      show={show}
      title={t(locale, "desktop.walletExport.phraseTitle", {
        name: props.name,
      })}
      descriptionId={`${ids}-warning`}
      dismissOnBackdropClick={false}
      onBackdropClick={props.onClose}
      footer={
        <button
          type="button"
          disabled={!confirmed}
          onClick={props.onClose}
          className={confirmBtnPrimary}
        >
          {t(locale, "desktop.walletExport.done")}
        </button>
      }
    >
      <p
        id={`${ids}-warning`}
        className="tw-mb-3 tw-mt-0 tw-text-sm tw-text-amber-300"
      >
        {t(locale, "desktop.walletExport.phraseWarning")}
      </p>
      <ol className="tw-m-0 tw-grid tw-select-none tw-list-none tw-grid-cols-2 tw-gap-2 tw-p-0 sm:tw-grid-cols-3">
        {words.map(({ position, word }) => (
          <li
            key={position}
            className="tw-flex tw-gap-2 tw-rounded-lg tw-px-3 tw-py-2 tw-ring-1 tw-ring-inset tw-ring-iron-800"
          >
            <span className="tw-text-iron-400">{position}</span>
            <span className="tw-font-medium">{word}</span>
          </li>
        ))}
      </ol>
      <p className="tw-mb-0 tw-mt-3 tw-text-sm tw-text-iron-400">
        {t(locale, "desktop.walletExport.phraseOnce")}{" "}
        {t(locale, "desktop.walletExport.closesSoon", {
          minutes: SECRET_DIALOG_MINUTES,
        })}
      </p>
      <p
        className="tw-mb-0 tw-mt-1 tw-min-h-5 tw-text-sm tw-text-amber-300"
        aria-live="polite"
      >
        {copyBlocked
          ? t(locale, "desktop.walletExport.phraseCopyBlocked")
          : null}
      </p>
      <SecretDialogTimeout expiring={expiring} extend={extend} locale={locale} />
      <label className="tw-mt-2 tw-flex tw-items-start tw-gap-2 tw-text-sm">
        <input
          type="checkbox"
          className="tw-mt-0.5 tw-size-4 tw-shrink-0"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        {t(locale, "desktop.walletExport.phraseConfirm", {
          count: words.length,
        })}
      </label>
    </ConfirmModalShell>
  );
}

/**
 * The private key, shown once after the wallet password and the native
 * warning, with the same protections as the recovery phrase. It can be
 * copied only with the Copy button, after a confirmation; main removes it
 * from the clipboard after a minute if it is still there.
 */
export function PrivateKeyDialog(
  props: Readonly<{
    privateKey: string | null;
    name: string;
    onClose: () => void;
  }>
) {
  const locale = useBrowserLocale();
  const ids = useId();
  const { showConfirm } = useConfirm();
  const { showToast } = useToast();
  const show = props.privateKey !== null && props.privateKey.length > 0;
  const { copyBlocked, expiring, extend } = useSecretDialogGuards(
    show,
    props.onClose
  );
  // The key the Copy confirmation may copy: none once the dialog has closed.
  const keyRef = useRef<{ key: string; reveal: symbol } | null>(null);

  useLayoutEffect(() => {
    keyRef.current = props.privateKey
      ? { key: props.privateKey, reveal: Symbol() }
      : null;
    return () => {
      keyRef.current = null;
    };
  }, [props.privateKey]);

  const copy = () => {
    const reveal = keyRef.current?.reveal;
    showConfirm(
      t(locale, "desktop.walletExport.copyKeyTitle"),
      t(locale, "desktop.walletExport.copyKeyMessage"),
      () => {
        const current = keyRef.current;
        const key = current?.reveal === reveal ? current?.key : undefined;
        if (!key) {
          showToast(
            t(locale, "desktop.walletExport.copyKeyClosed"),
            "error",
            true
          );
          return;
        }
        void (async () => {
          try {
            if (await window.walletPasswords?.copyPrivateKey(key)) {
              showToast(
                t(locale, "desktop.walletExport.copyKeyDone"),
                "success",
                true
              );
              return;
            }
          } catch {
            // Reported below without details.
          }
          showToast(
            t(locale, "desktop.walletExport.copyKeyFailed"),
            "error",
            true
          );
        })();
      }
    );
  };

  return (
    <ConfirmModalShell
      show={show}
      title={t(locale, "desktop.walletExport.keyTitle", { name: props.name })}
      descriptionId={`${ids}-warning`}
      dismissOnBackdropClick={false}
      onBackdropClick={props.onClose}
      footer={
        <>
          <button
            type="button"
            onClick={copy}
            className={confirmBtnSecondary}
          >
            {t(locale, "desktop.walletExport.keyCopy")}
          </button>
          <button
            type="button"
            onClick={props.onClose}
            className={confirmBtnPrimary}
          >
            {t(locale, "desktop.walletExport.done")}
          </button>
        </>
      }
    >
      <p
        id={`${ids}-warning`}
        className="tw-mb-3 tw-mt-0 tw-text-sm tw-text-amber-300"
      >
        {t(locale, "desktop.walletExport.keyWarning")}
      </p>
      <p className="tw-m-0 tw-select-none tw-break-all tw-rounded-lg tw-px-3 tw-py-2 tw-font-mono tw-text-sm tw-ring-1 tw-ring-inset tw-ring-iron-800">
        {props.privateKey}
      </p>
      <p className="tw-mb-0 tw-mt-3 tw-text-sm tw-text-iron-400">
        {t(locale, "desktop.walletExport.keyOnce")}{" "}
        {t(locale, "desktop.walletExport.closesSoon", {
          minutes: SECRET_DIALOG_MINUTES,
        })}
      </p>
      <p
        className="tw-mb-0 tw-mt-1 tw-min-h-5 tw-text-sm tw-text-amber-300"
        aria-live="polite"
      >
        {copyBlocked ? t(locale, "desktop.walletExport.keyCopyBlocked") : null}
      </p>
      <SecretDialogTimeout expiring={expiring} extend={extend} locale={locale} />
    </ConfirmModalShell>
  );
}

/** The "Move this wallet to another app" section of a Classic wallet page. */
export function SeedWalletExportPanel(
  props: Readonly<{
    mnemonicAvailable: boolean;
    onSaveFile: () => void;
    onShowPhrase: () => void;
  }>
) {
  const locale = useBrowserLocale();
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="tw-mt-5 tw-rounded-xl tw-bg-iron-900 tw-p-4 tw-ring-1 tw-ring-inset tw-ring-iron-700"
    >
      <h4 id={headingId} className="tw-m-0 tw-text-base tw-font-semibold">
        {t(locale, "desktop.walletExport.sectionTitle")}
      </h4>
      <p className="tw-mb-3 tw-mt-2 tw-text-sm">
        {t(locale, "desktop.walletExport.sectionIntro")}
      </p>
      <div className="tw-flex tw-flex-col tw-gap-3 sm:tw-flex-row">
        <div className="tw-flex-1">
          <button
            type="button"
            className={confirmBtnPrimary}
            onClick={props.onSaveFile}
          >
            {t(locale, "desktop.walletExport.keystoreButton")}
          </button>
          <p className="tw-mb-0 tw-mt-2 tw-text-sm tw-text-iron-400">
            {t(locale, "desktop.walletExport.keystoreHelp")}
          </p>
        </div>
        <div className="tw-flex-1">
          {props.mnemonicAvailable ? (
            <>
              <button
                type="button"
                className={confirmBtnSecondarySmall}
                onClick={props.onShowPhrase}
              >
                {t(locale, "desktop.walletExport.phraseButton")}
              </button>
              <p className="tw-mb-0 tw-mt-2 tw-text-sm tw-text-iron-400">
                {t(locale, "desktop.walletExport.phraseHelp")}
              </p>
            </>
          ) : (
            <p className="tw-m-0 tw-text-sm tw-text-iron-400">
              {t(locale, "desktop.walletExport.phraseUnavailable")}
            </p>
          )}
        </div>
      </div>
      <p className="tw-mb-0 tw-mt-3 tw-text-sm tw-font-medium">
        {t(locale, "desktop.walletExport.never")}
      </p>
    </section>
  );
}
