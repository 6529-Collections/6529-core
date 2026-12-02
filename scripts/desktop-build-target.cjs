#!/usr/bin/env node

const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const dotenv = require("dotenv");
const classicDesktop = require("../config/classic-desktop.json");
const { resolvePnpmCommand } = require("./helpers/pnpm-command.cjs");
const { getDesktopFeatureFlags } = require("./helpers/desktop-feature-flags.cjs");

const ROOT = path.resolve(__dirname, "..");
const LIVE_BASE_ENDPOINT = "https://6529.io";
const LIVE_API_ENDPOINT = "https://api.6529.io";
const LIVE_WS_ENDPOINT = "wss://ws.6529.io";
const TEST_BASE_ENDPOINT = "https://staging.6529.io";
const TEST_API_ENDPOINT = "https://api.staging.6529.io";
const TEST_WS_ENDPOINT = "wss://ws.staging.6529.io";
const CORE_SCHEMES = classicDesktop.schemes;

const PACKAGE_PLATFORMS = {
  "--mac": "darwin",
  "--win": "win32",
  "--linux": "linux",
};

const COMMANDS = {
  // Windows builds stop at the unsigned app folder, zipped per
  // architecture; CI signs it and builds the installers
  // (scripts/windows-release.cjs).
  "dist-win-staging": {
    appEnvironment: "staging",
    env: { WINDOWS_SIGNING_REQUIRED: "0" },
    prebuild: [["pnpm", ["run", "download-ipfs"]]],
    build: ["pnpm", ["run", "build-win"]],
    electronBuilder: [
      "--config",
      "electron-builder.staging.json",
      "--win",
      "zip",
      "--x64",
      "--publish",
      "never",
    ],
  },
  "dist-win-production": {
    appEnvironment: "production",
    env: { WINDOWS_SIGNING_REQUIRED: "0" },
    prebuild: [["pnpm", ["run", "download-ipfs"]]],
    build: ["pnpm", ["run", "build-win"]],
    electronBuilder: [
      "--config",
      "electron-builder.production.json",
      "--win",
      "zip",
      "--x64",
      "--arm64",
      "--publish",
      "never",
    ],
  },
  "dist-mac-local": {
    appEnvironment: "local",
    env: { NEXT_LOCAL_DEBUG: "true" },
    prebuild: [["node", ["scripts/download-kubo.cjs", "mac"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.local.json",
      "--mac",
      "--arm64",
      "--dir",
      "--publish",
      "never",
    ],
  },
  "dist-mac-staging": {
    appEnvironment: "staging",
    prebuild: [["node", ["scripts/download-kubo.cjs", "mac"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.staging.json",
      "--mac",
      "--arm64",
      "--publish",
      "never",
    ],
    publishMacConfig: "electron-builder.staging.json",
  },
  "dist-mac-production": {
    appEnvironment: "production",
    prebuild: [["node", ["scripts/download-kubo.cjs", "mac"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.production.json",
      "--mac",
      "--arm64",
      "--x64",
      "--publish",
      "never",
    ],
    publishMacConfig: "electron-builder.production.json",
  },
  "dist-mac-production-x64": {
    appEnvironment: "production",
    prebuild: [["node", ["scripts/download-kubo.cjs", "mac"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.production-mac-x64.json",
      "--mac",
      "--publish",
      "never",
    ],
  },
  "dist-mac-production-arm64": {
    appEnvironment: "production",
    prebuild: [["node", ["scripts/download-kubo.cjs", "mac"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.production-mac-arm64.json",
      "--mac",
      "--publish",
      "never",
    ],
  },
  "dist-linux-staging": {
    appEnvironment: "staging",
    prebuild: [["node", ["scripts/download-kubo.cjs", "linux"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.staging.json",
      "--linux",
      "--x64",
      "--publish",
      "always",
    ],
  },
  // CI checks: the unpacked staging app only, for the size budget and the
  // function suite. Never publishes. The workflow prepares and verifies the
  // public Kubo resources unconditionally before invoking this target.
  "check-linux-staging": {
    appEnvironment: "staging",
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.staging.json",
      "--linux",
      "--x64",
      "--dir",
      "--publish",
      "never",
    ],
  },
  "dist-linux-production": {
    appEnvironment: "production",
    prebuild: [["node", ["scripts/download-kubo.cjs", "linux"]]],
    build: ["pnpm", ["run", "build"]],
    electronBuilder: [
      "--config",
      "electron-builder.production.json",
      "--linux",
      "--x64",
      "--publish",
      "always",
    ],
  },
};

function loadLocalEnv() {
  for (const envFile of [".env", ".env.local"]) {
    const envPath = path.join(ROOT, envFile);
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: envFile === ".env.local" });
    }
  }
}

function getBackendTarget(rawTarget) {
  const target = (rawTarget ?? "live").toLowerCase();
  if (target === "live" || target === "test") {
    return target;
  }
  throw new Error("Backend target must be either live or test.");
}

function getCoreScheme(appEnvironment) {
  const coreScheme = CORE_SCHEMES[appEnvironment];
  if (!coreScheme) {
    throw new Error(`Unknown app environment "${appEnvironment}".`);
  }
  return coreScheme;
}

function getBuildEnvironment(commandConfig, backendTarget) {
  const stagingApiKey = process.env.STAGING_API_KEY ?? "";
  if (
    commandConfig.appEnvironment === "production" &&
    backendTarget === "test"
  ) {
    throw new Error(
      "Production app environment cannot be built against Test backend.",
    );
  }
  if (backendTarget === "test" && stagingApiKey.trim().length === 0) {
    throw new Error(
      "Test backend target requires STAGING_API_KEY. Add it to .env.local or export it before building.",
    );
  }

  const endpointEnv =
    backendTarget === "test"
      ? {
          BASE_ENDPOINT: TEST_BASE_ENDPOINT,
          API_ENDPOINT: TEST_API_ENDPOINT,
          WS_ENDPOINT: TEST_WS_ENDPOINT,
          STAGING_API_KEY: stagingApiKey,
        }
      : {
          BASE_ENDPOINT: LIVE_BASE_ENDPOINT,
          API_ENDPOINT: LIVE_API_ENDPOINT,
          WS_ENDPOINT: LIVE_WS_ENDPOINT,
          STAGING_API_KEY: "",
        };

  const platformFlag = commandConfig.electronBuilder?.find((argument) =>
    Object.hasOwn(PACKAGE_PLATFORMS, argument),
  );

  return {
    ...process.env,
    ...commandConfig.env,
    ...endpointEnv,
    ...getDesktopFeatureFlags(backendTarget),
    DESKTOP_BUILD_PLATFORM: PACKAGE_PLATFORMS[platformFlag] ?? process.platform,
    APP_ENVIRONMENT: commandConfig.appEnvironment,
    BACKEND_TARGET: backendTarget,
    CORE_SCHEME: getCoreScheme(commandConfig.appEnvironment),
  };
}

function run(command, args, env) {
  const resolved = resolvePnpmCommand(command, args, env);
  const result = spawnSync(resolved.executable, resolved.args, {
    cwd: ROOT,
    env,
    stdio: "inherit",
    shell: resolved.shell ?? false,
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function printSummary(commandName, commandConfig, backendTarget) {
  const baseEndpoint =
    backendTarget === "test" ? TEST_BASE_ENDPOINT : LIVE_BASE_ENDPOINT;
  const apiEndpoint =
    backendTarget === "test" ? TEST_API_ENDPOINT : LIVE_API_ENDPOINT;
  const wsEndpoint =
    backendTarget === "test" ? TEST_WS_ENDPOINT : LIVE_WS_ENDPOINT;
  console.log(
    `[desktop-build-target] ${commandName}: app=${commandConfig.appEnvironment}, backend=${backendTarget}`,
  );
  console.log(`[desktop-build-target] BASE_ENDPOINT=${baseEndpoint}`);
  console.log(`[desktop-build-target] API_ENDPOINT=${apiEndpoint}`);
  console.log(`[desktop-build-target] WS_ENDPOINT=${wsEndpoint}`);
}

function main() {
  loadLocalEnv();

  const commandName = process.argv[2];
  const commandConfig = COMMANDS[commandName];
  if (!commandConfig) {
    throw new Error(
      `Unknown desktop build command "${commandName}". Use one of: ${Object.keys(
        COMMANDS,
      ).join(", ")}`,
    );
  }
  if (process.argv.length > 4) {
    throw new Error("Usage: 6529 run <dist-script> [live|test]");
  }

  const backendTarget = getBackendTarget(process.argv[3]);
  const env = getBuildEnvironment(commandConfig, backendTarget);
  printSummary(commandName, commandConfig, backendTarget);

  for (const [command, args] of commandConfig.prebuild ?? []) {
    run(command, args, env);
  }
  run(commandConfig.build[0], commandConfig.build[1], env);
  const deferLinux = commandName === "dist-linux-production" && env.CLASSIC_DEFER_UPDATE_FEED === "true";
  const builderArgs = deferLinux
    ? commandConfig.electronBuilder.map((arg) => arg === "always" ? "never" : arg)
    : commandConfig.electronBuilder;
  run(
    "pnpm",
    ["exec", "electron-builder", ...builderArgs],
    env,
  );
  if (commandConfig.publishMacConfig) {
    run(
      "node",
      [
        "scripts/mac-release.cjs",
        "publish",
        commandConfig.publishMacConfig,
        require("../package.json").version,
        "dist/latest-mac.yml",
        "dist",
      ],
      env,
    );
  }
  // Source maps are not packaged; keep them beside the build.
  run("node", ["scripts/archive-source-maps.cjs"], env);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[desktop-build-target] ${message}`);
    process.exit(1);
  }
}

module.exports = { getBuildEnvironment };
