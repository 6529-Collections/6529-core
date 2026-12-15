"use client";

import { useEffect, useState } from "react";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import { formatNumber } from "@/i18n/format";
import type { SupportedLocale } from "@/i18n/locales";
import type { LegacyStorageResult } from "@/shared/legacy-storage";

function formatBytes(
  bytes: number,
  locale: SupportedLocale,
  maximumFractionDigits = 1
): string {
  const unit = bytes >= 1024 ** 3 ? "GiB" : bytes >= 1024 ** 2 ? "MiB" : "KiB";
  const divisor =
    unit === "GiB" ? 1024 ** 3 : unit === "MiB" ? 1024 ** 2 : 1024;
  return `${formatNumber(locale, bytes / divisor, { maximumFractionDigits })} ${unit}`;
}

const actionClassName =
  "tw-relative tw-min-h-9 tw-rounded-lg tw-border tw-border-solid tw-px-3 tw-py-1.5 tw-text-sm tw-font-medium tw-text-white focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-offset-2 focus-visible:tw-outline-primary-400 disabled:tw-opacity-60";

function StorageActionSpinner() {
  return (
    <span
      aria-hidden="true"
      className="tw-pointer-events-none tw-absolute tw-inset-0 tw-flex tw-items-center tw-justify-center"
    >
      <span className="tw-size-3.5 tw-animate-spin tw-rounded-full tw-border-2 tw-border-solid tw-border-current tw-border-r-transparent motion-reduce:tw-animate-none" />
    </span>
  );
}

export default function LocalStorageSettings() {
  const locale = useBrowserLocale();
  const [status, setStatus] = useState<LegacyStorageResult["status"]>();
  const [busy, setBusy] = useState<"export" | "clear">();
  const [notice, setNotice] = useState<
    | Extract<LegacyStorageResult["export"], { fileName: string }>
    | LegacyStorageResult["clear"]
  >();
  const [error, setError] = useState<
    "loadError" | "exportError" | "clearError" | "unsupportedDestination"
  >();

  useEffect(() => {
    let disposed = false;
    void window.api.getLegacyStorage().then(
      (value) => {
        if (!disposed) setStatus(value);
      },
      () => {
        if (!disposed) setError("loadError");
      }
    );
    return () => {
      disposed = true;
    };
  }, []);

  async function exportData() {
    setBusy("export");
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.api.exportLegacyStorage();
      if (result && "error" in result) setError(result.error);
      if (result && "fileName" in result) setNotice(result);
    } catch {
      setError("exportError");
    } finally {
      setBusy(undefined);
    }
  }

  async function clearData() {
    setBusy("clear");
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await window.api.clearLegacyStorage();
      if (result) {
        setStatus(undefined);
        setNotice(result);
      }
    } catch {
      setError("clearError");
      try {
        setStatus(await window.api.getLegacyStorage());
      } catch {
        // Keep the existing controls available if refreshing the status also fails.
      }
    } finally {
      setBusy(undefined);
    }
  }

  const showActions = status?.hasLegacyData || status?.compactionPending;
  if (!showActions && !notice && !error) return null;

  return (
    <section
      id="local-storage"
      aria-labelledby="local-storage-heading"
      className="tw-mt-6 tw-rounded-xl tw-bg-iron-950 tw-p-4 tw-text-white tw-ring-1 tw-ring-inset tw-ring-iron-800"
    >
      <div className="tw-flex tw-flex-wrap tw-items-center tw-justify-between tw-gap-x-6 tw-gap-y-3">
        <div className="tw-min-w-0">
          <h2
            id="local-storage-heading"
            className="tw-m-0 tw-text-xl tw-font-semibold"
          >
            {t(locale, "desktop.localStorage.title")}
          </h2>
          {showActions && status && (
            <p className="tw-mb-0 tw-mt-1 tw-text-sm tw-text-iron-300">
              {status.hasLegacyData
                ? t(locale, "desktop.localStorage.estimate", {
                    size: formatBytes(status.estimatedBytes, locale, 0),
                  })
                : t(locale, "desktop.localStorage.pending")}
            </p>
          )}
        </div>
        {showActions && status && (
          <div className="tw-grid tw-max-w-full tw-auto-cols-fr tw-grid-flow-col tw-gap-2">
            {status.canExport && (
              <button
                type="button"
                disabled={Boolean(busy)}
                aria-busy={busy === "export"}
                onClick={() => void exportData()}
                className={`${actionClassName} tw-border-iron-700 tw-bg-iron-900 hover:tw-bg-iron-800`}
              >
                <span
                  className={busy === "export" ? "tw-opacity-0" : undefined}
                >
                  {t(locale, "desktop.localStorage.export")}
                </span>
                {busy === "export" && <StorageActionSpinner />}
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(busy)}
              aria-busy={busy === "clear"}
              onClick={() => void clearData()}
              className={`${actionClassName} tw-border-transparent tw-bg-[#b93446] hover:tw-bg-[#a82d3e]`}
            >
              <span className={busy === "clear" ? "tw-opacity-0" : undefined}>
                {t(
                  locale,
                  status.hasLegacyData
                    ? "desktop.localStorage.clear"
                    : "desktop.localStorage.compact"
                )}
              </span>
              {busy === "clear" && <StorageActionSpinner />}
            </button>
          </div>
        )}
      </div>
      <span role="status" className="tw-sr-only">
        {busy &&
          t(
            locale,
            busy === "export"
              ? "desktop.localStorage.exporting"
              : "desktop.localStorage.clearing"
          )}
      </span>
      {notice && (
        <p role="status" className="tw-mb-0 tw-mt-3 tw-text-sm">
          {"fileName" in notice
            ? t(locale, "desktop.localStorage.exported", {
                fileName: notice.fileName,
              })
            : t(locale, "desktop.localStorage.cleared", {
                size: formatBytes(notice.reclaimedBytes, locale),
              })}
        </p>
      )}
      {error && (
        <p role="alert" className="tw-mb-0 tw-mt-3 tw-text-sm tw-text-red">
          {t(locale, `desktop.localStorage.${error}`)}
        </p>
      )}
    </section>
  );
}
