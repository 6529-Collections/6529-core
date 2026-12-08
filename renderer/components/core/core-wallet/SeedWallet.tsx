"use client";

import { useSeizeConnectContext } from "@/components/auth/SeizeConnectContext";
import { useConfirm } from "@/contexts/ConfirmContext";
import { useToast } from "@/contexts/ToastContext";
import { confirmBtnSecondarySmall } from "@/components/shared/ConfirmModalShell";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { useSavedWalletPassword } from "@/hooks/useSavedWalletPassword";
import { t } from "@/i18n/messages";
import { deleteSeedWallet, getSeedWallet } from "@/electron";
import { MNEMONIC_NA } from "@/electron-constants";
import { getRandomKey, openInExternalBrowser } from "@/helpers";
import {
  areEqualAddresses,
  fromGWEI,
  getAddressEtherscanLink,
} from "@/helpers/Helpers";
import { ISeedWallet } from "@/shared/types";
import {
  faCircleArrowLeft,
  faCopy,
  faExternalLink,
  faEyeSlash,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { Tooltip } from "react-tooltip";
import { sepolia } from "viem/chains";
import { useBalance, useChainId } from "wagmi";
import DotLoader, { Spinner } from "../../dotLoader/DotLoader";
import {
  ExportKeystoreModal,
  PrivateKeyDialog,
  RecoveryPhraseDialog,
  SeedWalletExportPanel,
  useRevealedSecret,
} from "./SeedWalletExport";
import { UnlockSeedWalletModal } from "./SeedWalletModal";

/** What the page shows in place of the private key; the key itself appears only in its dialog. */
const MASKED_PRIVATE_KEY = `0x${"x".repeat(64)}`;

export default function SeedWallet(
  props: Readonly<{
    address: string;
  }>
) {
  const router = useRouter();
  const chainId = useChainId();
  const { showConfirm } = useConfirm();
  const { showToast } = useToast();
  const account = useSeizeConnectContext();

  const balance = useBalance({
    address: props.address as `0x${string}`,
    chainId: chainId,
  });

  const [mnemonicAvailable, setMnemonicAvailable] = useState(false);

  const [seedWallet, setSeedWallet] = useState<ISeedWallet | null>(null);
  const [phrase, setPhrase] = useState<string[]>(Array(12).fill(""));
  const [fetching, setFetching] = useState(true);

  const [isRevealingPhrase, setIsRevealingPhrase] = useState(false);
  // The recovery phrase and the private key live only while their one-time
  // dialogs are open.
  const phraseView = useRevealedSecret<string[]>();
  const keyView = useRevealedSecret<string>();
  const [isRevealingPrivateKey, setIsRevealingPrivateKey] = useState(false);
  const [isExportingFile, setIsExportingFile] = useState(false);
  const [addressCopied, setAddressCopied] = useState(false);
  const [forgettingPassword, setForgettingPassword] = useState(false);
  const locale = useBrowserLocale();
  const { hasSavedPassword, clearSavedPassword } = useSavedWalletPassword(
    isRevealingPhrase ||
      phraseView.secret !== null ||
      isRevealingPrivateKey ||
      keyView.secret !== null ||
      isExportingFile
      ? undefined
      : seedWallet?.address
  );

  const forgetSavedPassword = async (address: string) => {
    setForgettingPassword(true);
    try {
      const result = await window.walletPasswords?.forget(address);
      if (result?.ok) {
        clearSavedPassword();
        showToast(t(locale, "desktop.walletPasswords.forgotten"), "success", true);
        return;
      }
    } catch {
      // Report the failure without exposing Keychain details.
    } finally {
      setForgettingPassword(false);
    }
    showToast(t(locale, "desktop.walletPasswords.forgetFailed"), "error", true);
  };

  function setEncryptedPhrase() {
    setPhrase(Array(12).fill("x".repeat(8)));
  }

  const fetchWallet = () => {
    getSeedWallet(props.address)
      .then((data) => {
        setSeedWallet(data.data);
        setEncryptedPhrase();
        setMnemonicAvailable(data.data.mnemonic !== MNEMONIC_NA);
        setFetching(false);
      })
      .catch((e) => {
        console.error("Error fetching wallet", e);
        setFetching(false);
      });
  };

  useEffect(() => {
    fetchWallet();
  }, []);

  const doDelete = useCallback(
    async (name: string, address: string) => {
      if (areEqualAddresses(address, account.address)) {
        showToast(
          "You are currently connected with this wallet - Disconnect first!",
          "error"
        );
        return;
      }
      const data = await deleteSeedWallet(address);
      if (data.error) {
        showToast(
          t(
            locale,
            data.code === "busy"
              ? "desktop.walletPasswords.deleteBusy"
              : "desktop.walletPasswords.deleteFailed"
          ),
          "error"
        );
      } else {
        router.push("/core/core-wallets");
        showToast(`Wallet '${name}' deleted successfully`, "success");
      }
    },
    [account.address, locale, router, showToast]
  );

  const deleteWallet = (name: string, address: string) => {
    showConfirm(
      "Confirm Delete Wallet",
      `Are you sure you want to delete your wallet '${seedWallet?.name}'?`,
      () => doDelete(name, address)
    );
  };

  const printTooltip = (id: string, content: string) => {
    return (
      <Tooltip
        id={id}
        place="top"
        style={{
          backgroundColor: "#1F2937",
          color: "white",
          padding: "4px 8px",
        }}
        openEvents={{ mouseenter: true }}
        closeEvents={{ mouseleave: true, blur: true, click: true }}
      >
        {content}
      </Tooltip>
    );
  };

  if (fetching) {
    return (
      <div className="tw-py-5">
        <div className="tw-flex tw-gap-2">
          <span>Fetching wallet</span>
          <Spinner />
        </div>
      </div>
    );
  }

  if (!seedWallet) {
    return (
      <div className="tw-py-5">
        Wallet with address <b>{props.address}</b> not found.
      </div>
    );
  }

  return (
    <div className="tw-py-5">
      <div>
        <Link
          className="tw-flex tw-items-center tw-gap-2 tw-text-sm tw-text-inherit tw-no-underline hover:tw-underline"
          href="/core/core-wallets"
        >
          <FontAwesomeIcon icon={faCircleArrowLeft} height={16} />
          Back to 6529 Desktop Classic Wallets
        </Link>
      </div>
      <div className="tw-mt-6 tw-rounded-xl tw-bg-iron-950 tw-p-5 tw-ring-1 tw-ring-inset tw-ring-iron-800">
        <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-2">
          <h3 className="tw-m-0 tw-flex tw-items-center tw-gap-2">
            <Image
              className="tw-size-12 tw-rounded-full tw-p-0.5 tw-ring-1 tw-ring-inset tw-ring-iron-800"
              fetchPriority="high"
              loading="eager"
              height={50}
              width={50}
              src={`https://robohash.org/${props.address}.png`}
              alt={props.address}
            />
            {seedWallet.name}
            {seedWallet.imported ? (
              <span className="tw-text-iron-400"> (imported)</span>
            ) : null}
          </h3>
          <span>
            Balance:{" "}
            {balance.isFetching ? (
              <DotLoader />
            ) : balance.data ? (
              <>
                {fromGWEI(Number(balance.data.value))} {balance.data?.symbol}
                {chainId === sepolia.id && (
                  <span className="tw-text-iron-400"> (sepolia)</span>
                )}
              </>
            ) : (
              <>Error</>
            )}
          </span>
        </div>
        <div className="tw-mt-4 tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-2">
          <span>
            Wallet Address:{" "}
            <span className="tw-text-lg tw-font-bold">
              {seedWallet.address.toLowerCase()}
            </span>
          </span>
          <span className="tw-flex tw-items-center tw-gap-2">
            <FontAwesomeIcon
              className="tw-cursor-pointer tw-select-none"
              data-tooltip-id="view-on-etherscan-tooltip"
              icon={faExternalLink}
              height={22}
              onClick={() =>
                openInExternalBrowser(
                  getAddressEtherscanLink(chainId, seedWallet.address)
                )
              }
            />
            {printTooltip("view-on-etherscan-tooltip", "View on Etherscan")}

            <FontAwesomeIcon
              className="tw-cursor-pointer tw-select-none"
              data-tooltip-id="copy-address-tooltip"
              icon={faCopy}
              height={22}
              onClick={() => {
                navigator.clipboard.writeText(seedWallet.address);
                setAddressCopied(true);
                setTimeout(() => {
                  setAddressCopied(false);
                }, 1500);
              }}
            />
            {printTooltip(
              "copy-address-tooltip",
              addressCopied ? "Copied!" : "Copy address to clipboard"
            )}
          </span>
        </div>
        <SeedWalletExportPanel
          mnemonicAvailable={mnemonicAvailable}
          onSaveFile={() => setIsExportingFile(true)}
          onShowPhrase={() => setIsRevealingPhrase(true)}
        />
        <ExportKeystoreModal
          show={isExportingFile}
          address={seedWallet.address}
          name={seedWallet.name}
          onHide={() => setIsExportingFile(false)}
        />
        <RecoveryPhraseDialog
          words={phraseView.secret}
          name={seedWallet.name}
          onClose={phraseView.close}
        />
        <PrivateKeyDialog
          privateKey={keyView.secret}
          name={seedWallet.name}
          onClose={keyView.close}
        />
        <div className="tw-mt-5 tw-flex tw-items-center tw-justify-between">
          <span>{t(locale, "desktop.walletExport.phraseLabel")}</span>
          {mnemonicAvailable && (
            <span className="tw-flex tw-items-center tw-gap-3">
              <button
                type="button"
                className="tw-flex tw-cursor-pointer tw-items-center tw-rounded tw-border-0 tw-bg-transparent tw-p-0 tw-text-inherit focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400"
                data-tooltip-id="reveal-phrase-tooltip"
                aria-label={t(locale, "desktop.walletExport.phraseButton")}
                onClick={() => setIsRevealingPhrase(true)}
              >
                <FontAwesomeIcon
                  className="tw-select-none"
                  icon={faEyeSlash}
                  height={22}
                  aria-hidden="true"
                />
              </button>
              {printTooltip(
                "reveal-phrase-tooltip",
                t(locale, "desktop.walletExport.phraseButton")
              )}
              <UnlockSeedWalletModal
                address={seedWallet.address}
                field="mnemonic"
                show={isRevealingPhrase}
                onHide={() => setIsRevealingPhrase(false)}
                onUnlock={({ mnemonic }) =>
                  phraseView.open(mnemonic?.split(" "))
                }
              />
            </span>
          )}
        </div>
        <div className="tw-mt-2 tw-grid tw-grid-cols-2 tw-gap-2 sm:tw-grid-cols-4">
          {mnemonicAvailable ? (
            phrase.map((w, i) => (
              <SeedWalletPhraseWord
                index={i + 1}
                word={w}
                hidden={true}
                key={getRandomKey()}
              />
            ))
          ) : (
            <span className="tw-text-iron-400">
              {t(locale, "desktop.walletExport.noPhrase")}
            </span>
          )}
        </div>
        <div className="tw-mt-4 tw-flex tw-items-center tw-justify-between">
          <span>{t(locale, "desktop.walletExport.keyLabel")}</span>
          <span className="tw-flex tw-items-center tw-gap-3">
            <button
              type="button"
              className="tw-flex tw-cursor-pointer tw-items-center tw-rounded tw-border-0 tw-bg-transparent tw-p-0 tw-text-inherit focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400"
              data-tooltip-id="reveal-private-key-tooltip"
              aria-label={t(locale, "desktop.walletExport.keyButton")}
              onClick={() => setIsRevealingPrivateKey(true)}
            >
              <FontAwesomeIcon
                className="tw-select-none"
                icon={faEyeSlash}
                height={22}
                aria-hidden="true"
              />
            </button>
            {printTooltip(
              "reveal-private-key-tooltip",
              t(locale, "desktop.walletExport.keyButton")
            )}
            <UnlockSeedWalletModal
              address={seedWallet.address}
              field="privateKey"
              show={isRevealingPrivateKey}
              onHide={() => setIsRevealingPrivateKey(false)}
              onUnlock={({ privateKey }) => keyView.open(privateKey)}
            />
          </span>
        </div>
        <div className="tw-mt-2">
          <SeedWalletPhraseWord
            word={MASKED_PRIVATE_KEY}
            hidden={true}
            full_width={true}
          />
        </div>
        {hasSavedPassword && (
          <details className="tw-mt-5 tw-text-sm">
            <summary className="tw-w-fit tw-cursor-pointer tw-rounded focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400">
              {t(locale, "desktop.walletPasswords.settings")}
            </summary>
            <button
              type="button"
              className={`${confirmBtnSecondarySmall} tw-mt-2 disabled:tw-opacity-50`}
              disabled={forgettingPassword}
              onClick={() => void forgetSavedPassword(seedWallet.address)}
            >
              {t(locale, "desktop.walletPasswords.forget")}
            </button>
          </details>
        )}
        <div className="tw-mt-5 tw-flex tw-items-center tw-gap-2">
          <button
            type="button"
            onClick={() => deleteWallet(seedWallet.name, seedWallet.address)}
            className="tw-cursor-pointer tw-rounded-lg tw-border-0 tw-bg-[#dc2626] tw-px-4 tw-py-2 tw-text-sm tw-font-medium tw-text-white tw-transition-colors focus-visible:tw-outline-none focus-visible:tw-ring-2 focus-visible:tw-ring-red focus-visible:tw-ring-offset-2 focus-visible:tw-ring-offset-iron-950 desktop-hover:hover:tw-bg-[#ef4444]"
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  );
}

export function SeedWalletPhraseWord(
  props: Readonly<{
    index?: number;
    word: string;
    hidden: boolean;
    full_width?: boolean;
  }>
) {
  return (
    <div
      className={
        props.full_width ? "tw-w-full tw-py-2" : "tw-w-full tw-min-w-0 tw-py-2"
      }
    >
      <div className="tw-rounded-xl tw-p-4 tw-text-lg tw-ring-1 tw-ring-inset tw-ring-iron-800">
        <div className="tw-flex tw-select-none tw-gap-2">
          {props.index != null && (
            <span className="tw-shrink-0 tw-font-light tw-text-iron-400">
              {props.index}
            </span>
          )}
          <span
            className={`${props.hidden ? "tw-select-none tw-blur" : ""} ${props.full_width ? "tw-break-all" : "tw-overflow-hidden tw-text-ellipsis tw-whitespace-nowrap"}`}
          >
            {props.word}
          </span>
        </div>
      </div>
    </div>
  );
}
