// Must stay the first import: sets the working folder before other modules load.
import "./startup-cwd-apply";
import { DeepLinkQueue } from "./deep-link-queue";
import classicDesktop from "../config/classic-desktop.json";
import { startClassicMacBundleMove } from "./classic-mac-bundle";
import { registerClassicDesktopProtocol } from "./classic-desktop-protocol";
import {
  clipboard,
  crashReporter,
  ipcMain,
  type Event as ElectronEvent,
  IpcMainEvent,
  IpcMainInvokeEvent,
  protocol,
  safeStorage,
  screen,
  shell,
} from "electron";
import contextMenu from "electron-context-menu";
import localShortcut from "electron-localshortcut";
import Logger from "electron-log";
import { app, BrowserWindow, dialog, Menu, Notification } from "electron/main";
import { computeAddress, getAddress, isAddress } from "ethers";
import fs from "fs";
import { getPort } from "get-port-please";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import open, { apps } from "open";
import { platform } from "os";
import { Tail } from "tail";
import {
  ADD_RPC_PROVIDER,
  ADD_SEED_WALLET,
  DEACTIVATE_RPC_PROVIDER,
  DELETE_RPC_PROVIDER,
  DELETE_SEED_WALLET,
  FULL_REFRESH_WORKER,
  GET_SEED_WALLET,
  GET_SEED_WALLETS,
  IMPORT_SEED_WALLET,
  MANUAL_START_WORKER,
  RECALCULATE_TRANSACTIONS_OWNERS,
  RECONCILE_TRANSACTIONS,
  RESET_TRANSACTIONS_TO_BLOCK,
  RESET_WORKER,
  SET_RPC_PROVIDER_ACTIVE,
  STOP_WORKER,
} from "../electron-constants";
import { CORE_TITLEBAR_HEIGHT_PX } from "../shared/desktop-titlebar";
import {
  ScheduledWorkerStatus,
  TRANSACTIONS_START_BLOCK,
} from "../shared/types";
import { decryptData } from "../shared/encrypt";
import { WalletKeychain, type MacWalletKeychainNative } from "./wallet-keychain";
import { SeedWalletSession } from "./seed-wallet-session";
import {
  createPrivateKeyClipboard,
  exportSeedWalletKeystore,
} from "./seed-wallet-export";
import { PRIVATE_KEY_CLIPBOARD_CLEAR_MS } from "../shared/seed-wallet-export";
import type { SeedWalletImport, WalletPasswordResult } from "../shared/wallet-passwords";
import { SEED_WALLET_CONNECTION_STORE } from "../renderer/wagmiConfig/seedWalletConnectionState";
import type { NotificationNavigationContext } from "../shared/preload-types";
import {
  NativeAuthApiError,
  serializeNativeAuthResult,
} from "../shared/native-auth-result";
import {
  addRpcProvider,
  addSeedWallet,
  deactivateRpcProvider,
  deleteRpcProvider,
  deleteSeedWallet,
  getDb,
  getRpcProviders,
  getSeedWallet,
  getSeedWallets,
  importSeedWallet,
  initDb,
  insertSeedWallet,
  prepareSeedWallet,
  setRpcProviderActive,
} from "./db/db";
import { runCoreMigrations } from "./db/db.migrations";
import { RPCProvider } from "./db/entities/IRpcProvider";
import { TransactionBlock } from "./db/entities/ITransaction";
import { getChainTdhSource } from "./scheduled-tasks/workers/tdh-worker/chain-wallet-groups";
import type { ConsolidationSettingsRequest } from "./scheduled-tasks/workers/tdh-worker/consolidation-policy";
import {
  getTdhRunIncomplete,
  getTransactionReconciliationState,
} from "./scheduled-tasks/workers/transactions-worker/transactions-worker.db";
import {
  getDesktopValidatorStatus,
  isDesktopValidatorInstalled,
  openDesktopValidator,
} from "./desktop-validator";
import IPFSServer from "./ipfs/ipfs.server";
import { observeLocalGatewayFrameFailures } from "./ipfs/local-gateway-frame-failures";
import { sanitizeProfilePicture } from "./ipfs/sanitize-profile-picture";
import {
  LOCAL_IPFS_ENABLED_KEY,
  LocalIpfsPreferences,
} from "./ipfs/ipfs-preferences";
import { menuTemplate } from "./menu";
import { sanitizeNativeSessionResponse } from "./native-auth-session";
import {
  ResettableScheduledWorker,
  ScheduledWorker,
  setScheduledTasksDir,
  TransactionsScheduledWorker,
} from "./scheduled-tasks/scheduled-worker";
import { startSchedulers, stopSchedulers } from "./scheduled-tasks/scheduler";
import { getValue, initStore, removeValue, setValue } from "./store";
import {
  checkForUpdates,
  downloadUpdate,
  installUpdate,
  isUpdateInitiatedQuit,
  supportsInAppUpdates,
} from "./update";
import {
  closeLogs,
  extractCrashReport,
  getCrashReportsList,
  initLogs,
  openLogs,
} from "./utils/app-logs";
import { isDev } from "./utils/env";
import {
  getHomeDir,
  getBackendTarget,
  getEnvironment,
  getInfo,
  getLogDirectory,
  getMainLogsPath,
  getScheme,
} from "./utils/info";
import { prepareNext } from "./utils/prepareNext";
import { configureRendererHostResolution } from "./utils/renderer-server";
import { DesktopProfileStorage } from "./desktop-profile-storage";
import { readLegacyDesktopProfiles } from "./legacy-desktop-profiles";
import { APP_CLOSE_DIALOG_OPTIONS, getAppCloseAction } from "./app-close";
import { openInBrowser, type BrowserLaunchDeps } from "./browser-launch";
import {
  BrowserWalletRequestStore,
  isBrowserWalletReturnFormat,
} from "./browser-wallet-requests";
import { handleBrowserWalletEndpoint } from "./browser-wallet-endpoint";
import { hideBackgroundTray, showBackgroundTray } from "./background-tray";
import {
  getDesktopNotificationOptions,
  getNotificationNavigatePayload,
} from "./desktop-notification";
import {
  pinnedWindowNavigation,
  shouldOpenInExternalBrowser,
} from "./navigation-policy";
import { isEncryptedConnectionDeviceSetup } from "../shared/connection-device-setup";
import {
  getConnectionDeepLinkNavigation,
  getNavigationLogUrl,
} from "./connection-deep-link";
import { RENDERER_PORT_STORE_KEY, resolveRendererPort } from "./renderer-port";
import { runShutdownStepWithTimeout } from "./shutdown";

contextMenu({
  showInspectElement: false,
  showCopyImage: true,
  showCopyImageAddress: true,
  showSaveImageAs: true,
  showSaveImage: true,
});

crashReporter.start({
  uploadToServer: false,
});

// Worker scripts sit beside this file's folder in both the compiled and the
// bundled main process.
setScheduledTasksDir(path.join(__dirname, "scheduled-tasks"));

let mainWindow: BrowserWindow | null = null;
let myIpfsWindow: BrowserWindow | null = null;
const pendingIpfsWindowLoads = new WeakMap<BrowserWindow, { url: string }>();
let closeConfirmationPromise: Promise<void> | null = null;
let isMainWindowCloseAuthorized = false;
let quitApplicationPromise: Promise<void> | null = null;
let scheduledWorkers: ScheduledWorker[] = [];
let rpcProviders: RPCProvider[] = [];
const logWindowsMap = new Map<string, BrowserWindow>();
let splash: BrowserWindow | null = null;

const SPLASH_MAX_WIDTH = 960;
const SPLASH_MAX_HEIGHT = 560;
const SPLASH_MIN_WIDTH = 680;
const SPLASH_MIN_HEIGHT = 300;
const SPLASH_LEFT_MIN_WIDTH_PX = 320;
const SPLASH_SCREEN_RATIO = 0.5;
const NATIVE_AUTH_REFRESH_TOKEN_KEY_PREFIX = "6529-native-refresh-token:";
const NATIVE_AUTH_REFRESH_TOKEN_STORAGE_VERSION = 1;
const PRIVATE_RUNTIME_CONFIG_FILENAME = "__PRIVATE_RUNTIME.json";

interface StoredNativeRefreshToken {
  readonly version: typeof NATIVE_AUTH_REFRESH_TOKEN_STORAGE_VERSION;
  readonly cipherTextBase64: string;
}

interface CachedNativeRefreshToken {
  readonly cipherTextBase64: string;
  readonly refreshToken: string;
}

const nativeRefreshTokenCache = new Map<string, CachedNativeRefreshToken>();

interface NativeSessionLoginRequest {
  readonly client_type?: "native" | "desktop";
  readonly server_signature: string;
  readonly client_signature: string;
  readonly client_address: string;
  readonly role?: string | null;
}

type RefreshTokenClientType = "native" | "desktop";

interface NativeSessionRefreshRequest {
  readonly client_type?: RefreshTokenClientType;
  readonly client_address: string;
}

interface NativeConnectionShareRequest {
  readonly encrypted_device_setup?: string;
  readonly access_token?: string | null;
  readonly target_client_type?: RefreshTokenClientType;
  readonly client_type?: RefreshTokenClientType;
  readonly client_address?: string;
}

interface NativeLegacyDesktopConnectionShareRequest {
  readonly access_token?: string | null;
  readonly client_type?: RefreshTokenClientType;
  readonly client_address?: string;
}

interface NativeRedeemConnectionShareRequest {
  readonly access_token?: string | null;
  readonly connection_share_code: string;
  readonly target_client_type?: RefreshTokenClientType;
}

interface NativeSessionLogoutRequest extends NativeSessionRefreshRequest {
  readonly access_token?: string | null;
  readonly all_sessions: boolean;
}

interface NativeRemoveRefreshTokenRequest extends NativeSessionRefreshRequest {}

interface NativeSessionLoginResponse {
  readonly encrypted_device_setup?: string | null;
  readonly client_type: "native" | "desktop";
  readonly address: string;
  readonly role: string | null;
  readonly access_token: string;
  readonly access_token_expires_at: string;
  readonly native_refresh_token: string;
  readonly refresh_token_expires_at: string;
}

interface NativeConnectionShareResponse {
  readonly connection_share_code: string;
  readonly expires_at: string;
  readonly address: string;
  readonly role: string | null;
  readonly target_client_type: RefreshTokenClientType;
  readonly deep_link_path: string;
}

interface NativeLegacyDesktopConnectionShareResponse {
  readonly refresh_token: string;
  readonly address: string;
  readonly role: string | null;
  readonly deep_link_path: string;
}

const NATIVE_AUTH_API_TIMEOUT_MS = 30_000;

function getPublicRuntimeConfig(): Record<string, unknown> {
  const runtimeConfigPath = path.join(
    app.getAppPath(),
    "main",
    "config",
    "__PUBLIC_RUNTIME.json",
  );
  return JSON.parse(fs.readFileSync(runtimeConfigPath, "utf-8"));
}

function getPrivateRuntimeConfig(): Record<string, unknown> {
  const runtimeConfigPath = path.join(
    app.getAppPath(),
    "main",
    "config",
    PRIVATE_RUNTIME_CONFIG_FILENAME,
  );
  try {
    return JSON.parse(fs.readFileSync(runtimeConfigPath, "utf-8")) as Record<
      string,
      unknown
    >;
  } catch {
    return {};
  }
}

function getApiEndpoint(runtimeConfig: Record<string, unknown>): string {
  if (typeof runtimeConfig.API_ENDPOINT !== "string") {
    throw new Error("API endpoint is not configured");
  }
  return runtimeConfig.API_ENDPOINT.replace(/\/+$/, "");
}

function getStagingApiHeaders(
  runtimeConfig: Record<string, unknown>,
): Record<string, string> {
  if (runtimeConfig.BACKEND_TARGET !== "test") {
    return {};
  }
  const privateRuntimeConfig = getPrivateRuntimeConfig();
  const stagingApiKey =
    typeof privateRuntimeConfig.STAGING_API_KEY === "string"
      ? privateRuntimeConfig.STAGING_API_KEY.trim()
      : process.env.STAGING_API_KEY?.trim() ?? "";
  if (stagingApiKey.length === 0) {
    throw new Error(
      "Test backend target requires STAGING_API_KEY in private runtime config",
    );
  }
  return { "x-6529-auth": stagingApiKey };
}

function getWalletAuthHeaders(accessToken: unknown): Record<string, string> {
  if (typeof accessToken !== "string" || accessToken.trim().length === 0) {
    return {};
  }
  return { Authorization: `Bearer ${accessToken}` };
}

/** Retain the API status and retry delay without carrying its raw response body. */
function getApiError(responseBody: unknown, response: Response): Error {
  const error =
    responseBody &&
    typeof responseBody === "object" &&
    "error" in responseBody &&
    typeof responseBody.error === "string"
      ? responseBody.error
      : response.statusText || "Native auth API request failed";
  return new NativeAuthApiError(
    response.status,
    error,
    response.headers.get("Retry-After") ?? undefined,
  );
}

/** Send native auth requests in the main process, with a bounded API deadline. */
async function postNativeAuthApi<T>({
  endpoint,
  body,
  accessToken,
  parseJson = true,
}: {
  readonly endpoint: string;
  readonly body: Record<string, unknown>;
  readonly accessToken?: string | null;
  readonly parseJson?: boolean;
}): Promise<T> {
  const runtimeConfig = getPublicRuntimeConfig();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...getStagingApiHeaders(runtimeConfig),
    ...getWalletAuthHeaders(accessToken),
  };
  const controller = new AbortController();
  const timeoutId = setTimeout(
    () => controller.abort(),
    NATIVE_AUTH_API_TIMEOUT_MS,
  );

  try {
    const response = await fetch(
      `${getApiEndpoint(runtimeConfig)}/api/${endpoint}`,
      {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      },
    );

    const responseText = await response.text();
    let responseBody: unknown = null;
    if (responseText) {
      try {
        responseBody = JSON.parse(responseText);
      } catch {
        responseBody = responseText;
      }
    }
    if (!response.ok) {
      throw getApiError(responseBody, response);
    }

    return (parseJson ? responseBody : undefined) as T;
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error("Native auth API request timed out");
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function isRefreshTokenClientType(value: unknown): value is RefreshTokenClientType {
  return value === "native" || value === "desktop";
}

function isNativeSessionLoginRequest(
  request: unknown,
): request is NativeSessionLoginRequest {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const record = request as Partial<NativeSessionLoginRequest>;
  return (
    (record.client_type === undefined ||
      record.client_type === "native" ||
      record.client_type === "desktop") &&
    typeof record.server_signature === "string" &&
    record.server_signature.length > 0 &&
    typeof record.client_signature === "string" &&
    record.client_signature.length > 0 &&
    typeof record.client_address === "string" &&
    record.client_address.length > 0 &&
    (record.role === undefined ||
      record.role === null ||
      typeof record.role === "string")
  );
}

function isNativeSessionRefreshRequest(
  request: unknown,
): request is NativeSessionRefreshRequest {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const record = request as Partial<NativeSessionRefreshRequest>;
  return (
    (record.client_type === undefined ||
      record.client_type === "native" ||
      record.client_type === "desktop") &&
    typeof record.client_address === "string" &&
    record.client_address.length > 0
  );
}

function hasOptionalAccessToken(record: {
  readonly access_token?: unknown;
}): boolean {
  return (
    record.access_token === undefined ||
    record.access_token === null ||
    typeof record.access_token === "string"
  );
}

function hasOptionalConnectionShareSourceProof(record: {
  readonly client_type?: unknown;
  readonly client_address?: unknown;
}): boolean {
  const hasAnyProofField =
    record.client_type !== undefined || record.client_address !== undefined;
  if (!hasAnyProofField) {
    return true;
  }

  return (
    isRefreshTokenClientType(record.client_type) &&
    typeof record.client_address === "string" &&
    record.client_address.length > 0
  );
}

function isNativeConnectionShareRequest(
  request: unknown,
): request is NativeConnectionShareRequest {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const record = request as Partial<NativeConnectionShareRequest>;
  return (
    (record.encrypted_device_setup === undefined ||
      isEncryptedConnectionDeviceSetup(record.encrypted_device_setup)) &&
    hasOptionalAccessToken(record) &&
    hasOptionalConnectionShareSourceProof(record) &&
    (record.target_client_type === undefined ||
      isRefreshTokenClientType(record.target_client_type))
  );
}

function isNativeLegacyDesktopConnectionShareRequest(
  request: unknown,
): request is NativeLegacyDesktopConnectionShareRequest {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const record = request as Partial<NativeLegacyDesktopConnectionShareRequest>;
  return (
    hasOptionalAccessToken(record) &&
    hasOptionalConnectionShareSourceProof(record)
  );
}

function isNativeRedeemConnectionShareRequest(
  request: unknown,
): request is NativeRedeemConnectionShareRequest {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const record = request as Partial<NativeRedeemConnectionShareRequest>;
  return (
    hasOptionalAccessToken(record) &&
    typeof record.connection_share_code === "string" &&
    record.connection_share_code.length > 0 &&
    (record.target_client_type === undefined ||
      isRefreshTokenClientType(record.target_client_type))
  );
}

function isNativeSessionLogoutRequest(
  request: unknown,
): request is NativeSessionLogoutRequest {
  if (!isNativeSessionRefreshRequest(request)) {
    return false;
  }
  const record = request as Partial<NativeSessionLogoutRequest>;
  return (
    hasOptionalAccessToken(record) && typeof record.all_sessions === "boolean"
  );
}

function isNativeRemoveRefreshTokenRequest(
  request: unknown,
): request is NativeRemoveRefreshTokenRequest {
  return isNativeSessionRefreshRequest(request);
}

function isNativeSessionLoginResponse(
  response: unknown,
): response is NativeSessionLoginResponse {
  if (typeof response !== "object" || response === null) {
    return false;
  }
  const record = response as Partial<NativeSessionLoginResponse>;
  return (
    (record.client_type === "native" || record.client_type === "desktop") &&
    typeof record.address === "string" &&
    (typeof record.role === "string" || record.role === null) &&
    typeof record.access_token === "string" &&
    typeof record.access_token_expires_at === "string" &&
    typeof record.native_refresh_token === "string" &&
    typeof record.refresh_token_expires_at === "string" &&
    (record.encrypted_device_setup === undefined ||
      record.encrypted_device_setup === null ||
      isEncryptedConnectionDeviceSetup(record.encrypted_device_setup))
  );
}

function isNativeConnectionShareResponse(
  response: unknown,
): response is NativeConnectionShareResponse {
  if (typeof response !== "object" || response === null) {
    return false;
  }
  const record = response as Partial<NativeConnectionShareResponse>;
  return (
    typeof record.connection_share_code === "string" &&
    typeof record.expires_at === "string" &&
    typeof record.address === "string" &&
    (typeof record.role === "string" || record.role === null) &&
    isRefreshTokenClientType(record.target_client_type) &&
    typeof record.deep_link_path === "string"
  );
}

function isNativeLegacyDesktopConnectionShareResponse(
  response: unknown,
): response is NativeLegacyDesktopConnectionShareResponse {
  if (typeof response !== "object" || response === null) {
    return false;
  }
  const record = response as Partial<NativeLegacyDesktopConnectionShareResponse>;
  return (
    typeof record.refresh_token === "string" &&
    typeof record.address === "string" &&
    (typeof record.role === "string" || record.role === null) &&
    typeof record.deep_link_path === "string"
  );
}

async function nativeSessionLogin(
  request: NativeSessionLoginRequest,
): Promise<NativeSessionLoginResponse> {
  const responseBody = await postNativeAuthApi<unknown>({
    endpoint: "auth/session-login",
    body: {
      client_type: request.client_type ?? "desktop",
      server_signature: request.server_signature,
      client_signature: request.client_signature,
      client_address: request.client_address,
      ...(request.role === undefined || request.role === null
        ? {}
        : { role: request.role }),
    },
  });

  if (!isNativeSessionLoginResponse(responseBody)) {
    throw new Error("Invalid native session login response");
  }
  const expectedClientType = request.client_type ?? "desktop";
  if (responseBody.client_type !== expectedClientType) {
    throw new Error("Native session login response client type mismatch");
  }
  if (
    responseBody.address.trim().toLowerCase() !==
    request.client_address.trim().toLowerCase()
  ) {
    throw new Error("Native session login response address mismatch");
  }
  setNativeRefreshTokenForSession(responseBody);
  return sanitizeNativeSessionResponse(responseBody);
}

async function nativeSessionRefresh(
  request: NativeSessionRefreshRequest,
): Promise<NativeSessionLoginResponse> {
  const clientType = request.client_type ?? "desktop";
  const nativeRefreshToken = getNativeRefreshTokenForRequest({
    client_type: clientType,
    client_address: request.client_address,
  });
  const responseBody = await postNativeAuthApi<unknown>({
    endpoint: "auth/session-refresh",
    body: {
      client_type: clientType,
      client_address: request.client_address,
      native_refresh_token: nativeRefreshToken,
    },
  });

  if (!isNativeSessionLoginResponse(responseBody)) {
    throw new Error("Invalid native session refresh response");
  }
  if (responseBody.client_type !== clientType) {
    throw new Error("Native session refresh response client type mismatch");
  }
  if (
    responseBody.address.trim().toLowerCase() !==
    request.client_address.trim().toLowerCase()
  ) {
    throw new Error("Native session refresh response address mismatch");
  }
  setNativeRefreshTokenForSession(responseBody);
  return sanitizeNativeSessionResponse(responseBody);
}

async function nativeCreateConnectionShare(
  request: NativeConnectionShareRequest,
): Promise<NativeConnectionShareResponse> {
  const targetClientType = request.target_client_type ?? "native";
  const sourceProof = getNativeConnectionShareSourceProof(request);
  const responseBody = await postNativeAuthApi<unknown>({
    endpoint: "auth/connection-share",
    accessToken: request.access_token,
    body: {
      target_client_type: targetClientType,
      ...(request.encrypted_device_setup === undefined
        ? {}
        : { encrypted_device_setup: request.encrypted_device_setup }),
      ...sourceProof,
    },
  });
  if (!isNativeConnectionShareResponse(responseBody)) {
    throw new Error("Invalid native connection share response");
  }
  if (responseBody.target_client_type !== targetClientType) {
    throw new Error("Native connection share response client type mismatch");
  }
  return responseBody;
}

async function nativeCreateLegacyDesktopConnectionShare(
  request: NativeLegacyDesktopConnectionShareRequest,
): Promise<NativeLegacyDesktopConnectionShareResponse> {
  const sourceProof = getNativeConnectionShareSourceProof(request);
  const responseBody = await postNativeAuthApi<unknown>({
    endpoint: "auth/connection-share/legacy-desktop",
    accessToken: request.access_token,
    body: sourceProof,
  });
  if (!isNativeLegacyDesktopConnectionShareResponse(responseBody)) {
    throw new Error("Invalid legacy desktop connection share response");
  }
  return responseBody;
}

async function nativeRedeemConnectionShare(
  request: NativeRedeemConnectionShareRequest,
): Promise<NativeSessionLoginResponse> {
  const targetClientType = request.target_client_type ?? "native";
  const responseBody = await postNativeAuthApi<unknown>({
    endpoint: "auth/connection-share/redeem",
    accessToken: request.access_token,
    body: {
      connection_share_code: request.connection_share_code,
      target_client_type: targetClientType,
    },
  });
  if (!isNativeSessionLoginResponse(responseBody)) {
    throw new Error("Invalid native connection share redeem response");
  }
  if (responseBody.client_type !== targetClientType) {
    throw new Error("Native connection share redeem client type mismatch");
  }
  setNativeRefreshTokenForSession(responseBody);
  return sanitizeNativeSessionResponse(responseBody);
}

async function nativeSessionLogout(
  request: NativeSessionLogoutRequest,
): Promise<void> {
  const clientType = request.client_type ?? "desktop";
  const nativeRefreshToken = getNativeRefreshTokenForRequest({
    client_type: clientType,
    client_address: request.client_address,
  });
  await postNativeAuthApi<void>({
    endpoint: "auth/session-logout",
    accessToken: request.access_token,
    parseJson: false,
    body: {
      client_type: clientType,
      client_address: request.client_address,
      native_refresh_token: nativeRefreshToken,
      all_sessions: request.all_sessions,
    },
  });
}

function getNativeAuthRefreshTokenKey({
  address,
  clientType,
}: {
  readonly address: string;
  readonly clientType: RefreshTokenClientType;
}): string {
  const addressKey = address.trim().toLowerCase();
  if (!addressKey) {
    throw new Error("Invalid native auth refresh token address");
  }
  // Desktop and mobile/native sessions use separate refresh-token namespaces.
  if (clientType === "desktop") {
    return `${NATIVE_AUTH_REFRESH_TOKEN_KEY_PREFIX}desktop:${addressKey}`;
  }
  return `${NATIVE_AUTH_REFRESH_TOKEN_KEY_PREFIX}${addressKey}`;
}

function assertNativeAuthRefreshTokenKey(key: string): void {
  if (
    typeof key !== "string" ||
    !key.startsWith(NATIVE_AUTH_REFRESH_TOKEN_KEY_PREFIX)
  ) {
    throw new Error("Invalid native auth refresh token key");
  }
}

function isStoredNativeRefreshToken(
  value: unknown
): value is StoredNativeRefreshToken {
  return (
    !!value &&
    typeof value === "object" &&
    "version" in value &&
    value.version === NATIVE_AUTH_REFRESH_TOKEN_STORAGE_VERSION &&
    "cipherTextBase64" in value &&
    typeof value.cipherTextBase64 === "string"
  );
}

function getEncryptedNativeRefreshToken(key: string): string | null {
  assertNativeAuthRefreshTokenKey(key);
  const storedValue = getValue(key);
  if (!isStoredNativeRefreshToken(storedValue)) {
    nativeRefreshTokenCache.delete(key);
    return null;
  }

  const cached = nativeRefreshTokenCache.get(key);
  if (cached?.cipherTextBase64 === storedValue.cipherTextBase64) {
    return cached.refreshToken;
  }

  try {
    const refreshToken = safeStorage.decryptString(
      Buffer.from(storedValue.cipherTextBase64, "base64")
    );
    nativeRefreshTokenCache.set(key, {
      cipherTextBase64: storedValue.cipherTextBase64,
      refreshToken,
    });
    return refreshToken;
  } catch (error) {
    nativeRefreshTokenCache.delete(key);
    Logger.warn("Failed to decrypt native auth refresh token", error);
    return null;
  }
}

function setEncryptedNativeRefreshToken(
  key: string,
  refreshToken: string
): void {
  assertNativeAuthRefreshTokenKey(key);
  const existingStoredValue = getValue(key);
  const cached = nativeRefreshTokenCache.get(key);
  if (
    isStoredNativeRefreshToken(existingStoredValue) &&
    cached?.cipherTextBase64 === existingStoredValue.cipherTextBase64 &&
    cached.refreshToken === refreshToken
  ) {
    return;
  }

  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Native auth secure storage is unavailable");
  }

  const cipherTextBase64 = safeStorage
    .encryptString(refreshToken)
    .toString("base64");
  const nextStoredValue: StoredNativeRefreshToken = {
    version: NATIVE_AUTH_REFRESH_TOKEN_STORAGE_VERSION,
    cipherTextBase64,
  };
  setValue(key, nextStoredValue);
  nativeRefreshTokenCache.set(key, { cipherTextBase64, refreshToken });
}

function removeEncryptedNativeRefreshToken(key: string): void {
  assertNativeAuthRefreshTokenKey(key);
  nativeRefreshTokenCache.delete(key);
  removeValue(key);
}

function getNativeRefreshTokenForRequest(
  request: NativeSessionRefreshRequest,
): string {
  if (!safeStorage.isEncryptionAvailable()) {
    throw new Error("Native auth secure storage is unavailable");
  }
  const key = getNativeAuthRefreshTokenKey({
    address: request.client_address,
    clientType: request.client_type ?? "desktop",
  });
  const nativeRefreshToken = getEncryptedNativeRefreshToken(key);
  if (!nativeRefreshToken) {
    throw new Error("Invalid session");
  }
  return nativeRefreshToken;
}

function setNativeRefreshTokenForSession(
  response: NativeSessionLoginResponse,
): void {
  setEncryptedNativeRefreshToken(
    getNativeAuthRefreshTokenKey({
      address: response.address,
      clientType: response.client_type,
    }),
    response.native_refresh_token,
  );
}

function removeNativeRefreshTokenForRequest(
  request: NativeRemoveRefreshTokenRequest,
): void {
  removeEncryptedNativeRefreshToken(
    getNativeAuthRefreshTokenKey({
      address: request.client_address,
      clientType: request.client_type ?? "desktop",
    }),
  );
}

function getNativeConnectionShareSourceProof(
  request:
    | NativeConnectionShareRequest
    | NativeLegacyDesktopConnectionShareRequest,
): Record<string, string> {
  if (request.client_type === undefined) {
    return {};
  }
  if (typeof request.client_address !== "string") {
    throw new Error("Invalid native connection share request");
  }
  return {
    client_type: request.client_type,
    client_address: request.client_address,
    native_refresh_token: getNativeRefreshTokenForRequest({
      client_type: request.client_type,
      client_address: request.client_address,
    }),
  };
}

function isLocalIpfsApiUrl(url: string): boolean {
  return url.startsWith(IPFS_SERVER.getApiEndpoint());
}

/** Deduplicate requested URLs until Electron commits or rejects their load. */
function navigateIpfsWindow(window: BrowserWindow, url: string): void {
  const pending = pendingIpfsWindowLoads.get(window);
  if (
    pending?.url === url ||
    (!pending && window.webContents.getURL() === url)
  ) {
    return;
  }

  const navigation = { url };
  pendingIpfsWindowLoads.set(window, navigation);
  const finish = () => {
    // A superseded load must not clear a newer request, even for the same URL.
    if (pendingIpfsWindowLoads.get(window) === navigation) {
      pendingIpfsWindowLoads.delete(window);
    }
  };
  void window.loadURL(url).then(finish, (error: unknown) => {
    finish();
    Logger.error("Failed to load IPFS window URL:", url, error);
  });
}

function openIpfsWindow(url: string): void {
  if (IPFS_SERVER.getStatus() !== "ready") return;
  const apiEndpoint = IPFS_SERVER.getApiEndpoint();
  const ipfsOrigin = new URL(apiEndpoint).origin;
  if (pinnedWindowNavigation(ipfsOrigin, url) !== "stay") return;

  if (myIpfsWindow && !myIpfsWindow.isDestroyed()) {
    // The sidebar is an entry/focus action; explicit IPFS links still navigate.
    if (url !== `${apiEndpoint}/webui`) {
      navigateIpfsWindow(myIpfsWindow, url);
    }
    if (myIpfsWindow.isMinimized()) myIpfsWindow.restore();
    myIpfsWindow.show();
    myIpfsWindow.focus();
    return;
  }

  const bounds = mainWindow?.getBounds();
  const isFullScreen = mainWindow?.isFullScreen() ?? false;
  const isMaximized = mainWindow?.isMaximized() ?? false;

  const ipfsWindow = new BrowserWindow({
    x: bounds?.x ?? undefined,
    y: bounds?.y ?? undefined,
    width: bounds?.width ?? 1200,
    height: bounds?.height ?? 800,
    backgroundColor: "#222",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: "#000", symbolColor: "#fff", height: 30 },
    // The IPFS WebUI is the daemon's own page and uses none of the app's
    // bridges; without a preload, nothing it (or a file it opens) loads can
    // reach wallets, sessions or the store.
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      spellcheck: true,
    },
    show: false,
  });
  // Retain it before loading so repeated clicks cannot create duplicates.
  myIpfsWindow = ipfsWindow;
  ipfsWindow.once("closed", () => {
    if (myIpfsWindow === ipfsWindow) myIpfsWindow = null;
  });

  if (isFullScreen) {
    ipfsWindow.setFullScreen(true);
  } else if (isMaximized) {
    ipfsWindow.maximize();
  }

  ipfsWindow.once("ready-to-show", () => {
    ipfsWindow.show();
  });

  // The window stays on the daemon's origin. Files the WebUI links to (on
  // the gateway) and other sites open in the system browser; anything else
  // is dropped.
  const openOutside = (target: string) => {
    shell.openExternal(target).catch((error) => {
      Logger.error("Failed to open external web URL:", target, error);
    });
  };
  ipfsWindow.webContents.setWindowOpenHandler(({ url: target }) => {
    const decision = pinnedWindowNavigation(ipfsOrigin, target);
    if (decision === "stay") {
      navigateIpfsWindow(ipfsWindow, target);
    } else if (decision === "external") {
      openOutside(target);
    }
    return { action: "deny" };
  });
  ipfsWindow.webContents.on("will-navigate", (event, target) => {
    const decision = pinnedWindowNavigation(ipfsOrigin, target);
    if (decision === "stay") {
      return;
    }
    event.preventDefault();
    if (decision === "external") {
      openOutside(target);
    }
  });

  navigateIpfsWindow(ipfsWindow, url);
}

type SplashCard = {
  id: number;
  name: string;
  artist: string;
  artist_seize_handle: string;
  season: number;
  width?: number;
  height?: number;
  icon: string;
  thumbnail: string;
  scaled: string;
  image: string;
};

const SPLASH_CARD_STORE_KEY = "splash-card";
const SPLASH_IMAGE_TYPE_STORE_KEY = "splash-image-type";
const SPLASH_IMAGE_CARD_ID_STORE_KEY = "splash-image-card-id";
const SPLASH_IMAGE_FILENAME = "splash-image";

function getSplashImagePath(): string {
  return path.join(app.getPath("userData"), SPLASH_IMAGE_FILENAME);
}

function isValidSplashCard(data: unknown): data is SplashCard {
  return (
    data !== null &&
    typeof data === "object" &&
    "id" in data &&
    "scaled" in data &&
    typeof (data as SplashCard).scaled === "string"
  );
}

let splashCardData: SplashCard | null = null;

// The saved splash image, as a file URL for the splash window.
let savedSplashImage: string | null = null;
let latestSplashMessage = "Loading";

// Larger images are not saved; the splash then loads the card's image from
// the network, as it does before the first save.
const SPLASH_IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * The saved image of this card as a file URL, or null. The splash window
 * loads it from disk, so the image is never copied into the main process.
 */
function savedSplashImageUrl(card: SplashCard): string | null {
  if (getValue(SPLASH_IMAGE_CARD_ID_STORE_KEY) !== card.id) return null;
  const filePath = getSplashImagePath();
  try {
    const { size } = fs.statSync(filePath);
    if (size === 0 || size > SPLASH_IMAGE_MAX_BYTES) return null;
  } catch {
    return null;
  }
  return pathToFileURL(filePath).href;
}

function saveSplashCardAndImage(data: SplashCard): Promise<void> {
  return fetch(data.scaled)
    .then((res) => {
      const ct =
        res.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      return res.arrayBuffer().then((buf) => ({ ct, buf: Buffer.from(buf) }));
    })
    .then(({ ct, buf }) => {
      setValue(SPLASH_CARD_STORE_KEY, data);
      if (buf.length === 0 || buf.length > SPLASH_IMAGE_MAX_BYTES) return;
      fs.writeFileSync(getSplashImagePath(), buf);
      setValue(SPLASH_IMAGE_TYPE_STORE_KEY, ct);
      setValue(SPLASH_IMAGE_CARD_ID_STORE_KEY, data.id);
    })
    .catch(() => {
      setValue(SPLASH_CARD_STORE_KEY, data);
    });
}

let PORT: number;

// Browser wallet requests issued during this run (memory only).
const browserWalletRequests = new BrowserWalletRequestStore({
  hasSession: (address) =>
    (["desktop", "native"] as const).some((clientType) =>
      isStoredNativeRefreshToken(
        getValue(getNativeAuthRefreshTokenKey({ address, clientType })),
      ),
    ),
});

let IPFS_PORT: number;
let IPFS_RPC_PORT: number;
let IPFS_SWARM_PORT: number;
let IPFS_SERVER: IPFSServer;
let localIpfsPreferences: LocalIpfsPreferences;
let desktopProfiles: DesktopProfileStorage;
const profileReadinessCallbacks = new WeakMap<BrowserWindow, () => void>();
const navigationReadyWindows = new WeakSet<BrowserWindow>();
let mainWindowStartupComplete = false;
const pendingDeepLinks = new DeepLinkQueue(
  () =>
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    navigationReadyWindows.has(mainWindow) &&
    !mainWindow.webContents.isLoading(),
  (url) => {
    try {
      handleUrl(url);
    } catch {
      // Never log private link contents or JSON parser errors containing them.
      Logger.error("Invalid desktop deep link");
    }
  },
);

/** Deliver a queued link without recording connection credentials in logs. */
function handleUrl(url: string) {
  const urlObj = new URL(url);

  if (urlObj.host === "connector") {
    Logger.info("Handling connector Deep Link");
    const encodedData = urlObj.searchParams.get("data");
    if (encodedData === null) {
      Logger.error("No data parameter found in the URL");
      return;
    }
    const connectionInfo = JSON.parse(encodedData);
    // Results for app-issued browser wallet requests are checked and
    // consumed here; they never reach the page.
    if (isBrowserWalletReturnFormat(connectionInfo)) {
      if (!browserWalletRequests.complete(connectionInfo)) {
        Logger.info("Ignored a browser wallet result with no matching request");
      }
      return;
    }
    mainWindow?.webContents.send("wallet-connection", connectionInfo);
  } else {
    const navigation = getConnectionDeepLinkNavigation(urlObj);
    if (navigation) {
      Logger.info("Handling navigation Deep Link", getNavigationLogUrl(url));
      mainWindow?.webContents.send("navigate", navigation);
    } else {
      Logger.info("Unknown Deep Link");
    }
  }
}

configureRendererHostResolution(app.commandLine);
const gotTheLock = app.requestSingleInstanceLock();

const shownNotifications = new Set<string>();

const getNotificationKey = (
  id: number,
  navigationContext?: NotificationNavigationContext
): string => {
  const targetAddress =
    typeof navigationContext?.targetAddress === "string"
      ? navigationContext.targetAddress.trim().toLowerCase()
      : "";
  return targetAddress ? `${targetAddress}:${id}` : `${id}`;
};

interface TailInstances {
  [filePath: string]: Tail;
}

const tails: TailInstances = {};

async function resolvePorts() {
  if (!IPFS_PORT) {
    IPFS_PORT = await getPort({
      random: true,
      port: 9255,
      portRange: [3000, 8000],
    });
    Logger.info("IPFS_PORT:", IPFS_PORT);
  }
  if (!IPFS_RPC_PORT) {
    IPFS_RPC_PORT = await getPort({
      random: true,
      port: 9256,
      portRange: [3000, 8000],
    });
    Logger.info("IPFS_RPC_PORT:", IPFS_RPC_PORT);
  }
  if (!IPFS_SWARM_PORT) {
    IPFS_SWARM_PORT = await getPort({
      random: true,
      port: 9257,
      portRange: [3000, 8000],
    });
    Logger.info("IPFS_SWARM_PORT:", IPFS_SWARM_PORT);
  }
}

function isWindows(): boolean {
  return platform() === "win32";
}

function isMac(): boolean {
  return platform() === "darwin";
}

if (!gotTheLock) {
  app.quit();
} else {
  function isClassicDeepLink(url: string): boolean {
    const scheme = getScheme();
    return (
      scheme !== "" &&
      url.slice(0, scheme.length + 3).toLowerCase() === `${scheme}://`
    );
  }

  /** Queue links during startup and reopen an initialized background window. */
  function receiveDeepLink(url?: string) {
    if (url) pendingDeepLinks.enqueue(url);
    if (!mainWindowStartupComplete) return;
    void restoreFromBackground()
      .then(() => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        pendingDeepLinks.flush();
      })
      .catch(() => {
        Logger.error("Could not reopen the main window for a deep link");
      });
  }

  app.on("second-instance", (_event, commandLine, _workingDirectory) => {
    receiveDeepLink(commandLine.find(isClassicDeepLink));
  });

  app.on("open-url", (event, url) => {
    if (!isClassicDeepLink(url)) return;
    event.preventDefault();
    receiveDeepLink(url);
  });

  // Windows and Linux pass the URL as a command-line argument on cold start.
  receiveDeepLink(process.argv.find(isClassicDeepLink));

  app.on("window-all-closed", () => {
    Logger.info("All windows closed");
  });

  app.on("before-quit", () => {
    Logger.info("Before quitting app");
    browserWalletRequests.cancelAll();
    privateKeyClipboard.clearAtQuit();
  });

  const menu = Menu.buildFromTemplate(menuTemplate);
  Menu.setApplicationMenu(menu);

  app.whenReady().then(async () => {
    if (isMac() && app.isPackaged && !pendingDeepLinks.hasPending) {
      try {
        const completeMove = await startClassicMacBundleMove(getEnvironment());
        if (completeMove) {
          // Keep private links in this process if one arrived during startup.
          const shouldMove = !pendingDeepLinks.hasPending;
          await completeMove(shouldMove);
          if (shouldMove && !pendingDeepLinks.hasPending) {
            app.exit(0);
            return;
          }
        }
      } catch (error) {
        Logger.warn("Could not start the Classic app bundle move", error);
      }
    }
    // The packaged manifest keeps the initial name 6529-core, which Electron
    // uses for userData and the instance lock. Keep the previous ready-time
    // name as well, so backends that use the runtime name still find their keys.
    app.setName("6529 Desktop");
    app.setAboutPanelOptions({ applicationName: classicDesktop.displayName });
    const scheme = getScheme();
    protocol.handle(scheme, (_request) => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
      return new Response("App focused");
    });

    if (!registerClassicDesktopProtocol(app, scheme, process.platform)) {
      Logger.warn("Unable to complete Classic protocol registration", scheme);
    }

    if (isMac() && isDev) {
      app.dock?.setIcon(path.join(__dirname, "assets", "icon.icns"));
    }

    initStore();
    try {
      PORT = await resolveRendererPort({
        remembered: getValue(RENDERER_PORT_STORE_KEY),
        listen: (port) =>
          prepareNext(port, (req, res) =>
            handleBrowserWalletEndpoint(req, res, {
              claim: (id) => browserWalletRequests.claim(id),
            }),
          ),
        remember: (port) => setValue(RENDERER_PORT_STORE_KEY, port),
      });
      Logger.info("PORT:", PORT);
    } catch (error) {
      Logger.error("Failed to start the Desktop renderer server", error);
      dialog.showErrorBox(
        `Unable to start ${classicDesktop.displayName}`,
        "The local Desktop interface could not start. Fully quit and reopen the app. If the problem continues, check the application logs.",
      );
      app.exit(1);
      return;
    }
    await resolvePorts();
    await initLogs();
    desktopProfiles = new DesktopProfileStorage({
      get: getValue,
      set: setValue,
      encrypt: (value) => {
        if (!safeStorage.isEncryptionAvailable()) {
          throw new Error("Native auth secure storage is unavailable");
        }
        return safeStorage.encryptString(value).toString("base64");
      },
      decrypt: (value) => safeStorage.decryptString(Buffer.from(value, "base64")),
      readLegacy: readLegacyDesktopProfiles,
      hasSession: (address) =>
        isStoredNativeRefreshToken(
          getValue(getNativeAuthRefreshTokenKey({ address, clientType: "desktop" })),
        ),
    });

    localIpfsPreferences = new LocalIpfsPreferences(
      getValue(LOCAL_IPFS_ENABLED_KEY),
      (enabled) => setValue(LOCAL_IPFS_ENABLED_KEY, enabled),
    );

    IPFS_SERVER = new IPFSServer(
      IPFS_PORT,
      IPFS_RPC_PORT,
      IPFS_SWARM_PORT,
      (status) => {
        if (
          mainWindow &&
          !mainWindow.isDestroyed() &&
          !mainWindow.webContents.isDestroyed()
        ) {
          mainWindow.webContents.send("ipfs-status-change", status);
        }
      },
      localIpfsPreferences.enabledAtStartup,
    );

    await createWindow();
    mainWindowStartupComplete = true;
    pendingDeepLinks.flush();

    app.on("activate", async () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        await restoreFromBackground();
      } else if (splash && !splash.isDestroyed()) {
        splash.focus();
      } else {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  });
}

async function sendSplashCardIfReady() {
  if (!splashCardData || !splash || splash.isDestroyed() || !splash.webContents)
    return;
  const splashWindow = splash;
  // splash.html reads the saved image's URL from preloadedImageDataUrl and
  // falls back to the card's own image.
  const payload: SplashCard & { preloadedImageDataUrl?: string } = {
    ...splashCardData,
    ...(savedSplashImage ? { preloadedImageDataUrl: savedSplashImage } : {}),
  };
  if (splash === splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.webContents.send("splash-card", payload);
  }
}

const SPLASH_LEFT_PANEL_RATIO = 0.4;
const SPLASH_FETCH_MAX_ATTEMPTS = 3;

async function fetchSplashCard(attempt = 1): Promise<SplashCard> {
  try {
    const runtimeConfig = getPublicRuntimeConfig();
    const res = await fetch(`${getApiEndpoint(runtimeConfig)}/desktop/splash`, {
      headers: getStagingApiHeaders(runtimeConfig),
    });
    if (!res.ok) throw new Error(`Splash API ${res.status}`);
    return await res.json();
  } catch (err) {
    if (attempt >= SPLASH_FETCH_MAX_ATTEMPTS) throw err;
    return fetchSplashCard(attempt + 1);
  }
}

function getRightPanelWidth(totalWidth: number): number {
  const leftWidth = Math.max(
    totalWidth * SPLASH_LEFT_PANEL_RATIO,
    SPLASH_LEFT_MIN_WIDTH_PX,
  );
  return totalWidth - leftWidth;
}

/** Show startup feedback immediately; artwork never gates either window. */
function createSplash() {
  const { width: screenWidth, height: screenHeight } =
    screen.getPrimaryDisplay().workAreaSize;
  let width =
    screenWidth >= SPLASH_MAX_WIDTH
      ? SPLASH_MAX_WIDTH
      : Math.max(
          SPLASH_MIN_WIDTH,
          Math.round(screenWidth * SPLASH_SCREEN_RATIO),
        );
  let height =
    screenHeight >= SPLASH_MAX_HEIGHT
      ? SPLASH_MAX_HEIGHT
      : Math.max(
          SPLASH_MIN_HEIGHT,
          Math.round(screenHeight * SPLASH_SCREEN_RATIO),
        );
  if (
    splashCardData?.width &&
    splashCardData?.height &&
    splashCardData.width > 0 &&
    splashCardData.height > 0
  ) {
    const cardAspect = splashCardData.width / splashCardData.height;
    const maxRightW = SPLASH_MAX_WIDTH * (1 - SPLASH_LEFT_PANEL_RATIO);
    let rightW = Math.min(maxRightW, SPLASH_MAX_HEIGHT * cardAspect);
    let rightH = rightW / cardAspect;
    if (rightH > SPLASH_MAX_HEIGHT) {
      rightH = SPLASH_MAX_HEIGHT;
      rightW = rightH * cardAspect;
    }
    rightW = Math.max(rightW, SPLASH_LEFT_MIN_WIDTH_PX);
    rightH = Math.max(rightH, SPLASH_MIN_HEIGHT);
    width = Math.ceil(rightW / (1 - SPLASH_LEFT_PANEL_RATIO));
    width = Math.max(SPLASH_MIN_WIDTH, Math.min(SPLASH_MAX_WIDTH, width));
    const actualRightW = getRightPanelWidth(width);
    height = Math.round(actualRightW / cardAspect);
    height = Math.max(SPLASH_MIN_HEIGHT, Math.min(SPLASH_MAX_HEIGHT, height));
  }
  splash = new BrowserWindow({
    width,
    height,
    frame: false,
    backgroundColor: "#000",
    transparent: false,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload-splash.js"),
      additionalArguments: [
        `--app-version=${app.getVersion()}`,
        `--has-saved-card=${splashCardData ? "true" : "false"}`,
        `--app-environment=${getEnvironment()}`,
        `--backend-target=${getBackendTarget()}`,
      ],
    },
  });
  const splashWindow = splash;
  const splashPath = path.join(__dirname, "assets", "splash.html");
  const splashURL = `file://${splashPath}`;
  splash.loadURL(splashURL);

  if (splashCardData) {
    fetchSplashCard()
      .then((data: SplashCard) => saveSplashCardAndImage(data))
      .catch(() => {});
  } else {
    fetchSplashCard()
      .then((data: SplashCard) => {
        splashCardData = data;
        sendSplashCardIfReady();
        return saveSplashCardAndImage(data);
      })
      .catch(() => {});
  }

  splash.webContents.once("did-finish-load", () => {
    if (splashWindow.isDestroyed()) return;
    splashWindow.webContents.send("update-message", latestSplashMessage);
    void sendSplashCardIfReady();
  });
}

function updateSplashMessage(newMessage: string) {
  latestSplashMessage = newMessage;
  if (splash && !splash.isDestroyed() && splash.webContents) {
    splash.webContents.send("update-message", newMessage);
  }
}

function appIconPath(): string {
  if (isWindows()) {
    return path.join(__dirname, "assets", "icon.ico");
  }
  if (isMac()) {
    return path.join(__dirname, "assets", "icon.icns");
  }
  return path.join(__dirname, "assets", "icon.png");
}

/**
 * Tray icons load through nativeImage, which reads ICO on Windows and PNG
 * everywhere, but not the macOS ICNS file the windows use.
 */
function trayIconPath(): string {
  return path.join(__dirname, "assets", isWindows() ? "icon.ico" : "icon.png");
}

let coreReady: Promise<void> | null = null;

/**
 * The database, its migrations and the process error handlers: once per run.
 * Reopening the window from background mode must not open a second database
 * connection or register the IPC handlers again.
 */
function initCoreOnce(): Promise<void> {
  coreReady ??= (async () => {
    updateSplashMessage("Initializing Database");
    await initDb();

    updateSplashMessage("Running Database Migrations");
    await runCoreMigrations(getDb());

    process.on("uncaughtException", (error) => {
      Logger.error("Uncaught Exception:", error);
    });

    process.on("unhandledRejection", (reason, promise) => {
      Logger.error("Unhandled Rejection at:", promise, "reason:", reason);
    });
  })();
  return coreReady;
}

// The background jobs start with the first window and keep running while the
// app is in the background; reopening the window does not restart them.
let scheduledTasksStarted = false;

let windowCreation: Promise<void> | null = null;

/**
 * Opens the main window, or joins the opening already under way: startup,
 * a second launch, the tray and the Dock can all ask at the same moment and
 * must get one window.
 */
function createWindow(): Promise<void> {
  windowCreation ??= openMainWindow().finally(() => {
    windowCreation = null;
  });
  return windowCreation;
}

/** Open the main window and start IPFS without blocking renderer loading. */
async function openMainWindow() {
  Logger.info("Creating window");
  if (mainWindow && !mainWindow.isDestroyed()) {
    Logger.info("Window already exists");
    return;
  }
  latestSplashMessage = "Loading";

  const iconPath = appIconPath();

  const savedCard = getValue(SPLASH_CARD_STORE_KEY);
  if (isValidSplashCard(savedCard)) {
    splashCardData = savedCard;
    savedSplashImage = savedSplashImageUrl(splashCardData);
  } else {
    splashCardData = null;
    savedSplashImage = null;
  }

  try {
    createSplash();
  } catch (error) {
    Logger.warn("Could not create startup splash", error);
  }

  await initCoreOnce();

  const windowState = getValue("window-state");

  updateSplashMessage("Creating main window");
  Logger.info("Creating main window");
  mainWindow = new BrowserWindow({
    x: windowState?.x ?? undefined,
    y: windowState?.y ?? undefined,
    width: windowState?.width ?? 500,
    height: windowState?.height ?? 500,
    title: classicDesktop.displayName,
    icon: iconPath,
    backgroundColor: "#222",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#000",
      symbolColor: "#fff",
      height: CORE_TITLEBAR_HEIGHT_PX,
    },
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, "preload.js"),
      spellcheck: true,
    },
    show: false,
  });

  updateSplashMessage("Loading main window");

  const rendererOrigin = `http://localhost:${PORT}`;

  observeLocalGatewayFrameFailures(
    mainWindow.webContents,
    rendererOrigin,
    IPFS_SERVER.getGatewayEndpoint(),
  );

  localShortcut.register("CommandOrControl+Shift+C", () => {
    mainWindow?.webContents.openDevTools();
  });

  localShortcut.register("CommandOrControl+F", () => {
    mainWindow?.webContents.send("open-search");
  });

  const openingWindow = mainWindow;
  let painted = false;
  let profilesReady = false;
  let revealed = false;
  const revealMainWindow = async () => {
    if (!painted || !profilesReady || revealed || openingWindow.isDestroyed()) {
      return;
    }
    revealed = true;
    Logger.info("Main window ready to show");
    // Scheduler setup must never hold back the ready main window.
    if (windowState) {
      openingWindow.setBounds(windowState);
    } else {
      openingWindow.maximize();
    }
    openingWindow.show();
    splash?.destroy();
    splash = null;
    // Reopened from background mode: the window is visible, so the tray
    // icon can go. It stays while the window loads, in case loading stalls.
    hideBackgroundTray();
    if (scheduledTasksStarted) {
      return;
    }
    scheduledTasksStarted = true;
    try {
      await createScheduledTasks();
    } catch (error) {
      // Let the next window (reopened from background mode) try again.
      scheduledTasksStarted = false;
      Logger.error("Could not initialize scheduled tasks", error);
    }
  };
  openingWindow.once("ready-to-show", () => {
    painted = true;
    void revealMainWindow();
  });
  profileReadinessCallbacks.set(openingWindow, () => {
    profilesReady = true;
    void revealMainWindow();
  });

  mainWindow.on("close", (e) => {
    Logger.info("Main window closing");
    if (isUpdateInitiatedQuit) {
      if (isDev) {
        app.relaunch();
        app.quit();
        Logger.info("Restarting app\n---------- End of Session ----------\n\n");
      }
      return;
    }
    if (isMainWindowCloseAuthorized) {
      return;
    }

    e.preventDefault();
    mainWindow?.focus();
    requestMainWindowCloseConfirmation();
  });

  initListeners(openingWindow, rendererOrigin);
  openingWindow.loadURL(rendererOrigin);

  // IPFS starts once the main window is loading and never holds it back;
  // if a step fails the app runs with IPFS marked unavailable.
  void IPFS_SERVER.start(PORT);
}

function initListeners(mw: BrowserWindow, rendererOrigin: string) {
  mw.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      navigationReadyWindows.delete(mw);
      walletPasswordNavigation++;
      walletSavePrompt?.abort();
      seedWalletSession.lock();
    }
  });
  // A page that showed a recovery phrase or private key cannot leave screen
  // capture blocked for the next page.
  mw.webContents.on("did-navigate", () => resetSecretWindowProtection());
  mw.webContents.on("render-process-gone", () => seedWalletSession.lock());
  mw.webContents.on("did-finish-load", () => pendingDeepLinks.flush());

  mw.webContents.setWindowOpenHandler(({ url }) => {
    if (isLocalIpfsApiUrl(url)) {
      Logger.info(
        "Redirecting IPFS window.open() into dedicated BrowserWindow:",
        url
      );
      openIpfsWindow(url);
      return { action: "deny" };
    }

    if (shouldOpenInExternalBrowser(rendererOrigin, url)) {
      Logger.info(
        "Opening external web URL in the default browser:",
        getNavigationLogUrl(url),
      );
      shell.openExternal(url).catch(() => {
        Logger.error("Failed to open external web URL:", getNavigationLogUrl(url));
      });
      return { action: "deny" };
    }

    return { action: "allow" };
  });

  const handleExternalNavigation = (
    event: ElectronEvent<{ url: string; isMainFrame: boolean }>
  ) => {
    if (!event.isMainFrame) return;
    const { url } = event;
    if (isLocalIpfsApiUrl(url)) {
      Logger.info(
        "Preventing main window IPFS navigation and opening dedicated BrowserWindow:",
        url
      );
      event.preventDefault();
      openIpfsWindow(url);
      return;
    }

    if (shouldOpenInExternalBrowser(rendererOrigin, url)) {
      Logger.info(
        "Preventing external main-window navigation and opening the default browser:",
        getNavigationLogUrl(url)
      );
      event.preventDefault();
      shell.openExternal(url).catch(() => {
        Logger.error("Failed to open external web URL:", getNavigationLogUrl(url));
      });
    }
  };
  mw.webContents.on("will-navigate", handleExternalNavigation);
  mw.webContents.on("will-redirect", handleExternalNavigation);

  mw.webContents.on("did-navigate", updateNavigationState);
  mw.webContents.on("did-navigate-in-page", updateNavigationState);
  mw.webContents.on(
    "did-fail-load",
    (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      Logger.error(
        `Failed to load URL: ${getNavigationLogUrl(validatedURL)}, Error Code: ${errorCode}, Description: ${errorDescription}`,
      );
      // Make Chromium's navigation error visible rather than stranding the
      // user behind a splash. Aborted/subframe loads are not startup failure.
      if (isMainFrame && errorCode !== -3) profileReadinessCallbacks.get(mw)?.();
    },
  );
}

async function createScheduledTasks() {
  await stopSchedulers(scheduledWorkers);
  rpcProviders = await getRpcProviders();
  const rpcProvider = rpcProviders.find((provider) => provider.active);
  const [pendingTransactionReconciliation, incompleteTdhRun] =
    await Promise.all([
      getTransactionReconciliationState(getDb().manager),
      getTdhRunIncomplete(getDb().manager),
    ]);
  let consolidationSettingsRequest: ConsolidationSettingsRequest | undefined;
  try {
    const config = getPublicRuntimeConfig();
    const backendRequest = {
      url: `${getApiEndpoint(config)}/api/settings`,
      headers: getStagingApiHeaders(config),
    };
    // Preserve the backend request so the worker can report chain config errors.
    try {
      consolidationSettingsRequest = {
        ...backendRequest,
        chain: getChainTdhSource(config),
      };
    } catch (error) {
      const chainConfigurationError =
        error instanceof Error
          ? error.message
          : "Invalid 6529 chain TDH settings";
      Logger.error(`TDH chain configuration: ${chainConfigurationError}`);
      consolidationSettingsRequest = { ...backendRequest, chainConfigurationError };
    }
  } catch {
    Logger.error(
      "Consolidation settings request is unavailable; TDH will wait for backend configuration",
    );
  }
  scheduledWorkers = startSchedulers(
    rpcProvider?.url ?? null,
    getLogDirectory(),
    postWorkerUpdate,
    pendingTransactionReconciliation,
    incompleteTdhRun,
    consolidationSettingsRequest,
  );
}

protocol.registerSchemesAsPrivileged([
  { scheme: getScheme(), privileges: { secure: true, standard: true } },
]);

ipcMain.on(ADD_SEED_WALLET, (event, args) => {
  const name = args[0];
  const pass = args[1];
  Logger.info(`Creating seed wallet: ${name}`);
  addSeedWallet(name, pass)
    .then((data) => {
      event.returnValue = {
        error: false,
        data,
      };
      Logger.info(`Seed wallet created: ${name}`);
      mainWindow?.webContents.send("seed-wallets-change");
    })
    .catch((error) => {
      Logger.error(`Error creating seed wallet: ${error}`);
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(IMPORT_SEED_WALLET, (event, args) => {
  const name = args[0];
  const pass = args[1];
  const address = args[2];
  const mnemonic = args[3];
  const privateKey = args[4];
  Logger.info(`Importing seed wallet: ${name}`);
  importSeedWallet(name, pass, address, mnemonic, privateKey)
    .then(() => {
      seedWalletSession.invalidateWallet(address);
      mainWindow?.webContents.send("seed-wallet-lock-changed", address);
      event.returnValue = {
        error: false,
      };
      Logger.info(`Seed wallet imported: ${name}`);
      mainWindow?.webContents.send("seed-wallets-change");
    })
    .catch((error) => {
      Logger.error(`Error importing seed wallet: ${error}`);
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(GET_SEED_WALLETS, (event) => {
  getSeedWallets()
    .then((data) => {
      event.returnValue = {
        error: false,
        data,
      };
    })
    .catch((error) => {
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(GET_SEED_WALLET, (event, args) => {
  const address = args[0];
  Logger.info(`Retrieving seed wallet: ${address}`);
  getSeedWallet(address)
    .then((data) => {
      Logger.info(`Seed wallet retrieved: ${address}`);
      event.returnValue = {
        error: false,
        data,
      };
    })
    .catch((error) => {
      Logger.error(`Error retrieving seed wallet: ${error}`);
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(DELETE_SEED_WALLET, (event, args) => {
  const address = args[0];
  Logger.info(`Deleting seed wallet: ${address}`);
  walletKeychain.deleteWallet(address, deleteSeedWallet)
    .then((result) => {
      if (!result.ok) {
        event.returnValue = { error: true, code: result.code };
        return;
      }
      seedWalletSession.invalidateWallet(address);
      mainWindow?.webContents.send("seed-wallet-lock-changed", address);
      event.returnValue = {
        error: false,
      };
      Logger.info(`Seed wallet deleted: ${address}`);
      mainWindow?.webContents.send("seed-wallets-change");
    })
    .catch((error) => {
      Logger.error(`Error deleting seed wallet: ${error}`);
      event.returnValue = {
        error: true,
      };
    });
});

ipcMain.on("open-external", (event, url) => {
  event.preventDefault();
  Logger.info("Opening external URL:", getNavigationLogUrl(url));
  if (isLocalIpfsApiUrl(url)) {
    openIpfsWindow(url);
  } else {
    shell.openExternal(url);
  }
});

const browserLaunchDeps: BrowserLaunchDeps = {
  openWithApp: (url, name) => open(url, { app: { name: name as string | string[] } }),
  openDefault: (url) => shell.openExternal(url),
  // Launcher errors may embed the full command, including private setup URLs.
  log: (message, detail) =>
    Logger.error(message, detail instanceof Error ? detail.name : undefined),
  platform: process.platform,
};

ipcMain.on("open-external-chrome", (event, url) => {
  event.preventDefault();
  Logger.info("Opening external URL in Chrome:", getNavigationLogUrl(url));
  openInBrowser(url, apps.chrome, "Chrome", browserLaunchDeps);
});

ipcMain.on("open-external-firefox", (event, url) => {
  event.preventDefault();
  Logger.info("Opening external URL in Firefox:", getNavigationLogUrl(url));
  openInBrowser(url, apps.firefox, "Firefox", browserLaunchDeps);
});

ipcMain.on("open-external-brave", (event, url) => {
  event.preventDefault();
  Logger.info("Opening external URL in Brave:", getNavigationLogUrl(url));
  // apps.brave names Brave per platform; "Brave Browser" is its macOS name only.
  openInBrowser(url, apps.brave, "Brave", browserLaunchDeps);
});

const BROWSER_WALLET_LAUNCHERS = {
  chrome: { app: apps.chrome, name: "Chrome" },
  firefox: { app: apps.firefox, name: "Firefox" },
  brave: { app: apps.brave, name: "Brave" },
} as const;

/**
 * Issues a browser wallet request for the app window, opens the browser
 * connector page for it and resolves with the checked result. The page
 * reads the request by its one-time id from this app's server.
 */
ipcMain.handle("browser-wallet:request", async (event, input: unknown) => {
  if (!isMainRenderer(event) || !input || typeof input !== "object") {
    return { ok: false, code: "invalid", message: "The wallet request is malformed." };
  }
  const { browser, ...request } = input as Record<string, unknown>;
  const launcher =
    typeof browser === "string" && Object.prototype.hasOwnProperty.call(BROWSER_WALLET_LAUNCHERS, browser)
      ? BROWSER_WALLET_LAUNCHERS[browser as keyof typeof BROWSER_WALLET_LAUNCHERS]
      : null;
  if (!launcher || !PORT) {
    return { ok: false, code: "invalid", message: "The wallet request is malformed." };
  }
  const created = browserWalletRequests.create(request);
  if (!created.ok) return created;
  const url = `http://localhost:${PORT}/browser-connector?${new URLSearchParams({
    task: "provider",
    scheme: getScheme(),
  }).toString()}#request=${created.id}`;
  Logger.info(`Opening a browser wallet request in ${launcher.name}`);
  openInBrowser(url, launcher.app, launcher.name, browserLaunchDeps);
  return created.done;
});

ipcMain.on("open-logs", (_event, name: string, logFile: string) => {
  let logsWindow = logWindowsMap.get(logFile);
  if (!logsWindow || logsWindow.isDestroyed()) {
    const { width, height } = screen.getPrimaryDisplay().workAreaSize;
    logsWindow = new BrowserWindow({
      width: width * 0.7,
      height: height * 0.7,
      x: width * 0.15,
      y: height * 0.15,
      title: name,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        preload: path.join(__dirname, "preload.js"),
        spellcheck: true,
      },
    });
    logsWindow.on("closed", () => {
      closeLogs(logFile);
      logWindowsMap.delete(logFile);
    });
    openLogs(logsWindow, name, logFile, path.join(__dirname, "assets", "logs.html"));
  } else {
    logsWindow.focus();
  }
});

ipcMain.on("show-file", (event, filePath: string) => {
  event.preventDefault();
  Logger.info("Opening file:", filePath);
  if (fs.existsSync(filePath)) {
    shell.showItemInFolder(filePath);
  } else {
    Logger.error(`Showing file failed: ${filePath}`);
  }
});

ipcMain.on("extract-crash-report", (event, fileName) => {
  event.preventDefault();
  extractCrashReport(fileName);
});

function runInBackground(): void {
  Logger.info("Running in background");

  if (mainWindow) {
    for (const logFile of logWindowsMap.keys()) {
      closeLogs(logFile);
      logWindowsMap.delete(logFile);
    }
    for (const k of Object.keys(tails)) {
      tails[k].unwatch();
      delete tails[k];
    }

    // No window stays open in the background: the tray icon (and on macOS
    // the Dock, or a second launch anywhere) reopens the app. Without a tray
    // icon the window only minimizes, so the app is never left unreachable.
    try {
      showBackgroundTray(trayIconPath(), {
        open: () => void restoreFromBackground(),
        quit: () => void requestApplicationQuit(),
      });
    } catch (error) {
      Logger.error("Could not show the tray icon; minimizing instead", error);
      mainWindow.minimize();
      return;
    }

    destroyMainWindow();
  }
}

/**
 * Reopens the main window from background mode. The tray icon goes once the
 * new window is shown (in openMainWindow), so the app can still be reopened
 * or quit if the window fails to load.
 */
function restoreFromBackground(): Promise<void> {
  Logger.info("Restoring from background");
  return createWindow();
}

function destroyMainWindow(): void {
  const windowToDestroy = mainWindow;
  if (!windowToDestroy) {
    return;
  }

  isMainWindowCloseAuthorized = true;
  try {
    seedWalletSession.lock();
    browserWalletRequests.cancelAll();
    windowToDestroy.webContents.removeAllListeners();
    windowToDestroy.destroy();
    if (mainWindow === windowToDestroy) {
      mainWindow = null;
    }
  } finally {
    isMainWindowCloseAuthorized = false;
  }
}

function requestApplicationQuit(options: { restart?: boolean } = {}): Promise<void> {
  if (quitApplicationPromise) return quitApplicationPromise;
  // Electron preserves this executable and its arguments (including an isolated
  // user-data-dir). Schedule once, before teardown, so failure leaves the UI open.
  if (options.restart) app.relaunch();
  quitApplicationPromise = quitApplication();
  return quitApplicationPromise;
}

async function quitApplication(): Promise<void> {
  hideBackgroundTray();
  if (mainWindow) {
    try {
      const bounds = mainWindow.getBounds();
      setValue("window-state", {
        x: bounds.x,
        y: bounds.y,
        width: bounds.width,
        height: bounds.height,
        isMaximized: mainWindow.isMaximized(),
      });
    } catch (error) {
      Logger.error("Failed to save window state while quitting", error);
    }
  }

  destroyMainWindow();
  try {
    const [schedulersResult, ipfsResult] = await Promise.allSettled([
      runShutdownStepWithTimeout("Stopping scheduled workers", () =>
        stopSchedulers(scheduledWorkers),
      ),
      runShutdownStepWithTimeout("Stopping IPFS", () => IPFS_SERVER.shutdown()),
    ]);
    if (schedulersResult.status === "rejected") {
      Logger.error(
        "Failed to stop schedulers while quitting",
        schedulersResult.reason,
      );
    }
    if (ipfsResult.status === "rejected") {
      Logger.error("Failed to stop IPFS while quitting", ipfsResult.reason);
    }
  } finally {
    Logger.info("Quitting app\n---------- End of Session ----------\n\n");
    app.quit();
  }
}

function requestMainWindowCloseConfirmation(): void {
  if (!mainWindow || closeConfirmationPromise) {
    return;
  }

  const ownerWindow = mainWindow;
  closeConfirmationPromise = (async () => {
    const result = await dialog.showMessageBox(
      ownerWindow,
      APP_CLOSE_DIALOG_OPTIONS,
    );

    if (mainWindow !== ownerWindow) {
      return;
    }

    const action = getAppCloseAction(result.response);
    if (action === "quit") {
      await requestApplicationQuit();
      return;
    }
    if (action === "run-background") {
      runInBackground();
    }
  })()
    .catch((error: unknown) => {
      Logger.error("Failed to show close confirmation", error);
    })
    .finally(() => {
      closeConfirmationPromise = null;
    });
}

function updateNavigationState() {
  const navState = {
    canGoBack: mainWindow?.webContents.navigationHistory.canGoBack(),
    canGoForward: mainWindow?.webContents.navigationHistory.canGoForward(),
  };
  mainWindow?.webContents.send("nav-state-change", navState);
}

function postWorkerUpdate(
  namespace: string,
  status: ScheduledWorkerStatus,
  message: string,
  action?: string,
  statusPercentage?: number,
) {
  if (!mainWindow?.isDestroyed()) {
    mainWindow?.webContents?.send(
      "worker-update",
      namespace,
      status,
      message,
      action,
      statusPercentage,
    );
  }
}

ipcMain.on("nav-back", () => {
  if (mainWindow?.webContents.navigationHistory.canGoBack()) {
    mainWindow.webContents.navigationHistory.goBack();
  }
});

ipcMain.on("nav-forward", () => {
  if (mainWindow?.webContents.navigationHistory.canGoForward()) {
    mainWindow.webContents.navigationHistory.goForward();
  }
});

ipcMain.handle("get-nav-state", () => {
  return {
    canGoBack: mainWindow?.webContents.navigationHistory.canGoBack(),
    canGoForward: mainWindow?.webContents.navigationHistory.canGoForward(),
  };
});

ipcMain.handle("get-info", () => {
  // Report IPFS ports only while the daemon is ready, so the renderer does
  // not point media at a gateway that is still starting or has stopped.
  const ipfsStatus = IPFS_SERVER?.getStatus() ?? "unavailable";
  const ipfsAvailable = ipfsStatus === "ready";
  const info = getInfo();
  return {
    ...info,
    supportsInAppUpdates: supportsInAppUpdates(info.environment),
    port: PORT,
    ipfsStatus,
    ipfsPort: ipfsAvailable ? IPFS_PORT : null,
    ipfsRpcPort: ipfsAvailable ? IPFS_RPC_PORT : null,
    ipfsSwarmPort: ipfsAvailable ? IPFS_SWARM_PORT : null,
  };
});

ipcMain.handle("get-ipfs-info", () => {
  // Return the live snapshot immediately. Status events refresh the renderer
  // when IPFS becomes ready; media uses the remote resolver in the meantime.
  const status = IPFS_SERVER.getStatus();
  if (status !== "ready") {
    return { status };
  }
  return {
    status,
    apiEndpoint: IPFS_SERVER.getApiEndpoint(),
    gatewayEndpoint: IPFS_SERVER.getGatewayEndpoint(),
    mfsPath: IPFS_SERVER.getMfsPath(),
  };
});

ipcMain.handle("sanitize-profile-picture", (event, bytes: unknown) => {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame ||
    new URL(event.senderFrame.url).origin !== `http://localhost:${PORT}`
  ) {
    throw new Error(
      "Profile picture upload is only available from the main app window",
    );
  }
  return sanitizeProfilePicture(bytes);
});

// Persist only the next-launch preference. Never restart or stop a live node.
ipcMain.handle("get-local-ipfs-preferences", () =>
  localIpfsPreferences.getSnapshot(),
);
ipcMain.handle("set-local-ipfs-enabled", (_event, enabled: unknown) =>
  localIpfsPreferences.setEnabled(enabled),
);
ipcMain.handle("restart-for-local-ipfs", (event) => {
  if (
    !mainWindow ||
    event.sender !== mainWindow.webContents ||
    event.senderFrame !== mainWindow.webContents.mainFrame
  ) {
    throw new Error("IPFS restart is only available from the main app window");
  }
  if (!localIpfsPreferences.getSnapshot().restartRequired) {
    throw new Error("No local IPFS preference change requires a restart");
  }
  // Direct user-requested restart: bypass the window-close/background chooser.
  return requestApplicationQuit({ restart: true });
});

ipcMain.handle("get-main-worker", () => {
  const mainTask = {
    namespace: "6529 Desktop",
    display: classicDesktop.displayName,
    logFile: getMainLogsPath(),
    cronExpression: null,
  };
  return {
    homeDir: getHomeDir(),
    mainTask,
  };
});

ipcMain.handle("get-scheduled-workers", () => {
  const tasks: any[] = [];
  scheduledWorkers.forEach((worker) => {
    const task: any = {
      namespace: worker.getNamespace(),
      display: worker.getDisplay(),
      logFile: worker.getLogFilePath(),
      cronExpression: worker.getCronExpression(),
      status: worker.getStatus(),
      description: worker.getDescription(),
      resetable: worker instanceof ResettableScheduledWorker,
    };
    tasks.push(task);
  });
  return {
    homeDir: getHomeDir(),
    rpcProviders,
    tasks,
  };
});

ipcMain.handle("get-crash-reports", () => {
  return getCrashReportsList();
});

ipcMain.handle("store:get", (_event, key) => {
  return getValue(key);
});

ipcMain.handle("store:set", (_event, key, value) => {
  setValue(key, value);
  if (key === SEED_WALLET_CONNECTION_STORE) seedWalletSession.connectionChanged();
});

ipcMain.handle("store:remove", (_event, key) => {
  removeValue(key);
  if (key === SEED_WALLET_CONNECTION_STORE) seedWalletSession.connectionChanged();
});

ipcMain.handle("native-auth:is-available", () => {
  return safeStorage.isEncryptionAvailable();
});

/** Restrict privileged desktop calls to the owned main frame at the bound origin. */
function isMainRenderer(event: IpcMainInvokeEvent | IpcMainEvent): boolean {
  return Boolean(
    mainWindow &&
      !mainWindow.isDestroyed() &&
      event.senderFrame &&
      event.sender === mainWindow.webContents &&
      event.senderFrame === mainWindow.webContents.mainFrame &&
      new URL(event.senderFrame.url).origin === `http://localhost:${PORT}`
  );
}

let nativeWalletKeychain: MacWalletKeychainNative | null = null;
if (process.platform === "darwin") {
  try {
    nativeWalletKeychain = createRequire(__filename)(
      path.join(__dirname, "assets", "native", "macos-wallet-keychain.node"),
    ) as MacWalletKeychainNative;
  } catch {
    Logger.warn("macOS wallet Keychain bridge is unavailable");
  }
}

let walletPasswordNavigation = 0;
let walletSavePrompt: AbortController | null = null;
let walletAuthenticationSignal: AbortSignal | undefined;
const walletKeychain = new WalletKeychain(
  nativeWalletKeychain,
  path.resolve(app.getPath("userData")),
  async (address, password) => {
    const wallet = await getSeedWallet(address);
    if (!wallet) return false;
    try {
      const decrypted = await decryptData(
        wallet.address,
        wallet.address_hashed,
        password,
      );
      return decrypted.toLowerCase() === wallet.address.toLowerCase();
    } catch {
      return false;
    }
  },
);

const seedWalletSession = new SeedWalletSession(
  getSeedWallet,
  (address) => walletKeychain.request(address),
  () => getValue(SEED_WALLET_CONNECTION_STORE),
  (requestId) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("seed-connector-settled", requestId);
    }
  },
);

function requireWalletPasswordRenderer(event: IpcMainInvokeEvent): void {
  if (!isMainRenderer(event)) {
    throw new Error("Wallet password request is not allowed");
  }
}

ipcMain.handle("wallet-passwords:is-available", (event) => {
  requireWalletPasswordRenderer(event);
  return walletKeychain.isAvailable();
});

ipcMain.handle("wallet-passwords:generate", (event) => {
  requireWalletPasswordRenderer(event);
  return walletKeychain.generate();
});

ipcMain.handle("wallet-passwords:prepare-unlock", (event, address: unknown, attempt: unknown) => {
  requireWalletPasswordRenderer(event);
  const owner = mainWindow;
  const navigation = walletPasswordNavigation;
  const isCurrent = () =>
    Boolean(owner?.isVisible()) &&
    navigation === walletPasswordNavigation && isMainRenderer(event);
  return seedWalletSession.prepareSavedUnlock(address, attempt, async (signal) => {
    if (!isCurrent()) return { ok: false, code: "unavailable" };
    if (walletSavePrompt) return { ok: false, code: "busy" };
    walletAuthenticationSignal = signal;
    try {
      if (!(await walletKeychain.hasSavedPassword(address))) {
        return { ok: false, code: "not-saved" };
      }
      if (!isCurrent() || signal.aborted || !(await walletKeychain.authenticate(signal))) {
        return { ok: false, code: "cancelled" };
      }
      return { ok: true, value: null };
    } finally {
      if (walletAuthenticationSignal === signal) walletAuthenticationSignal = undefined;
    }
  }, isCurrent);
});

ipcMain.handle("wallet-passwords:cancel-unlock", (event, attempt: unknown) => {
  requireWalletPasswordRenderer(event);
  seedWalletSession.cancelSavedUnlock(attempt);
});

ipcMain.handle("wallet-passwords:unlock", (event, address: unknown, password: unknown, attempt: unknown) => {
  requireWalletPasswordRenderer(event);
  const navigation = walletPasswordNavigation;
  return seedWalletSession.unlock(
    address,
    password,
    () => navigation === walletPasswordNavigation && isMainRenderer(event),
    attempt,
  );
});

ipcMain.handle("wallet-passwords:lock", (event) => {
  requireWalletPasswordRenderer(event);
  walletSavePrompt?.abort();
  seedWalletSession.lock();
});

ipcMain.handle("wallet-passwords:recover", async (event, address: unknown, field: unknown, password: unknown) => {
  requireWalletPasswordRenderer(event);
  const owner = mainWindow;
  if (!owner || !owner.isVisible() || walletSavePrompt || walletAuthenticationSignal) {
    return { ok: false, code: "busy" };
  }
  if (
    typeof address !== "string" ||
    !isAddress(address) ||
    (field !== "mnemonic" && field !== "privateKey" && field !== "both")
  ) {
    return { ok: false, code: "failed" };
  }
  const displayAddress = getAddress(address);
  const navigation = walletPasswordNavigation;
  const controller = new AbortController();
  walletSavePrompt = controller;
  const isCurrent = () => !controller.signal.aborted &&
    navigation === walletPasswordNavigation && isMainRenderer(event);
  try {
    const result = await seedWalletSession.recover(address, field, password, async () => {
      if (!isCurrent()) return false;
      const { response } = await dialog.showMessageBox(owner, {
        type: "warning",
        message: "Show this wallet’s recovery information?",
        detail: `Wallet address: ${displayAddress}\nAnyone with this information can control the wallet.`,
        buttons: ["Cancel", "Continue"],
        defaultId: 0,
        cancelId: 0,
        signal: controller.signal,
      });
      return response === 1 && isCurrent();
    });
    return isCurrent() ? result : { ok: false, code: "unavailable" };
  } finally {
    walletSavePrompt = null;
  }
});

/** Where the Save dialog starts: Documents, else Downloads, else home. */
function keystoreSaveFolder(): string {
  for (const name of ["documents", "downloads", "home"] as const) {
    try {
      return app.getPath(name);
    } catch {
      // Try the next folder.
    }
  }
  return "";
}

// Exporting a seed wallet as an encrypted keystore file (D256). The private
// key is decrypted, encrypted and written here; the renderer gets the file
// name back. Nothing on this path is logged.
ipcMain.handle(
  "wallet-passwords:export-keystore",
  async (
    event,
    address: unknown,
    walletPassword: unknown,
    filePassword: unknown,
    confirmation: unknown,
  ) => {
    requireWalletPasswordRenderer(event);
    const owner = mainWindow;
    if (!owner || !owner.isVisible() || walletSavePrompt || walletAuthenticationSignal) {
      return { ok: false, code: "busy" };
    }
    if (typeof address !== "string" || !isAddress(address)) {
      return { ok: false, code: "failed" };
    }
    const displayAddress = getAddress(address);
    const navigation = walletPasswordNavigation;
    const controller = new AbortController();
    walletSavePrompt = controller;
    const isCurrent = () =>
      !controller.signal.aborted &&
      navigation === walletPasswordNavigation &&
      isMainRenderer(event) &&
      !owner.isDestroyed();
    try {
      return await exportSeedWalletKeystore(address, filePassword, confirmation, {
        recoverPrivateKey: (approve) =>
          seedWalletSession.recover(address, "privateKey", walletPassword, approve),
        confirm: async () => {
          const { response } = await dialog.showMessageBox(owner, {
            type: "warning",
            message: "Save an encrypted copy of this wallet’s private key?",
            detail:
              `Wallet address: ${displayAddress}

` +
              "Anyone who has this file and its password can take everything in this wallet. " +
              "Keep the file and its password in different places. " +
              "6529 never asks for them. Import the file only into a wallet app you installed yourself.",
            buttons: ["Cancel", "Choose Where to Save"],
            defaultId: 0,
            cancelId: 0,
            signal: controller.signal,
          });
          return response === 1 && isCurrent();
        },
        chooseFile: async (defaultName) => {
          const folder = keystoreSaveFolder();
          const result = await dialog.showSaveDialog(owner, {
            title: "Save Encrypted Wallet File",
            defaultPath: folder ? path.join(folder, defaultName) : defaultName,
            buttonLabel: "Save",
            filters: [{ name: "Wallet keystore file", extensions: ["json"] }],
            properties: ["showOverwriteConfirmation", "createDirectory"],
          });
          return result.canceled || !result.filePath ? null : result.filePath;
        },
        isCurrent,
        now: () => new Date(),
      });
    } finally {
      if (walletSavePrompt === controller) walletSavePrompt = null;
    }
  },
);

// A private key the user chose to copy leaves the clipboard after a minute,
// or at quit, if it is still there.
const privateKeyClipboard = createPrivateKeyClipboard(
  clipboard,
  PRIVATE_KEY_CLIPBOARD_CLEAR_MS,
);

ipcMain.handle("wallet-passwords:copy-private-key", (event, privateKey: unknown) => {
  requireWalletPasswordRenderer(event);
  return privateKeyClipboard.copy(privateKey);
});

// While a recovery phrase or private key is on screen the window asks the
// system to keep it out of screenshots, recordings and screen sharing
// (Windows and macOS; Linux ignores it).
let secretViews = 0;
function applySecretWindowProtection(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  try {
    mainWindow.setContentProtection(secretViews > 0);
  } catch {
    // Not supported on this system (Linux); nothing else to do.
  }
}
function resetSecretWindowProtection(): void {
  if (secretViews === 0) return;
  secretViews = 0;
  applySecretWindowProtection();
}

ipcMain.handle("wallet-passwords:protect-window", (event, protect: unknown) => {
  requireWalletPasswordRenderer(event);
  if (typeof protect !== "boolean") return;
  secretViews = Math.max(0, secretViews + (protect ? 1 : -1));
  applySecretWindowProtection();
});

ipcMain.handle("wallet-passwords:has-saved", (event, address: unknown) => {
  requireWalletPasswordRenderer(event);
  return walletKeychain.hasSavedPassword(address);
});

function walletSaveConfirmation(event: IpcMainInvokeEvent, settingUp = false) {
  const owner = mainWindow;
  const navigation = walletPasswordNavigation;
  const isCurrent = () => navigation === walletPasswordNavigation && isMainRenderer(event);
  const confirm = async () => {
    if (!owner?.isVisible() || !isCurrent()) return "cancelled" as const;
    // The owner can display one native sheet at a time.
    if (walletSavePrompt || walletAuthenticationSignal) return "busy" as const;
    const controller = new AbortController();
    walletSavePrompt = controller;
    try {
      const { response } = await dialog.showMessageBox(owner, {
        type: "question",
        message: "Save this wallet password on this Mac?",
        detail: "The password stays in this Mac’s Keychain. You can remove it in the wallet’s settings.",
        buttons: ["Save Password", settingUp ? "Cancel" : "Not Now"],
        defaultId: 0,
        cancelId: 1,
        signal: controller.signal,
      });
      if (controller.signal.aborted || !isCurrent()) return "cancelled" as const;
      return response === 0 ? ("save" as const) : ("skip" as const);
    } finally {
      walletSavePrompt = null;
    }
  };
  return { confirm, isCurrent };
}

ipcMain.handle(
  "wallet-passwords:offer-save",
  (event, address: unknown, password: unknown) => {
    requireWalletPasswordRenderer(event);
    return walletKeychain.offerSave(address, password, walletSaveConfirmation(event).confirm);
  },
);

ipcMain.handle(
  "wallet-passwords:setup-with-keychain",
  async (event, name: unknown, password: unknown, source: unknown): Promise<WalletPasswordResult<null>> => {
    requireWalletPasswordRenderer(event);
    if (!walletKeychain.isAvailable()) return { ok: false, code: "unavailable" };
    if (
      typeof name !== "string" || !/^[a-zA-Z0-9 ]+$/.test(name) ||
      typeof password !== "string" || password.length < 6 || password.length > 4096 ||
      /\s/.test(password)
    ) return { ok: false, code: "wallet-setup-failed" };

    const { confirm, isCurrent } = walletSaveConfirmation(event, true);
    try {
      let imported: SeedWalletImport | undefined;
      if (source !== undefined) {
        if (!source || typeof source !== "object") return { ok: false, code: "wallet-setup-failed" };
        const { address, mnemonic, privateKey } = source as Record<string, unknown>;
        if (
          typeof address !== "string" || !isAddress(address) ||
          typeof mnemonic !== "string" || typeof privateKey !== "string" ||
          computeAddress(privateKey) !== getAddress(address)
        ) return { ok: false, code: "wallet-setup-failed" };
        imported = { address: getAddress(address), mnemonic, privateKey };
        if (await getSeedWallet(imported.address)) return { ok: false, code: "wallet-setup-failed" };
      }

      const wallet = await prepareSeedWallet(name, password, imported);
      const result = await walletKeychain.saveForSetup(wallet.address, password, confirm, async () => {
        if (!isCurrent()) throw new Error("Wallet setup was cancelled");
        await insertSeedWallet(wallet);
      });
      if (result.ok && mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("seed-wallets-change");
      }
      return result;
    } catch {
      return { ok: false, code: "wallet-setup-failed" };
    }
  },
);

ipcMain.handle("wallet-passwords:forget", async (event, address: unknown) => {
  requireWalletPasswordRenderer(event);
  const result = await walletKeychain.forget(address);
  if (result.ok) seedWalletSession.invalidateSavedUnlock(address);
  return result;
});

const DESKTOP_VALIDATOR_VISIBLE_KEY = "desktop-validator-visible";

ipcMain.handle("desktop-validator:get-visible", (event) => {
  if (!isMainRenderer(event)) {
    throw new Error("Validator preferences are only available in the main window");
  }
  return getValue(DESKTOP_VALIDATOR_VISIBLE_KEY) !== false;
});

ipcMain.handle("desktop-validator:set-visible", (event, visible: unknown) => {
  if (!isMainRenderer(event) || typeof visible !== "boolean") {
    throw new Error("Invalid Validator preference change");
  }
  setValue(DESKTOP_VALIDATOR_VISIBLE_KEY, visible);
  return visible;
});

ipcMain.handle("desktop-validator:status", (event) => {
  if (!isMainRenderer(event)) {
    throw new Error("Validator status is only available in the main window");
  }
  return getDesktopValidatorStatus();
});

ipcMain.handle("desktop-validator:is-installed", (event) => {
  if (!isMainRenderer(event)) {
    throw new Error("Validator installation is only available in the main window");
  }
  return isDesktopValidatorInstalled();
});

ipcMain.handle("desktop-validator:open", (event) => {
  if (!isMainRenderer(event)) {
    throw new Error("Validator can only be opened from the main window");
  }
  return openDesktopValidator(shell);
});

function desktopProfileBackend(event: IpcMainInvokeEvent): string {
  if (!isMainRenderer(event)) {
    throw new Error("Desktop profile storage is unavailable to this frame");
  }
  return getApiEndpoint(getPublicRuntimeConfig());
}

// Only the owned renderer's main frame may release queued setup links.
ipcMain.handle("navigation-ready", (event) => {
  desktopProfileBackend(event);
  if (mainWindow) navigationReadyWindows.add(mainWindow);
  pendingDeepLinks.flush();
});

ipcMain.handle("native-auth:restore-profiles", (event, state: unknown) => {
  const backend = desktopProfileBackend(event);
  return desktopProfiles.restore(backend, state);
});
ipcMain.handle("native-auth:profiles-ready", (event) => {
  desktopProfileBackend(event);
  if (mainWindow) profileReadinessCallbacks.get(mainWindow)?.();
});
ipcMain.handle("native-auth:restart-profile-restore", (event) => {
  const backend = desktopProfileBackend(event);
  if (!desktopProfiles.hasRestoreFailure(backend)) {
    throw new Error("No Desktop profile restore failure requires a restart");
  }
  // Chromium's synchronous macOS Safe Storage can cache a failed key lookup
  // for the life of the process. A new renderer alone cannot retry it.
  return requestApplicationQuit({ restart: true });
});
ipcMain.handle("native-auth:save-profiles", (event, state: unknown) =>
  desktopProfiles.save(desktopProfileBackend(event), state),
);

ipcMain.handle("native-auth:remove-refresh-token", (_event, request: unknown) => {
  if (!isNativeRemoveRefreshTokenRequest(request)) {
    throw new Error("Invalid native refresh token removal request");
  }
  removeNativeRefreshTokenForRequest(request);
});

ipcMain.handle("native-auth:session-login", (_event, request: unknown) => {
  if (!isNativeSessionLoginRequest(request)) {
    throw new Error("Invalid native session login request");
  }
  return nativeSessionLogin(request);
});

ipcMain.handle("native-auth:session-refresh", (_event, request: unknown) => {
  if (!isNativeSessionRefreshRequest(request)) {
    throw new Error("Invalid native session refresh request");
  }
  return serializeNativeAuthResult(() => nativeSessionRefresh(request));
});

ipcMain.handle("native-auth:connection-share", (_event, request: unknown) => {
  if (!isNativeConnectionShareRequest(request)) {
    throw new Error("Invalid native connection share request");
  }
  return nativeCreateConnectionShare(request);
});

ipcMain.handle(
  "native-auth:connection-share:legacy-desktop",
  (_event, request: unknown) => {
    if (!isNativeLegacyDesktopConnectionShareRequest(request)) {
      throw new Error("Invalid legacy desktop connection share request");
    }
    return nativeCreateLegacyDesktopConnectionShare(request);
  },
);

ipcMain.handle(
  "native-auth:connection-share:redeem",
  (_event, request: unknown) => {
    if (!isNativeRedeemConnectionShareRequest(request)) {
      throw new Error("Invalid native connection share redeem request");
    }
    return nativeRedeemConnectionShare(request);
  },
);

ipcMain.handle("native-auth:session-logout", (_event, request: unknown) => {
  if (!isNativeSessionLogoutRequest(request)) {
    throw new Error("Invalid native session logout request");
  }
  return nativeSessionLogout(request);
});

ipcMain.on(
  "notifications:show",
  (
    _event,
    id: number,
    pfp: string,
    title: string,
    body: string,
    redirectPath: string,
    navigationContext?: NotificationNavigationContext,
  ) => {
    // Titles and bodies carry sender handles and message previews; log the id only.
    Logger.info(`Showing notification: [${id}]`);

    const notificationKey = getNotificationKey(id, navigationContext);
    if (shownNotifications.has(notificationKey)) {
      Logger.info(`Notification [${id}] already shown`);
      return;
    }

    shownNotifications.add(notificationKey);

    const notification = new Notification(
      getDesktopNotificationOptions({ title, body, icon: pfp }),
    );
    notification.on("click", () => {
      const window = mainWindow;
      if (!window || window.isDestroyed()) {
        return;
      }
      // Bring the app forward so the click visibly opens its target.
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
      window.webContents.send(
        "notification-navigate",
        getNotificationNavigatePayload(redirectPath, navigationContext),
      );
    });
    notification.show();
  },
);

ipcMain.on("notifications:set-badge", (_event, count: number) => {
  if (count !== app.getBadgeCount()) {
    Logger.info(`Setting dock badge count: ${count}`);
    const success = app.setBadgeCount(count);
    Logger.info(
      `Dock badge count set: ${success.toString()} [Current: ${app.getBadgeCount()}]`,
    );
  }
});

ipcMain.on("check-updates", () => {
  checkForUpdates(mainWindow);
});

ipcMain.on("download-update", () => {
  downloadUpdate();
});

ipcMain.on("install-update", () => {
  installUpdate();
});

ipcMain.handle(
  "seed-connector-init-request",
  (event, request: unknown) => {
    requireWalletPasswordRenderer(event);
    return seedWalletSession.start(request, (pending) =>
      event.sender.send("seed-connector-init-request", pending),
    );
  },
);

ipcMain.on(
  "seed-connector-show-toast",
  (event, toast: { type: string; message: string }) => {
    if (isMainRenderer(event)) event.sender.send("seed-connector-show-toast", toast);
  },
);

ipcMain.on("seed-connector-confirm", (event, requestId: unknown) => {
  if (isMainRenderer(event)) void seedWalletSession.confirm(requestId);
});

ipcMain.on("seed-connector-reject", (event, requestId: unknown) => {
  if (isMainRenderer(event)) seedWalletSession.reject(requestId);
});

ipcMain.handle("seed-connector-disconnect", (event) => {
  requireWalletPasswordRenderer(event);
  removeValue(SEED_WALLET_CONNECTION_STORE);
  walletSavePrompt?.abort();
  seedWalletSession.lock();
  event.sender.send("seed-connector-disconnect");
});

ipcMain.on(ADD_RPC_PROVIDER, (event, args: [string, string]) => {
  const [name, url] = args;
  Logger.info(`Adding RPC provider: ${name}-${url}`);
  addRpcProvider(name, url)
    .then(async (id) => {
      Logger.info(`RPC provider added: ${id}`);
      rpcProviders = await getRpcProviders();
      event.returnValue = {
        error: false,
        data: id,
      };
    })
    .catch((error) => {
      Logger.error(`Error adding RPC provider: ${error}`);
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(SET_RPC_PROVIDER_ACTIVE, async (event, id: number) => {
  setRpcProviderActive(id)
    .then(async () => {
      await createScheduledTasks();
      event.returnValue = {
        error: false,
      };
    })
    .catch((error) => {
      event.returnValue = {
        error: true,
        data: error,
      };
    });
});

ipcMain.on(DEACTIVATE_RPC_PROVIDER, (event, id: number) => {
  deactivateRpcProvider(id)
    .then(async () => {
      await createScheduledTasks();
      event.returnValue = { error: false };
    })
    .catch((error) => {
      event.returnValue = { error: true, data: error };
    });
});

ipcMain.on(DELETE_RPC_PROVIDER, (event, id: number) => {
  deleteRpcProvider(id)
    .then(async () => {
      rpcProviders = await getRpcProviders();
      event.returnValue = { error: false };
    })
    .catch((error) => {
      event.returnValue = { error: true, data: error };
    });
});

ipcMain.on(MANUAL_START_WORKER, (event, args: [string]) => {
  const [namespace] = args;
  const worker = scheduledWorkers.find(
    (worker) => worker.getNamespace() === namespace,
  );
  if (worker) {
    const data = worker.manualStart();
    event.returnValue = { error: !data.status, data: data.message };
  } else {
    event.returnValue = { error: true, data: "Worker not found" };
  }
});

ipcMain.handle(FULL_REFRESH_WORKER, async (_event, args: [string]) => {
  const [namespace] = args;
  Logger.info(`[${namespace}] Full refresh worker`);
  const worker = scheduledWorkers.find(
    (worker) =>
      worker instanceof ResettableScheduledWorker &&
      worker.getNamespace() === namespace,
  ) as ResettableScheduledWorker | undefined;
  if (!worker) {
    return {
      error: true,
      data: "Worker not found",
    };
  }

  const data = await worker.fullRefresh();
  return { error: !data.status, data: data.message };
});

ipcMain.on(RESET_TRANSACTIONS_TO_BLOCK, (event, args: [string, number]) => {
  const [namespace, blockNo] = args;
  Logger.info(`[${namespace}] Reset to block: ${blockNo}`);
  const transactionsWorker = scheduledWorkers.find(
    (worker) =>
      worker instanceof TransactionsScheduledWorker &&
      worker.getNamespace() === namespace,
  ) as TransactionsScheduledWorker | undefined;
  if (!transactionsWorker) {
    event.returnValue = {
      error: true,
      data: "Transactions worker not found",
    };
  } else {
    transactionsWorker.resetToBlock(blockNo).then((data) => {
      event.returnValue = { error: !data.status, data: data.message };
    });
  }
});

ipcMain.on(RECALCULATE_TRANSACTIONS_OWNERS, (event) => {
  Logger.info(`Recalculating owners`);
  const transactionsWorker = scheduledWorkers.find(
    (worker) => worker instanceof TransactionsScheduledWorker,
  );
  if (!transactionsWorker) {
    event.returnValue = { error: true, data: "Transactions worker not found" };
  } else {
    transactionsWorker.recalculateTransactionsOwners().then((data) => {
      event.returnValue = { error: !data.status, data: data.message };
    });
  }
});

ipcMain.handle(RECONCILE_TRANSACTIONS, async (_event, args: [number]) => {
  const [fromBlock] = args;
  Logger.info(`Reconciling transactions from block ${fromBlock}`);
  if (!Number.isInteger(fromBlock) || fromBlock < TRANSACTIONS_START_BLOCK) {
    return {
      error: true,
      data: `Reconciliation block must be an integer at or above ${TRANSACTIONS_START_BLOCK}`,
    };
  }
  const transactionBlock = await getDb()
    .getRepository(TransactionBlock)
    .findOne({ where: { id: 1 } });
  if (!transactionBlock) {
    return {
      error: true,
      data: "Transactions must be synced before reconciliation",
    };
  }
  if (fromBlock > transactionBlock.block) {
    return {
      error: true,
      data: `Reconciliation block cannot exceed the local transaction block ${transactionBlock.block}`,
    };
  }
  const transactionsWorker = scheduledWorkers.find(
    (worker) => worker instanceof TransactionsScheduledWorker,
  ) as TransactionsScheduledWorker | undefined;
  if (!transactionsWorker) {
    return { error: true, data: "Transactions worker not found" };
  }

  const data = await transactionsWorker.reconcileTransactions(
    fromBlock,
    transactionBlock.block,
  );
  return { error: !data.status, data: data.message };
});

ipcMain.on(RESET_WORKER, (event, args: [string]) => {
  const [namespace] = args;
  Logger.info(`[${namespace}] Reset worker`);
  const worker = scheduledWorkers.find(
    (worker) =>
      worker instanceof ResettableScheduledWorker &&
      worker.getNamespace() === namespace,
  ) as ResettableScheduledWorker | undefined;
  if (!worker) {
    event.returnValue = {
      error: true,
      data: "Worker not found",
    };
  } else {
    worker.reset().then((data) => {
      event.returnValue = { error: !data.status, data: data.message };
    });
  }
});

ipcMain.on(STOP_WORKER, (event, args: [string]) => {
  const [namespace] = args;
  Logger.info(`[${namespace}] Stop worker`);
  const worker = scheduledWorkers.find(
    (worker) =>
      worker instanceof ScheduledWorker && worker.getNamespace() === namespace,
  ) as ScheduledWorker | undefined;
  if (!worker) {
    event.returnValue = {
      error: true,
      data: "Worker not found",
    };
  } else {
    worker.manualStop().then((data) => {
      event.returnValue = { error: !data.status, data: data.message };
    });
  }
});

ipcMain.handle(
  "get-last-lines",
  async (_event: IpcMainInvokeEvent, filePath: string, numLines: number) => {
    try {
      const data = await fs.promises.readFile(filePath, "utf-8");
      const allLines = data.split("\n");
      const totalLines = allLines.length;
      const lines = allLines.slice(-numLines);
      const startLineNumber = totalLines - lines.length;

      const lineObjects = lines.map((content, index) => ({
        id: startLineNumber + index, // Line number
        content,
      }));

      return { lines: lineObjects };
    } catch (error) {
      console.error(error);
      return { lines: [] };
    }
  },
);

ipcMain.on("start-tail", async (event: IpcMainEvent, filePath: string) => {
  if (tails[filePath]) return; // Prevent duplicate tails

  let lineNumber = 0;
  try {
    const data = await fs.promises.readFile(filePath, "utf-8");
    lineNumber = data.split("\n").length;
  } catch (error) {
    console.error("Error reading file to get line number:", error);
    lineNumber = 0;
  }

  const tail = new Tail(filePath);

  tail.on("line", (data: string) => {
    event.sender.send("tail-line", filePath, {
      id: lineNumber++,
      content: data,
    });
  });

  tail.on("error", (error: Error) => {
    console.error("Tail error:", error);
  });

  tails[filePath] = tail;
});

ipcMain.on("stop-tail", (_event: IpcMainEvent, filePath: string) => {
  if (tails[filePath]) {
    tails[filePath].unwatch();
    delete tails[filePath];
  }
});

ipcMain.handle(
  "get-previous-lines",
  async (
    _event: IpcMainInvokeEvent,
    filePath: string,
    startLine: number,
    numLines: number,
  ) => {
    try {
      const data = await fs.promises.readFile(filePath, "utf-8");
      const allLines = data.split("\n");

      const endLine = startLine + numLines;
      const lines = allLines.slice(startLine, endLine);

      const lineObjects = lines.map((content, index) => ({
        id: startLine + index, // Line number
        content,
      }));

      return { lines: lineObjects };
    } catch (error) {
      console.error(error);
      return { lines: [] };
    }
  },
);
