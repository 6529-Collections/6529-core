"use client";

import Image from "next/image";
import { useEffect, useState } from "react";
import DotLoader from "../../dotLoader/DotLoader";
import LocalStorageSettings from "./LocalStorageSettings";
import LogsViewer from "../logs-viewer/LogsViewer";
import LocalIpfsSettings from "./LocalIpfsSettings";
import DesktopValidatorSettings from "./DesktopValidatorSettings";
import { DesktopPageHeading } from "../DesktopHeadings";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import type { IpfsStatus } from "@/shared/ipfs-status";

interface DesktopAppInfo {
  app_version?: string;
  supportsInAppUpdates: boolean;
  os?: string;
  arch?: string;
  scheme?: string;
  port?: number;
  ipfsStatus?: IpfsStatus;
  ipfsPort?: number | null;
  ipfsRpcPort?: number | null;
  ipfsSwarmPort?: number | null;
}

interface ProgressInfo {
  total: number;
  delta: number;
  transferred: number;
  percent: number;
  bytesPerSecond: number;
}

interface UpdateInfo {
  version: string;
}

const UPDATE_UNAVAILABLE_IMAGE =
  "https://d3lqz0a4bldqgf.cloudfront.net/images/scaled_x450/0x33FD426905F149f8376e227d0C9D3340AaD17aF1/28.GIF";

function bytesToKB(bytes: number): string {
  return parseInt((bytes / 1024).toFixed(0)).toLocaleString();
}

function bytesToMB(bytes: number): string {
  return parseInt((bytes / (1024 * 1024)).toFixed(0)).toLocaleString();
}

export default function AppInfo() {
  const locale = useBrowserLocale();
  const [info, setInfo] = useState<DesktopAppInfo | null>();
  const [infoRetry, setInfoRetry] = useState(0);
  const canCheckUpdates = info?.supportsInAppUpdates === true;

  const [checkingForUpdates, setCheckingForUpdates] = useState(true);
  const [updateAvailable, setUpdateAvailable] = useState<UpdateInfo>();
  const [updateDownloaded, setUpdateDownloaded] = useState<UpdateInfo>();
  const [updateNotAvailable, setUpdateNotAvailable] = useState<UpdateInfo>();
  const [updateProgress, setUpdateProgress] = useState<ProgressInfo>();
  const [updateError, setUpdateError] = useState<any>();

  const [mainLogFile, setMainLogFile] = useState<string>();

  useEffect(() => {
    let disposed = false;
    let revision = 0;
    const refreshInfo = () => {
      const currentRevision = ++revision;
      void window.api
        .getInfo()
        .then((newInfo) => {
          if (!disposed && currentRevision === revision) setInfo(newInfo);
        })
        .catch(() => {
          if (!disposed && currentRevision === revision) {
            setInfo((current) => current ?? null);
          }
          console.error("Could not refresh Desktop app information");
        });
    };
    const unsubscribe = window.api.onIpfsStatusChange(refreshInfo);
    refreshInfo();
    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [infoRetry]);

  const fetchMainWorker = () => {
    window.api.getMainWorker().then(({ mainTask }) => {
      setMainLogFile(mainTask.logFile);
    });
  };

  useEffect(() => {
    fetchMainWorker();
  }, []);

  useEffect(() => {
    if (!canCheckUpdates) return;

    const handleUpdateAvailable = (_event: any, info: any) => {
      setUpdateError(false);
      setCheckingForUpdates(false);
      setUpdateNotAvailable(undefined);
      setUpdateProgress(undefined);
      setUpdateDownloaded(undefined);
      setUpdateAvailable(info);
    };

    const handleUpdateNotAvailable = (_event: any, info: any) => {
      setCheckingForUpdates(false);
      setUpdateError(false);
      setUpdateAvailable(undefined);
      setUpdateProgress(undefined);
      setUpdateDownloaded(undefined);
      setUpdateNotAvailable(info);
    };

    const handleUpdateError = (_event: any, error: any) => {
      setCheckingForUpdates(false);
      setUpdateAvailable(undefined);
      setUpdateProgress(undefined);
      setUpdateNotAvailable(undefined);
      setUpdateDownloaded(undefined);
      setUpdateError(error);
    };

    const handleUpdateProgress = (_event: any, progress: ProgressInfo) => {
      setCheckingForUpdates(false);
      setUpdateAvailable(undefined);
      setUpdateNotAvailable(undefined);
      setUpdateError(undefined);
      setUpdateDownloaded(undefined);
      setUpdateProgress(progress);
    };

    const handleUpdateDownloaded = (_event: any, info: UpdateInfo) => {
      setCheckingForUpdates(false);
      setUpdateAvailable(undefined);
      setUpdateProgress(undefined);
      setUpdateNotAvailable(undefined);
      setUpdateError(undefined);
      setUpdateDownloaded(info);
    };

    window.updater.onUpdateAvailable(handleUpdateAvailable);
    window.updater.onUpdateNotAvailable(handleUpdateNotAvailable);
    window.updater.onUpdateError(handleUpdateError);
    window.updater.onUpdateProgress(handleUpdateProgress);
    window.updater.onUpdateDownloaded(handleUpdateDownloaded);
    window.updater.checkUpdates();

    return () => {
      window.updater.offUpdateAvailable(handleUpdateAvailable);
      window.updater.offUpdateNotAvailable(handleUpdateNotAvailable);
      window.updater.offUpdateError(handleUpdateError);
      window.updater.offUpdateProgress(handleUpdateProgress);
      window.updater.offUpdateDownloaded(handleUpdateDownloaded);
    };
  }, [canCheckUpdates]);

  function formatIpfsPort(port: number | null | undefined): string | number {
    const status = info?.ipfsStatus;
    if (status === "disabled")
      return t(locale, "desktop.about.portNotApplicable");
    if (!status || status === "starting")
      return t(locale, "desktop.about.portPending");
    if (status === "ready" && typeof port === "number" && port > 0)
      return port;
    return t(locale, "desktop.about.portUnavailable");
  }

  function printAppVersion() {
    const cardClassName =
      "tw-rounded-xl tw-bg-iron-950 tw-px-5 tw-py-8 tw-ring-1 tw-ring-inset tw-ring-iron-800";
    if (!info) {
      return (
        <div className={cardClassName}>
          {info === null ? (
            <div className="tw-flex tw-flex-wrap tw-items-center tw-gap-3">
              <p role="alert" className="tw-m-0 tw-text-sm">
                {t(locale, "desktop.about.infoLoadError")}
              </p>
              <button
                type="button"
                onClick={() => {
                  setInfo(undefined);
                  setInfoRetry((count) => count + 1);
                }}
                className="tw-min-h-11 tw-rounded-lg tw-border tw-border-solid tw-border-iron-700 tw-bg-iron-800 tw-px-3 tw-text-sm tw-font-medium hover:tw-bg-iron-700 focus-visible:tw-outline focus-visible:tw-outline-2 focus-visible:tw-outline-primary-400"
              >
                {t(locale, "desktop.about.retry")}
              </button>
            </div>
          ) : (
            <p role="status" className="tw-m-0 tw-text-sm tw-text-iron-400">
              {t(locale, "desktop.about.infoLoading")}
            </p>
          )}
        </div>
      );
    }

    return (
      <div className={cardClassName}>
        <div className="tw-flex tw-flex-wrap tw-justify-between tw-gap-4">
          <div>
            <div className="tw-flex tw-flex-col tw-gap-0.5">
              <h4 className="tw-m-0 tw-text-xl tw-font-semibold">
                v{info.app_version}
              </h4>
              <span className="tw-text-sm tw-text-iron-400">
                {info.os}:{info.arch} / {info.scheme}
              </span>
              <span className="tw-mt-3 tw-block tw-text-sm">
                App Port: <b>{info.port}</b>
              </span>
              <span className="tw-block tw-text-sm">
                IPFS Port: <b>{formatIpfsPort(info.ipfsPort)}</b>
              </span>
              <span className="tw-block tw-text-sm">
                IPFS RPC Port: <b>{formatIpfsPort(info.ipfsRpcPort)}</b>
              </span>
              <span className="tw-block tw-text-sm">
                IPFS Swarm Port: <b>{formatIpfsPort(info.ipfsSwarmPort)}</b>
              </span>
            </div>
          </div>
          <div className="tw-flex tw-items-center tw-gap-2">
            {info.supportsInAppUpdates === false && (
              <div className="tw-text-center">
                <div className="tw-pb-3">
                  <UpdateImage src={UPDATE_UNAVAILABLE_IMAGE} alt="" />
                </div>
                {t(locale, "desktop.about.localUpdatesUnavailable")}
              </div>
            )}
            {canCheckUpdates && (
              <>
                {checkingForUpdates && (
                  <>
                    Checking For Updates <DotLoader />
                  </>
                )}
                {updateProgress && <UpdateProgress progress={updateProgress} />}
                {updateAvailable && <UpdateAvailable info={updateAvailable} />}
                {updateNotAvailable && (
                  <UpdateNotAvailable info={updateNotAvailable} />
                )}
                {updateError && <UpdateError error={updateError} />}
                {updateDownloaded && <UpdateDownloaded info={updateDownloaded} />}
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  function printMainWorkerLogs(filePath: string) {
    return <LogsViewer name="App Logs" filePath={filePath} width="100%" />;
  }

  return (
    <div className="tw-py-8">
      <DesktopPageHeading>
        {t(locale, "desktop.appInfo.title")}
      </DesktopPageHeading>
      <div className="tw-mt-6">{printAppVersion()}</div>
      <div className="tw-mt-6">
        <LocalIpfsSettings />
      </div>
      <DesktopValidatorSettings />
      <LocalStorageSettings />
      {mainLogFile && (
        <div className="tw-mt-6">{printMainWorkerLogs(mainLogFile)}</div>
      )}
    </div>
  );
}

function UpdateAvailable(props: Readonly<{ info: UpdateInfo }>) {
  const [downloading, setDownloading] = useState(false);

  function handleUpdate() {
    setDownloading(true);
    window.updater.downloadUpdate();
  }

  return (
    <div className="tw-text-center">
      <div className="tw-pb-3">
        <UpdateImage
          src="https://d3lqz0a4bldqgf.cloudfront.net/images/scaled_x450/0x33FD426905F149f8376e227d0C9D3340AaD17aF1/120.WEBP"
          alt="update"
        />
      </div>
      <div className="tw-text-center">New Version Available!</div>
      <div className="tw-mx-auto tw-mt-3 tw-max-w-xs">
        <button
          type="button"
          disabled={downloading}
          onClick={handleUpdate}
          className="tw-w-full tw-cursor-pointer tw-rounded-lg tw-border-0 tw-bg-primary-500 tw-py-2 tw-text-base tw-font-bold tw-text-white tw-transition-colors focus-visible:tw-outline-none focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400 disabled:tw-cursor-not-allowed disabled:tw-opacity-50 desktop-hover:hover:tw-bg-primary-600 disabled:desktop-hover:hover:tw-bg-primary-500"
        >
          {downloading ? "Downloading" : `Seize v${props.info.version}`}
        </button>
      </div>
    </div>
  );
}

function UpdateNotAvailable(_props: Readonly<{ info: UpdateInfo }>) {
  return (
    <div className="tw-text-center">
      <div className="tw-pb-3">
        <UpdateImage
          src="https://d3lqz0a4bldqgf.cloudfront.net/images/scaled_x450/0x33FD426905F149f8376e227d0C9D3340AaD17aF1/1.WEBP"
          alt="6529"
        />
      </div>
      <div className="tw-text-center">You are running the latest version!</div>
    </div>
  );
}

function UpdateDownloaded(_props: Readonly<{ info: UpdateInfo }>) {
  const [installing, setInstalling] = useState(false);
  function handleInstall() {
    window.updater.installUpdate();
    setInstalling(true);
  }

  return (
    <div className="tw-text-center">
      <div className="tw-pb-3">
        <UpdateImage
          src="https://d3lqz0a4bldqgf.cloudfront.net/images/scaled_x450/0x33FD426905F149f8376e227d0C9D3340AaD17aF1/89.GIF"
          alt="downloaded"
        />
      </div>
      <div className="tw-text-center">New Version Downloaded!</div>
      <div className="tw-mx-auto tw-mt-3 tw-max-w-xs">
        <button
          type="button"
          disabled={installing}
          onClick={handleInstall}
          className="tw-w-full tw-cursor-pointer tw-rounded-lg tw-border-0 tw-bg-primary-500 tw-py-2 tw-text-base tw-font-bold tw-text-white tw-transition-colors focus-visible:tw-outline-none focus-visible:tw-ring-2 focus-visible:tw-ring-primary-400 disabled:tw-opacity-50 desktop-hover:hover:tw-bg-primary-600"
        >
          {installing ? "Installing" : "Install!"}
        </button>
      </div>
    </div>
  );
}

function UpdateError(
  props: Readonly<{ error: { name: string; messsage: string; stack: string } }>
) {
  return (
    <div className="tw-text-center">
      <div className="tw-pb-3">
        <UpdateImage
          src={UPDATE_UNAVAILABLE_IMAGE}
          alt="error"
        />
      </div>
      <div className="tw-text-center">Something went wrong</div>
      <div className="tw-text-center tw-text-sm tw-text-iron-400">
        {props.error.stack}
      </div>
    </div>
  );
}

function UpdateProgress(props: Readonly<{ progress: ProgressInfo }>) {
  return (
    <div className="tw-text-center">
      <div className="tw-pb-3">
        <UpdateImage
          src="https://d3lqz0a4bldqgf.cloudfront.net/images/scaled_x450/0x33FD426905F149f8376e227d0C9D3340AaD17aF1/217.GIF"
          alt="progress"
        />
      </div>
      <div className="tw-text-center">Downloading Update</div>
      <div className="tw-flex tw-flex-col tw-items-center tw-gap-1 tw-pb-3 tw-text-center">
        <span className="tw-text-lg">
          {props.progress.percent.toFixed(2)} %
        </span>
        <span className="tw-text-sm">
          {bytesToKB(props.progress.bytesPerSecond)} KB per second
        </span>
        <span className="tw-text-sm">
          {bytesToMB(props.progress.transferred)}/
          {bytesToMB(props.progress.total)} Total MB
        </span>
      </div>
    </div>
  );
}

export function UpdateImage(props: Readonly<{ src: string; alt: string }>) {
  return (
    <Image
      priority
      loading="eager"
      src={props.src}
      alt={props.alt}
      width={0}
      height={0}
      style={{ height: "120px", width: "auto" }}
    />
  );
}
