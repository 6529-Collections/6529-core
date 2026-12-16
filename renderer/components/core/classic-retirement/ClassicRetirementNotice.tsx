"use client";

import { useLayout } from "@/components/brain/my-stream/layout/LayoutContext";
import { NON_WALLET_MODAL_OVERLAY_CLASS } from "@/components/shared/modal-layers";
import { getSeedWallets } from "@/electron";
import { openInExternalBrowser } from "@/helpers";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import {
  CLASSIC_RETIREMENT_DISMISSED_KEY,
  DESKTOP_DOWNLOAD_PAGE,
  shouldShowClassicRetirementNotice,
} from "@/shared/classic-retirement";
import {
  Description,
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from "@headlessui/react";
import {
  ChevronRightIcon,
  ComputerDesktopIcon,
  XMarkIcon,
} from "@heroicons/react/24/outline";
import { useRouter } from "next/navigation";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  CLASSIC_RETIREMENT_BUTTON_ID,
  closeClassicRetirementDialog,
  closeClassicRetirementNotice,
  getClassicRetirementNotice,
  getServerClassicRetirementNotice,
  openClassicRetirementDialog,
  showClassicRetirementBanner,
  subscribeClassicRetirementNotice,
} from "./classicRetirementNoticeState";

const RECHECK_MS = 60 * 60 * 1000;
const BANNER_CLASS =
  "tailwind-scope tw-w-full tw-border-0 tw-border-b tw-border-solid tw-border-amber-400/25 tw-bg-[#231d13] tw-text-sm tw-text-amber-50";
const STICKY_CLASS =
  "tw-sticky tw-top-[var(--classic-titlebar-height)] tw-z-[90]";
const PRIMARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-white tw-px-4 tw-py-2 tw-font-semibold tw-text-black focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const SECONDARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border tw-border-solid tw-border-iron-600 tw-bg-transparent tw-px-4 tw-py-2 tw-font-semibold tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const REMIND_CLASS =
  "tw-ml-auto tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-transparent tw-px-2 tw-py-2 tw-text-iron-300 hover:tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";

async function readDismissedAt(): Promise<unknown> {
  try {
    return await window.store?.get(CLASSIC_RETIREMENT_DISMISSED_KEY);
  } catch {
    return undefined;
  }
}

export default function ClassicRetirementNotice() {
  const locale = useBrowserLocale();
  const router = useRouter();
  const headingId = useId();
  const { registerRef } = useLayout();
  const registerNotice = useCallback(
    (element: HTMLDivElement | null) => registerRef("classicNotice", element),
    [registerRef]
  );
  const notice = useSyncExternalStore(
    subscribeClassicRetirementNotice,
    getClassicRetirementNotice,
    getServerClassicRetirementNotice
  );
  const { open, dialogOpen, focusSummary } = notice;
  const locallyDismissedAt = useRef<number | null>(null);
  const summary = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const [hasSeedWallets, setHasSeedWallets] = useState(false);
  const [failedDismissal, setFailedDismissal] = useState<number | null>(null);
  const [retrying, setRetrying] = useState(false);
  const savingDismissal = useRef<number | null>(null);

  // Classic often runs for weeks in the tray: check at start, when the
  // window gains focus and every hour.
  useEffect(() => {
    let active = true;
    const check = async () => {
      const dismissedAt = await readDismissedAt();
      const now = Date.now();
      if (
        active &&
        shouldShowClassicRetirementNotice(locallyDismissedAt.current, now) &&
        shouldShowClassicRetirementNotice(dismissedAt, now)
      ) {
        showClassicRetirementBanner(
          document.activeElement?.id === CLASSIC_RETIREMENT_BUTTON_ID
        );
      }
    };
    const onFocus = () => void check();
    void check();
    const interval = setInterval(() => void check(), RECHECK_MS);
    window.addEventListener("focus", onFocus);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  useEffect(() => {
    if (dialogOpen || (!focusSummary && !restoreFocus.current)) return undefined;
    const frame = requestAnimationFrame(() => {
      restoreFocus.current = false;
      const target = open
        ? summary.current
        : document.getElementById(CLASSIC_RETIREMENT_BUTTON_ID);
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [dialogOpen, focusSummary, open]);

  useEffect(() => {
    if (!dialogOpen) return undefined;
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const result = await getSeedWallets().catch(() => null);
      if (request === revision) {
        setHasSeedWallets(!!result && !result.error && result.data.length > 0);
      }
    };
    const onWalletsChanged = () => void refresh();
    window.api?.onSeedWalletsChange?.(onWalletsChanged);
    void refresh();
    return () => {
      revision += 1;
      window.api?.offSeedWalletsChange?.(onWalletsChanged);
    };
  }, [dialogOpen]);

  const saveDismissal = async (dismissedAt: number) => {
    if (savingDismissal.current === dismissedAt) return;
    savingDismissal.current = dismissedAt;
    try {
      const store = window.store;
      if (!store) throw new Error("Desktop store unavailable");
      await store.set(CLASSIC_RETIREMENT_DISMISSED_KEY, dismissedAt);
      if (locallyDismissedAt.current === dismissedAt) setFailedDismissal(null);
    } catch {
      if (locallyDismissedAt.current === dismissedAt) setFailedDismissal(dismissedAt);
    } finally {
      if (savingDismissal.current === dismissedAt) savingDismissal.current = null;
    }
  };

  const remindLater = () => {
    const now = Date.now();
    locallyDismissedAt.current = now;
    setFailedDismissal(null);
    setHasSeedWallets(false);
    restoreFocus.current = true;
    closeClassicRetirementNotice();
    void saveDismissal(now);
  };
  const closeDialog = () => {
    setHasSeedWallets(false);
    restoreFocus.current = true;
    closeClassicRetirementDialog();
  };
  const getDesktop = () => openInExternalBrowser(DESKTOP_DOWNLOAD_PAGE);
  const exportWallets = () => {
    remindLater();
    router.push("/core/core-wallets");
  };

  const retryBanner = failedDismissal !== null && (
    <div className={`${BANNER_CLASS} tw-px-4 tw-py-3 sm:tw-px-6`}>
      <p className="tw-mb-2" role="alert">
        {t(locale, "desktop.classicRetirement.reminderSaveFailed")}
      </p>
      <button
        type="button"
        className={SECONDARY_CLASS}
        disabled={retrying}
        onClick={() => {
          setRetrying(true);
          void saveDismissal(failedDismissal).finally(() => setRetrying(false));
        }}
      >
        {t(locale, "desktop.classicRetirement.retryReminderSave")}
      </button>
    </div>
  );
  if (!open && failedDismissal === null) return null;

  const banner = open && (
    <section
      aria-labelledby={headingId}
      className={BANNER_CLASS}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          remindLater();
        }
      }}
    >
      <h2 className="tw-m-0 tw-text-sm">
        <button
          ref={summary}
          type="button"
          aria-haspopup="dialog"
          onClick={openClassicRetirementDialog}
          className="tw-flex tw-min-h-11 tw-w-full tw-items-center tw-justify-between tw-gap-3 tw-border-0 tw-bg-transparent tw-px-4 tw-py-2 tw-text-left tw-font-semibold tw-text-amber-50 hover:tw-bg-amber-400/10 focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-[-2px] focus-visible:tw-outline-primary-400 sm:tw-px-6"
        >
          <span className="tw-flex tw-items-center tw-gap-2" id={headingId}>
            <ComputerDesktopIcon
              aria-hidden
              className="tw-hidden tw-size-4 tw-shrink-0 tw-text-amber-300 sm:tw-block"
            />
            {t(locale, "desktop.classicRetirement.title")}
          </span>
          <span className="tw-flex tw-shrink-0 tw-items-center tw-gap-2 tw-text-xs tw-text-amber-200">
            {t(locale, "desktop.classicRetirement.viewDetails")}
            <ChevronRightIcon aria-hidden className="tw-size-4" />
          </span>
        </button>
      </h2>
    </section>
  );
  return (
    <>
      <div className={STICKY_CLASS} ref={registerNotice}>
        {banner}
        {retryBanner}
      </div>
      <Dialog
        open={dialogOpen}
        onClose={closeDialog}
        initialFocus={closeButton}
        className={`tailwind-scope tw-relative ${NON_WALLET_MODAL_OVERLAY_CLASS}`}
      >
        <DialogBackdrop className="tw-fixed tw-inset-0 tw-bg-black/70" />
        <div className="tw-fixed tw-inset-0 tw-flex tw-items-center tw-justify-center tw-p-4">
          <DialogPanel className="tw-flex tw-max-h-full tw-w-full tw-max-w-xl tw-flex-col tw-overflow-y-auto tw-rounded-xl tw-border tw-border-solid tw-border-iron-700 tw-bg-iron-950 tw-text-white tw-shadow-xl">
            <header className="tw-flex tw-shrink-0 tw-items-start tw-justify-between tw-gap-3 tw-px-5 tw-pb-2 tw-pt-4">
              <DialogTitle className="tw-m-0 tw-pt-1 tw-text-lg tw-font-semibold">
                {t(locale, "desktop.classicRetirement.title")}
              </DialogTitle>
              <button
                ref={closeButton}
                type="button"
                aria-label={t(locale, "desktop.classicRetirement.close")}
                onClick={closeDialog}
                className="tw-flex tw-size-9 tw-shrink-0 tw-items-center tw-justify-center tw-rounded-lg tw-border-0 tw-bg-transparent tw-text-iron-300 hover:tw-bg-iron-800 hover:tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-primary-400"
              >
                <XMarkIcon aria-hidden className="tw-size-5" />
              </button>
            </header>
            <div className="tw-min-h-0 tw-space-y-4 tw-overflow-y-auto tw-px-5 tw-pb-5 tw-text-sm tw-leading-6 tw-text-iron-200">
              <Description className="tw-m-0">
                {t(locale, "desktop.classicRetirement.lastUpdate")}
              </Description>
              <section>
                <h3 className="tw-m-0 tw-text-sm tw-font-semibold tw-text-white">
                  {t(locale, "desktop.classicRetirement.carriesTitle")}
                </h3>
                <p className="tw-m-0 tw-mt-1">
                  {t(locale, "desktop.classicRetirement.carries")}
                </p>
              </section>
              <section>
                <h3 className="tw-m-0 tw-text-sm tw-font-semibold tw-text-white">
                  {t(locale, "desktop.classicRetirement.staysLocalTitle")}
                </h3>
                <ul className="tw-m-0 tw-mt-1 tw-list-disc tw-space-y-1 tw-pl-5">
                  {hasSeedWallets && (
                    <li>{t(locale, "desktop.classicRetirement.notCarriedWallets")}</li>
                  )}
                  <li>{t(locale, "desktop.classicRetirement.localIpfsStaysLocal")}</li>
                  <li>
                    {t(locale, "desktop.classicRetirement.legacyDataLocation", {
                      about: t(locale, "navigation.primary.about"),
                      legacyData: t(locale, "desktop.localStorage.title"),
                    })}
                  </li>
                </ul>
              </section>
            </div>
            <footer className="tw-flex tw-shrink-0 tw-flex-wrap tw-items-center tw-gap-x-4 tw-gap-y-2 tw-border-0 tw-border-t tw-border-solid tw-border-iron-800 tw-px-5 tw-py-3 tw-text-sm">
              <div className="tw-flex tw-flex-wrap tw-gap-2">
                <button type="button" className={PRIMARY_CLASS} onClick={getDesktop}>
                  {t(locale, "desktop.classicRetirement.getDesktop")}
                </button>
                {hasSeedWallets && (
                  <button
                    type="button"
                    className={SECONDARY_CLASS}
                    onClick={exportWallets}
                  >
                    {t(locale, "desktop.classicRetirement.exportWallets")}
                  </button>
                )}
              </div>
              <button type="button" className={REMIND_CLASS} onClick={remindLater}>
                {t(locale, "desktop.classicRetirement.remindLater")}
              </button>
            </footer>
          </DialogPanel>
        </div>
      </Dialog>
    </>
  );
}
