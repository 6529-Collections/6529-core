"use client";

// The last 6529 Desktop Classic update points its users to 6529 Desktop
// (6529 decision D256). The banner starts collapsed and can be snoozed
// for three days or reopened from the desktop toolbar.

import { useLayout } from "@/components/brain/my-stream/layout/LayoutContext";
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
  ChevronDownIcon,
  ComputerDesktopIcon,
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
  closeClassicRetirementNotice,
  getClassicRetirementNotice,
  getServerClassicRetirementNotice,
  openClassicRetirementNotice,
  subscribeClassicRetirementNotice,
  toggleClassicRetirementNoticeDetails,
} from "./classicRetirementNoticeState";

const RECHECK_MS = 60 * 60 * 1000;
const BANNER_CLASS =
  "tailwind-scope tw-w-full tw-border-0 tw-border-b tw-border-solid tw-border-amber-400/25 tw-bg-[#231d13] tw-text-sm tw-text-amber-50";
// Let the top of a tall notice scroll under the title bar on a short window.
const STICKY_CLASS =
  "tw-sticky tw-top-[min(var(--classic-titlebar-height),calc(100dvh-var(--classic-notice-height)))] tw-z-[90]";
const PRIMARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-white tw-px-4 tw-py-2 tw-font-semibold tw-text-black focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const SECONDARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border tw-border-solid tw-border-iron-600 tw-bg-transparent tw-px-4 tw-py-2 tw-font-semibold tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const REMIND_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-transparent tw-py-2 tw-text-amber-100/80 hover:tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";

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
  const detailsId = useId();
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
  const { open, expanded } = notice;
  const locallyDismissedAt = useRef<number | null>(null);
  const summary = useRef<HTMLButtonElement>(null);
  const restoreShortcutFocus = useRef(false);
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
        openClassicRetirementNotice();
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
    if (notice.focusSummary) summary.current?.focus();
    if (notice.expanded) summary.current?.scrollIntoView?.({ block: "nearest" });
    if (!notice.open && restoreShortcutFocus.current) {
      restoreShortcutFocus.current = false;
      document.getElementById(CLASSIC_RETIREMENT_BUTTON_ID)?.focus();
    }
  }, [notice]);

  useEffect(() => {
    if (!expanded) return undefined;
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
  }, [expanded]);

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
    restoreShortcutFocus.current = true;
    closeClassicRetirementNotice();
    void saveDismissal(now);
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
          aria-expanded={expanded}
          aria-controls={detailsId}
          onClick={toggleClassicRetirementNoticeDetails}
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
            {t(
              locale,
              expanded
                ? "desktop.classicRetirement.hideDetails"
                : "desktop.classicRetirement.viewDetails"
            )}
            <ChevronDownIcon
              aria-hidden
              className={expanded ? "tw-size-4 tw-rotate-180" : "tw-size-4"}
            />
          </span>
        </button>
      </h2>
      <div
        id={detailsId}
        hidden={!expanded}
        className="tw-border-0 tw-border-t tw-border-solid tw-border-amber-400/20 tw-px-4 tw-py-4 sm:tw-px-6"
      >
        <p className="tw-m-0">
          {t(locale, "desktop.classicRetirement.lastUpdate")}
        </p>
        <div className="tw-my-4 tw-grid tw-gap-4 sm:tw-grid-cols-2 sm:tw-gap-8">
          <div className="tw-min-w-0">
            <h3 className="tw-m-0 tw-text-sm tw-font-semibold">
              {t(locale, "desktop.classicRetirement.carriesTitle")}
            </h3>
            <p className="tw-m-0 tw-mt-1 tw-max-w-prose tw-text-amber-100/85">
              {t(locale, "desktop.classicRetirement.carries")}
            </p>
          </div>
          <div className="tw-min-w-0">
            <h3 className="tw-m-0 tw-text-sm tw-font-semibold">
              {t(locale, "desktop.classicRetirement.notCarriedTitle")}
            </h3>
            <ul className="tw-m-0 tw-mt-1 tw-max-w-prose tw-space-y-1 tw-pl-5 tw-text-amber-100/85">
              {hasSeedWallets && (
                <li>{t(locale, "desktop.classicRetirement.notCarriedWallets")}</li>
              )}
              <li>{t(locale, "desktop.classicRetirement.notCarriedIpfs")}</li>
              <li>{t(locale, "desktop.classicRetirement.notCarriedLegacyData")}</li>
            </ul>
          </div>
        </div>
        <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-x-4 tw-gap-y-2">
          <button type="button" className={REMIND_CLASS} onClick={remindLater}>
            {t(locale, "desktop.classicRetirement.remindLater")}
          </button>
          <div className="tw-ml-auto tw-flex tw-flex-wrap tw-justify-end tw-gap-2">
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
        </div>
      </div>
    </section>
  );
  return (
    <div
      className={open ? STICKY_CLASS : undefined}
      ref={registerNotice}
    >
      {banner}
      {retryBanner}
    </div>
  );
}
