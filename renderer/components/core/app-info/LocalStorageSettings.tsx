"use client";

import { useEffect, useState } from "react";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import { formatNumber } from "@/i18n/format";
import type { SupportedLocale } from "@/i18n/locales";
import type { LegacyStorageResult } from "@/shared/legacy-storage";

function formatBytes(bytes: number, locale: SupportedLocale): string {
  const unit = bytes >= 1024 ** 3 ? "GiB" : bytes >= 1024 ** 2 ? "MiB" : "KiB";
  const divisor =
    unit === "GiB" ? 1024 ** 3 : unit === "MiB" ? 1024 ** 2 : 1024;
  return `${formatNumber(locale, bytes / divisor, { maximumFractionDigits: 1 })} ${unit}`;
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
      <h2
        id="local-storage-heading"
        className="tw-m-0 tw-text-xl tw-font-semibold"
      >
        {t(locale, "desktop.localStorage.title")}
      </h2>
      {showActions && status && (
        <>
          <p className="tw-mb-3 tw-mt-1 tw-text-sm tw-text-iron-300">
            {status.hasLegacyData
              ? t(locale, "desktop.localStorage.estimate", {
                  size: formatBytes(status.estimatedBytes, locale),
                })
              : t(locale, "desktop.localStorage.pending")}
          </p>
          <div className="tw-flex tw-flex-wrap tw-gap-2">
            {status.canExport && (
              <button
                type="button"
                disabled={Boolean(busy)}
                onClick={() => void exportData()}
                className="tw-rounded-lg tw-border tw-border-solid tw-border-iron-700 tw-bg-iron-900 tw-px-3 tw-py-1.5 tw-text-white hover:tw-bg-iron-800 disabled:tw-opacity-50"
              >
                {t(
                  locale,
                  busy === "export"
                    ? "desktop.localStorage.exporting"
                    : "desktop.localStorage.export"
                )}
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(busy)}
              onClick={() => void clearData()}
              className="tw-border-red-700 tw-text-red-300 hover:tw-bg-red-950 tw-rounded-lg tw-border tw-border-solid tw-bg-transparent tw-px-3 tw-py-1.5 disabled:tw-opacity-50"
            >
              {t(
                locale,
                busy === "clear"
                  ? "desktop.localStorage.clearing"
                  : status.hasLegacyData
                    ? "desktop.localStorage.clear"
                    : "desktop.localStorage.compact"
              )}
            </button>
          </div>
        </>
      )}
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
        <p role="alert" className="tw-text-red-300 tw-mb-0 tw-mt-3 tw-text-sm">
          {t(locale, `desktop.localStorage.${error}`)}
        </p>
      )}
    </section>
  );
}
