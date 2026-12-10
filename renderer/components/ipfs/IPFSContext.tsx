"use client";

import { publicEnv } from "@/config/env";
import {
  parseDecentralizedMediaRef,
  to6529ResolverUrl,
} from "@/lib/media/decentralized-media";
import { getConfiguredIpfsGatewayHost } from "@/lib/media/ipfs-gateways";
import { toLoadableImageUrl } from "@/lib/media/loadable-image-url";
import React, { createContext, useContext, useEffect, useState } from "react";
import { isElectron } from "../../helpers";
import IpfsService from "./IPFSService";
import type { IpfsStatus } from "@/shared/ipfs-status";

interface IpfsUrls {
  webui: string;
  api: string;
  gateway: string;
}

interface IpfsContextType {
  ipfsService: IpfsService | null;
  ipfsUrls: IpfsUrls | undefined;
  ipfsStatus: IpfsStatus;
}

const IpfsContext = createContext<IpfsContextType | undefined>(undefined);

let cachedGatewayBase: string | null = null;

const normalizeGatewayBase = (gatewayEndpoint: string): string => {
  let trimmed = gatewayEndpoint;
  while (trimmed.endsWith("/")) {
    trimmed = trimmed.slice(0, -1);
  }

  return trimmed.endsWith("/ipfs") ? trimmed.slice(0, -5) : trimmed;
};

const buildIpfsConfig = (input: {
  apiEndpoint?: string | null;
  gatewayEndpoint?: string | null;
  mfsPath?: string | null;
  ipfsPort?: number | null;
  ipfsRpcPort?: number | null;
}) => {
  const apiEndpoint =
    input.apiEndpoint?.trim() ||
    (input.ipfsRpcPort ? `http://127.0.0.1:${input.ipfsRpcPort}` : "");
  const gatewayEndpoint =
    input.gatewayEndpoint?.trim() ||
    (input.ipfsPort ? `http://127.0.0.1:${input.ipfsPort}` : "");

  if (!apiEndpoint || !gatewayEndpoint) {
    throw new Error("Missing IPFS_API_ENDPOINT or IPFS_GATEWAY_ENDPOINT");
  }

  const trimmedGatewayEndpoint = gatewayEndpoint.replace(/\/+$/, "");
  const gatewayBase = normalizeGatewayBase(trimmedGatewayEndpoint);

  return {
    apiEndpoint,
    gatewayEndpoint: trimmedGatewayEndpoint,
    gatewayBase,
    mfsPath: input.mfsPath ?? undefined,
  } as const;
};

type IpfsConfigInput = Parameters<typeof buildIpfsConfig>[0];

const isOptionalStringField = (
  value: unknown
): value is string | null | undefined =>
  value === undefined || value === null || typeof value === "string";

const isOptionalPortField = (
  value: unknown
): value is number | null | undefined =>
  value === undefined ||
  value === null ||
  (typeof value === "number" && Number.isInteger(value) && value > 0);

const isIpfsConfigInput = (value: unknown): value is IpfsConfigInput => {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const candidate = value as Record<string, unknown>;
  if (
    !isOptionalStringField(candidate["apiEndpoint"]) ||
    !isOptionalStringField(candidate["gatewayEndpoint"]) ||
    !isOptionalStringField(candidate["mfsPath"]) ||
    !isOptionalPortField(candidate["ipfsPort"]) ||
    !isOptionalPortField(candidate["ipfsRpcPort"])
  ) {
    return false;
  }

  const hasApiConfig =
    (typeof candidate["apiEndpoint"] === "string" &&
      candidate["apiEndpoint"].trim() !== "") ||
    typeof candidate["ipfsRpcPort"] === "number";
  const hasGatewayConfig =
    (typeof candidate["gatewayEndpoint"] === "string" &&
      candidate["gatewayEndpoint"].trim() !== "") ||
    typeof candidate["ipfsPort"] === "number";

  return hasApiConfig && hasGatewayConfig;
};

type IpfsSnapshot =
  | { status: "ready"; config: ReturnType<typeof buildIpfsConfig> }
  | { status: Exclude<IpfsStatus, "ready">; config: null };

/** Preserve the native lifecycle state alongside endpoints available when ready. */
const readIpfsSnapshot = async (): Promise<IpfsSnapshot> => {
  const bridge =
    typeof window !== "undefined"
      ? (window as Window & { api?: typeof window.api }).api
      : undefined;
  if (!bridge) {
    throw new Error("Electron bridge is unavailable");
  }

  const fallbackToAppInfo = async (reason: string, details?: unknown) => {
    console.error(
      `Failed to resolve IPFS config from getIpfsInfo(), falling back to getInfo()/buildIpfsConfig(): ${reason}`,
      details
    );
    const appInfo = await bridge.getInfo();
    return { status: "ready" as const, config: buildIpfsConfig(appInfo ?? {}) };
  };

  let ipfsInfo: unknown;
  try {
    ipfsInfo = await bridge.getIpfsInfo();
  } catch (error) {
    return fallbackToAppInfo("bridge call failed", error);
  }

  if (
    typeof ipfsInfo === "object" &&
    ipfsInfo !== null &&
    "status" in ipfsInfo &&
    (ipfsInfo.status === "disabled" ||
      ipfsInfo.status === "stopped" ||
      ipfsInfo.status === "starting" ||
      ipfsInfo.status === "unavailable")
  ) {
    return { status: ipfsInfo.status, config: null };
  }

  if (!isIpfsConfigInput(ipfsInfo)) {
    return fallbackToAppInfo("invalid getIpfsInfo() payload shape", ipfsInfo);
  }

  try {
    return { status: "ready", config: buildIpfsConfig(ipfsInfo) };
  } catch (error) {
    return fallbackToAppInfo("invalid getIpfsInfo() payload", {
      ipfsInfo,
      error,
    });
  }
};

const readIpfsConfig = async () => (await readIpfsSnapshot()).config;

export const getConfiguredGatewayBaseForSync = (): string | null => {
  if (!cachedGatewayBase) {
    return null;
  }
  return normalizeGatewayBase(cachedGatewayBase);
};

function joinUrlPaths(basePathname: string, pathName: string): string {
  const normalizedBase = basePathname.endsWith("/")
    ? basePathname.slice(0, -1)
    : basePathname;
  const normalizedPath = pathName.startsWith("/") ? pathName : `/${pathName}`;

  if (!normalizedBase) {
    return normalizedPath;
  }

  return `${normalizedBase}${normalizedPath}`;
}

function rewriteGatewayUrl(url: string, gatewayBase: string): string | null {
  const configuredGatewayHost = getConfiguredIpfsGatewayHost(gatewayBase);
  if (!configuredGatewayHost) {
    return null;
  }

  const parsedUrl = new URL(url);
  const normalizedHost = parsedUrl.hostname.toLowerCase();
  if (normalizedHost !== "ipfs.io" && normalizedHost !== "www.ipfs.io") {
    return null;
  }

  if (!parsedUrl.pathname.startsWith("/ipfs/")) {
    return null;
  }

  const configuredGatewayBase = new URL(gatewayBase);
  parsedUrl.protocol = configuredGatewayBase.protocol;
  parsedUrl.hostname = configuredGatewayBase.hostname;
  parsedUrl.port = configuredGatewayBase.port;
  parsedUrl.pathname = joinUrlPaths(
    configuredGatewayBase.pathname,
    parsedUrl.pathname
  );
  return parsedUrl.toString();
}

function resolveViaMediaResolver(url: string): string {
  const parsed = parseDecentralizedMediaRef(url);
  if (!parsed) {
    return toLoadableImageUrl(url) ?? url;
  }

  return to6529ResolverUrl(parsed, publicEnv.MEDIA_RESOLVER_ENDPOINT);
}

export const IpfsProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [value, setValue] = useState<IpfsContextType>({
    ipfsService: null,
    ipfsUrls: undefined,
    ipfsStatus: "starting",
  });

  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    if (!isElectron() && typeof window.api?.getInfo !== "function") {
      return;
    }

    let disposed = false;
    let revision = 0;
    const clearService = (status: IpfsStatus) => {
      cachedGatewayBase = null;
      ipfsServicePromise = null;
      setValue({ ipfsService: null, ipfsUrls: undefined, ipfsStatus: status });
    };
    const refresh = async () => {
      const currentRevision = ++revision;
      try {
        const { status, config: info } = await readIpfsSnapshot();
        if (disposed || currentRevision !== revision) return;
        if (!info) {
          clearService(status);
          return;
        }
        cachedGatewayBase = info.gatewayBase;
        const service = new IpfsService({
          apiEndpoint: info.apiEndpoint,
          mfsPath: info.mfsPath,
        });
        void Promise.resolve(service.init()).catch((error: unknown) => {
          console.error("Error initializing IPFS file service", error);
        });
        setValue({
          ipfsService: service,
          ipfsUrls: {
            webui: `${info.apiEndpoint}/webui`,
            api: info.apiEndpoint,
            gateway: info.gatewayEndpoint,
          },
          ipfsStatus: "ready",
        });
      } catch (error: unknown) {
        if (disposed || currentRevision !== revision) return;
        clearService("unavailable");
        console.error("Error initializing IPFS service", error);
      }
    };
    const unsubscribe = window.api?.onIpfsStatusChange?.((status) => {
      if (disposed) return;
      if (status === "ready") {
        void refresh();
      } else {
        revision++;
        clearService(status);
      }
    });
    void refresh();
    return () => {
      disposed = true;
      revision++;
      unsubscribe?.();
      cachedGatewayBase = null;
    };
  }, []);

  return <IpfsContext.Provider value={value}>{children}</IpfsContext.Provider>;
};

export const useIpfsContext = (): IpfsContextType => {
  const context = useContext(IpfsContext);
  if (!context) {
    throw new Error("useIpfsContext must be used within an IpfsProvider");
  }
  return context;
};

export const useIpfsService = (): IpfsService | null => {
  const { ipfsService } = useIpfsContext();
  return ipfsService;
};

let ipfsServicePromise: Promise<IpfsService> | null = null;

/** True where the Desktop bridge can report the user's own IPFS node. */
export const hasDesktopIpfsBridge = (): boolean =>
  typeof window !== "undefined" &&
  (isElectron() || typeof window.api?.getInfo === "function");

const createIpfsService = async (): Promise<IpfsService> => {
  // This client always uploads to Desktop's native node. The profile picture
  // flow handles the separate 6529 API path.
  const config = await readIpfsConfig();
  if (!config?.apiEndpoint) {
    throw new Error(
      "Local IPFS is off or unavailable. Turn it on in Local IPFS settings to upload."
    );
  }
  const { default: IpfsServiceClass } = await import("./IPFSService");
  const service = new IpfsServiceClass({
    apiEndpoint: config.apiEndpoint,
    mfsPath: config.mfsPath,
  });
  try {
    await service.init();
  } catch (error: unknown) {
    console.error("Error initializing IPFS service", error);
  }
  return service;
};

// Desktop pins uploads (profile pictures) on the user's own node, lazily.
const getIpfsService = async (): Promise<IpfsService> => {
  ipfsServicePromise ??= createIpfsService();
  const pending = ipfsServicePromise;
  try {
    return await pending;
  } catch (error: unknown) {
    if (ipfsServicePromise === pending) {
      ipfsServicePromise = null;
    }
    throw error;
  }
};

export const addFileToIpfs = async (file: File): Promise<string> => {
  const service = await getIpfsService();
  return service.addFile(file);
};

/** Use the public resolver directly when the caller can only load one URL. */
export const resolveIpfsUrlSync = (
  url: string,
  { preferLocal = true }: { readonly preferLocal?: boolean } = {}
) => {
  const gatewayBase = preferLocal ? getConfiguredGatewayBaseForSync() : null;

  if (url.startsWith("ipfs://")) {
    if (!gatewayBase) {
      return resolveViaMediaResolver(url);
    }
    return `${gatewayBase}/ipfs/${url.slice(7)}`;
  }

  if (!gatewayBase) {
    return resolveViaMediaResolver(url);
  }

  try {
    return rewriteGatewayUrl(url, gatewayBase) ?? resolveViaMediaResolver(url);
  } catch (error) {
    console.error("Error resolving IPFS URL", error);
    return resolveViaMediaResolver(url);
  }
};

export const resolveIpfsUrlAsync = async (url: string) => {
  if (!url.startsWith("ipfs://")) {
    return resolveIpfsUrlSync(url);
  }

  try {
    const info = await readIpfsConfig();
    if (!info) return resolveViaMediaResolver(url);
    cachedGatewayBase = info.gatewayBase;
    return `${info.gatewayBase}/ipfs/${url.slice(7)}`;
  } catch (error) {
    console.error("Error resolving IPFS URL", error);
    return resolveViaMediaResolver(url);
  }
};

export const resolveIpfsUrl = (url: string) => {
  return resolveIpfsUrlSync(url);
};
