"use client";

import {
  ConfirmModalShell,
  confirmBtnPrimary,
  confirmBtnSecondary,
  confirmInputClass,
} from "@/components/shared/ConfirmModalShell";
import { faEye, faEyeSlash } from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { useRef, useState } from "react";
import type {
  WalletRecoveryField,
  WalletRecoveryResult,
} from "@/shared/wallet-passwords";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";

export const SEED_MIN_PASS_LENGTH = 6;

const showTimedError = (
  message: string,
  setError: (value: string) => void,
  timeoutRef: { current: NodeJS.Timeout | null }
) => {
  if (timeoutRef.current) clearTimeout(timeoutRef.current);
  setError(message);
  timeoutRef.current = setTimeout(() => {
    setError("");
    timeoutRef.current = null;
  }, 5000);
};

export function UnlockSeedWalletModal(
  props: Readonly<{
    show: boolean;
    address: string;
    field: WalletRecoveryField;
    onUnlock: (result: WalletRecoveryResult) => void;
    onHide: () => void;
  }>
) {
  const [walletPass, setWalletPass] = useState("");
  const locale = useBrowserLocale();
  const [passHidden, setPassHidden] = useState(true);
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);

  const showError = (message: string) => {
    showTimedError(message, setError, timeoutRef);
  };

  const handleHide = () => {
    setWalletPass("");
    setError("");
    setPassHidden(true);
    props.onHide();
  };

  const canUnlock = walletPass.length >= SEED_MIN_PASS_LENGTH;

  const showUnlockError = (message: string) => {
    showError(message);
    inputRef.current?.focus();
    inputRef.current?.select();
  };

  const handleUnlock = async () => {
    if (unlocking || !canUnlock) return;
    setError("");
    setUnlocking(true);
    try {
      const result = await window.walletPasswords?.recover(
        props.address, props.field, walletPass
      );
      if (!result?.ok) {
        if (result?.code === "cancelled") return;
        showUnlockError(t(locale, "desktop.walletPasswords.unlockFailed"));
        return;
      }
      props.onUnlock(result.value);
      handleHide();
    } catch {
      showUnlockError(t(locale, "desktop.walletPasswords.unlockFailed"));
    } finally {
      setUnlocking(false);
    }
  };

  return (
    <ConfirmModalShell
      show={props.show}
      title={t(locale, "desktop.walletPasswords.unlockTitle")}
      onBackdropClick={() => {
        if (!unlocking) handleHide();
      }}
      footer={
        <>
          <button
            type="button"
            disabled={unlocking}
            onClick={handleHide}
            className={confirmBtnSecondary}
          >
            {t(locale, "desktop.walletPasswords.cancel")}
          </button>
          <button
            type="button"
            disabled={unlocking || !canUnlock}
            onClick={handleUnlock}
            className={confirmBtnPrimary}
          >
            {t(
              locale,
              unlocking ? "desktop.walletPasswords.unlocking" : "desktop.walletPasswords.unlock"
            )}
          </button>
        </>
      }
    >
      <div className="tw-flex tw-select-none tw-items-center tw-justify-between tw-pb-1 tw-pt-3">
        <label htmlFor="unlock-wallet-password">
          {t(locale, "desktop.walletPasswords.walletPassword")}
        </label>
        <button
          type="button"
          onClick={() => setPassHidden(!passHidden)}
          aria-label={t(
            locale,
            passHidden
              ? "desktop.walletPasswords.showPassword"
              : "desktop.walletPasswords.hidePassword"
          )}
          className="tw-rounded-lg tw-border-0 tw-bg-transparent tw-p-1 tw-text-inherit focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400"
        >
          <FontAwesomeIcon
            icon={passHidden ? faEyeSlash : faEye}
            height={18}
            aria-hidden="true"
            className="tw-cursor-pointer"
          />
        </button>
      </div>
      <input
        id="unlock-wallet-password"
        readOnly={unlocking}
        autoComplete="current-password"
        ref={inputRef}
        autoFocus
        type={passHidden ? "password" : "text"}
        placeholder="******"
        value={walletPass}
        className={confirmInputClass}
        onChange={(e) => {
          const value = e.target.value;
          if (/^\S*$/.test(value)) setWalletPass(value);
          else showError(t(locale, "desktop.walletPasswords.passwordWhitespace"));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") void handleUnlock();
        }}
      />
      <p className="tw-mb-1 tw-mt-4" aria-live="polite">
        {error ? (
          <span className="tw-text-red-400">{error}</span>
        ) : (
          t(locale, "desktop.walletPasswords.unlockPrompt")
        )}
      </p>
    </ConfirmModalShell>
  );
}
