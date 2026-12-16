"use client";

import { getSeedWallets } from "@/electron";
import { openInExternalBrowser } from "@/helpers";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import { DESKTOP_DOWNLOAD_PAGE } from "@/shared/classic-retirement";
import type { ISeedWallet } from "@/shared/types";
import { useEffect, useState } from "react";
import { DesktopPageHeading } from "../DesktopHeadings";
import SeedWalletCard from "./SeedWalletCard";

export default function SeedWallets() {
  const locale = useBrowserLocale();
  const [wallets, setWallets] = useState<ISeedWallet[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    let active = true;
    void getSeedWallets()
      .then(({ error, data }) => {
        if (!active) return;
        if (error) setLoadFailed(true);
        else setWallets(data);
      })
      .catch(() => {
        if (active) setLoadFailed(true);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="tw-py-8">
      <DesktopPageHeading>6529 Desktop Classic Wallets</DesktopPageHeading>
      <div className="tw-pt-6">
        {loadFailed && (
          <p role="alert" className="tw-m-0 tw-text-sm tw-text-iron-200">
            {t(locale, "desktop.classicWallets.loadFailed")}
          </p>
        )}
        {!loadFailed && wallets === null && (
          <p role="status" className="tw-m-0 tw-text-sm tw-text-iron-200">
            {t(locale, "desktop.classicWallets.loading")}
          </p>
        )}
        {wallets?.length === 0 && (
          <section className="tailwind-scope tw-rounded-xl tw-bg-iron-950 tw-p-5 tw-ring-1 tw-ring-inset tw-ring-iron-800">
            <h2 className="tw-m-0 tw-text-lg tw-font-semibold tw-text-white">
              {t(locale, "desktop.classicWallets.emptyTitle")}
            </h2>
            <p className="tw-mb-4 tw-mt-2 tw-max-w-prose tw-text-sm tw-leading-6 tw-text-iron-200">
              {t(locale, "desktop.classicWallets.emptyDescription")}
            </p>
            <button
              type="button"
              onClick={() => openInExternalBrowser(DESKTOP_DOWNLOAD_PAGE)}
              className="tw-min-h-11 tw-rounded-lg tw-border-0 tw-bg-white tw-px-4 tw-py-2 tw-text-sm tw-font-semibold tw-text-black focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400"
            >
              {t(locale, "desktop.classicRetirement.getDesktop")}
            </button>
          </section>
        )}
        {wallets && wallets.length > 0 && (
          <div className="tw-grid tw-grid-cols-1 tw-gap-4 sm:tw-grid-cols-2 md:tw-grid-cols-3">
            {wallets.map((wallet) => (
              <SeedWalletCard key={wallet.address} wallet={wallet} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
