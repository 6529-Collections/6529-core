"use client";

// The last 6529 Desktop Classic update points its users to 6529 Desktop
// (6529 decision D256). The card opens until "Remind me later", then again
// three days later; the title bar keeps a button that reopens it at any time.

import { useLayout } from "@/components/brain/my-stream/layout/LayoutContext";
import { getSeedWallets } from "@/electron";
import { openInExternalBrowser } from "@/helpers";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t, tRich } from "@/i18n/messages";
import {
  CLASSIC_RETIREMENT_DISMISSED_KEY,
  DESKTOP_DOWNLOAD_PAGE,
  shouldShowClassicRetirementNotice,
} from "@/shared/classic-retirement";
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
} from "./classicRetirementNoticeState";

const RECHECK_MS = 60 * 60 * 1000;
const DOWNLOAD_PAGE_LABEL = "6529.io/desktop";

const CARD_CLASS =
  "tw-mx-4 tw-my-4 tw-max-w-3xl tw-rounded-xl tw-border tw-border-solid tw-border-iron-600 tw-bg-iron-950 tw-p-4 tw-text-sm tw-text-iron-100 lg:tw-mx-auto";
const PRIMARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-white tw-px-4 tw-py-2 tw-font-semibold tw-text-black focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const SECONDARY_CLASS =
  "tw-min-h-11 tw-rounded-lg tw-border tw-border-solid tw-border-iron-600 tw-bg-transparent tw-px-4 tw-py-2 tw-font-semibold tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400";
const LINK_CLASS =
  "tw-cursor-pointer tw-border-0 tw-bg-transparent tw-p-0 tw-font-semibold tw-text-primary-300 tw-underline tw-underline-offset-2 focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-primary-400";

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
  const { open } = notice;
  const locallyDismissedAt = useRef<number | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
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
    if (notice.focusHeading) heading.current?.focus();
  }, [notice]);

  useEffect(() => {
    if (!open) return undefined;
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
  }, [open]);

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
    closeClassicRetirementNotice();
    document.getElementById(CLASSIC_RETIREMENT_BUTTON_ID)?.focus();
    void saveDismissal(now);
  };
  const getDesktop = () => openInExternalBrowser(DESKTOP_DOWNLOAD_PAGE);
  const exportWallets = () => {
    remindLater();
    router.push("/core/core-wallets");
  };

  const retryBanner = failedDismissal !== null && (
    <div className={CARD_CLASS}>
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

  const card = open && (
    <section
      aria-labelledby={headingId}
      className={CARD_CLASS}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          remindLater();
        }
      }}
    >
      <h2
        ref={heading}
        id={headingId}
        tabIndex={-1}
        className="tw-m-0 tw-text-base tw-font-semibold tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-primary-400"
      >
        {t(locale, "desktop.classicRetirement.title")}
      </h2>
      <p className="tw-mb-0 tw-mt-2">
        {t(locale, "desktop.classicRetirement.lastUpdate")}
      </p>
      <p className="tw-mb-0 tw-mt-2">
        {tRich(locale, "desktop.classicRetirement.download", {
          link: (
            <button
              key="download-link"
              type="button"
              className={LINK_CLASS}
              onClick={getDesktop}
            >
              {DOWNLOAD_PAGE_LABEL}
            </button>
          ),
        })}
      </p>
      <h3 className="tw-mb-0 tw-mt-3 tw-text-sm tw-font-semibold tw-text-white">
        {t(locale, "desktop.classicRetirement.carriesTitle")}
      </h3>
      <p className="tw-mb-0 tw-mt-1">
        {t(locale, "desktop.classicRetirement.carries")}
      </p>
      <h3 className="tw-mb-0 tw-mt-3 tw-text-sm tw-font-semibold tw-text-white">
        {t(locale, "desktop.classicRetirement.notCarriedTitle")}
      </h3>
      <ul className="tw-mb-0 tw-mt-1 tw-space-y-1 tw-pl-5">
        {hasSeedWallets && (
          <li>{t(locale, "desktop.classicRetirement.notCarriedWallets")}</li>
        )}
        <li>{t(locale, "desktop.classicRetirement.notCarriedIpfs")}</li>
      </ul>
      <div className="tw-mt-4 tw-flex tw-flex-wrap tw-gap-2">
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
        <button type="button" className={SECONDARY_CLASS} onClick={remindLater}>
          {t(locale, "desktop.classicRetirement.remindLater")}
        </button>
      </div>
    </section>
  );
  return (
    <div
      className="tw-flow-root tw-max-h-[40dvh] tw-overflow-y-auto"
      ref={registerNotice}
    >
      {card}
      {retryBanner}
    </div>
  );
}
