const assert = require("node:assert/strict");
const { test } = require("node:test");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createRequire } = require("node:module");
const { createPackage } = require("@electron/asar");
const { assertWindowsUpdateArtifacts } = require("./windows-update-artifacts.cjs");
const builderRequire = createRequire(require.resolve("electron-builder"));
const { buildBlockMap } = builderRequire("app-builder-lib/out/targets/blockmap/blockmap");
const { azureSignToolArgs, hasSigningSettings, signFile } = require("../windows-sign-hook.cjs");
const { assertWindowsBuildCommit, installerName, mergeLatest, RELEASES, saveRollbackCopy, signatureCheckEnv, signatureOf, zipName } = require("../windows-release.cjs");
const { expectedFiles } = require("../production-release.cjs");

const SETTINGS = {
  AZURE_KEY_VAULT_URL: "https://vault.example",
  AZURE_CLIENT_ID: "client",
  AZURE_CLIENT_SECRET: "secret",
  AZURE_TENANT_ID: "tenant",
  CERT_NAME: "cert",
};

test("signing needs every Key Vault setting", () => {
  assert.equal(hasSigningSettings(SETTINGS), true);
  assert.equal(hasSigningSettings({ ...SETTINGS, CERT_NAME: "" }), false);
});

test("AzureSignTool gets its arguments as a list, with sha256 and a timestamp", () => {
  const args = azureSignToolArgs("C:\\dist\\6529 Desktop.exe", SETTINGS);
  assert.equal(args[0], "sign");
  assert.equal(args.at(-1), "C:\\dist\\6529 Desktop.exe");
  assert.equal(args[args.indexOf("--file-digest") + 1], "sha256");
  assert.equal(args[args.indexOf("--timestamp-rfc3161") + 1], "http://timestamp.digicert.com");
});

test("without signing settings files stay unsigned, unless signing is required", () => {
  assert.equal(signFile("app.exe", {}), false);
  assert.throws(() => signFile("app.exe", { WINDOWS_SIGNING_REQUIRED: "1" }), /signing settings are missing/);
});

test("unsigned builds skip signing without even inspecting available credentials", () => {
  const env = new Proxy({ ...SETTINGS, WINDOWS_SIGNING_REQUIRED: "0" }, {
    get(target, name) {
      if (Object.hasOwn(SETTINGS, name)) {
        assert.fail(`Unsigned build inspected signing credential ${name}`);
      }
      return Reflect.get(target, name);
    },
  });
  assert.equal(signFile("ipfs.exe", env), false);
});

test("the production feed lists one installer per architecture, x64 first", () => {
  const release = RELEASES.production;
  const merged = mergeLatest(release, {
    x64: { files: [{ url: installerName(release, "x64"), sha512: "x64-hash", size: 10 }] },
    arm64: { files: [{ url: installerName(release, "arm64"), sha512: "arm64-hash", size: 11 }] },
  });
  assert.deepEqual(
    merged.files.map((file) => file.url),
    [installerName(release, "x64"), installerName(release, "arm64")],
  );
  assert.equal(merged.path, installerName(release, "x64"));
  assert.equal(merged.sha512, "x64-hash");
  // electron-updater 6.7+ picks the file whose name contains its architecture.
  for (const file of merged.files) assert.match(file.url, /-(x64|arm64)-/);
  assert.ok(!merged.files.some((file) => !/-(x64|arm64)-/.test(file.url)), "no two-architecture installer");
});

test("artifact names follow the electron-builder configs", () => {
  assert.match(zipName(RELEASES.staging, "x64"), /^6529-DESKTOP-STAGING-win-x64-\d+\.\d+\.\d+\.zip$/);
  assert.match(installerName(RELEASES.production, "arm64"), /^6529-DESKTOP-win-arm64-\d+\.\d+\.\d+\.exe$/);
  assert.deepEqual(RELEASES.staging.archs, ["x64"]);
  assert.deepEqual(RELEASES.production.archs, ["x64", "arm64"]);
  assert.deepEqual(
    expectedFiles("win", require("../../package.json").version).sort(),
    RELEASES.production.archs.map((arch) => installerName(RELEASES.production, arch)).sort(),
  );
});

test("Windows signing verifies the embedded build commit before signing an unsigned app", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "6529-unsigned-commit-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const commit = "a".repeat(40);
  const otherCommit = "b".repeat(40);
  const runtime = path.join(directory, "source", "main", "config");
  fs.mkdirSync(runtime, { recursive: true });
  const cases = [
    { runtime: { BUILD_COMMIT: commit, VERSION: otherCommit } },
    { runtime: { VERSION: commit } },
    { runtime: { BUILD_COMMIT: otherCommit, VERSION: commit }, error: /but signing is running at/ },
    { runtime: { VERSION: "0.4.0" }, error: /no verifiable build commit/ },
  ];
  for (const [index, fixture] of cases.entries()) {
    const app = path.join(directory, String(index));
    const resources = path.join(app, "resources");
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(runtime, "__PUBLIC_RUNTIME.json"), JSON.stringify(fixture.runtime));
    await createPackage(path.join(directory, "source"), path.join(resources, "app.asar"));
    if (fixture.error) assert.throws(() => assertWindowsBuildCommit(app, commit), fixture.error);
    else assert.doesNotThrow(() => assertWindowsBuildCommit(app, commit));
  }
});

test("merging fails when a per-architecture latest.yml lacks its installer", () => {
  assert.throws(
    () => mergeLatest(RELEASES.staging, { x64: { files: [{ url: "other.exe", sha512: "h", size: 1 }] } }),
    /does not list/,
  );
});

test("the rollback copy of latest.yml is taken, skipped only when the feed has none", () => {
  const fakeAws = (head, copy = { status: 0 }) => {
    const calls = [];
    const spawn = (command, args) => {
      calls.push(args.slice(0, 2).join(" "));
      return args[0] === "s3api" ? head : copy;
    };
    return { calls, spawn };
  };

  const present = fakeAws({ status: 0, stderr: "" });
  assert.equal(saveRollbackCopy(RELEASES.staging, "rollback.yml", present.spawn), true);
  assert.deepEqual(present.calls, ["s3api head-object", "s3 cp"]);

  const absent = fakeAws({ status: 254, stderr: "An error occurred (404) when calling the HeadObject operation: Not Found" });
  assert.equal(saveRollbackCopy(RELEASES.staging, "rollback.yml", absent.spawn), false);
  assert.deepEqual(absent.calls, ["s3api head-object"]);

  const denied = fakeAws({ status: 254, stderr: "An error occurred (403) when calling the HeadObject operation: Forbidden" });
  assert.throws(() => saveRollbackCopy(RELEASES.staging, "rollback.yml", denied.spawn), /cannot check/);

  const failedCopy = fakeAws({ status: 0, stderr: "" }, { status: 1 });
  assert.throws(() => saveRollbackCopy(RELEASES.staging, "rollback.yml", failedCopy.spawn), /could not copy/);
});

test("the signature check drops PowerShell 7's module path", () => {
  const env = signatureCheckEnv({ PSModulePath: "C:\\ps7\\Modules", Path: "C:\\Windows" }, "app.exe");
  assert.deepEqual(env, { Path: "C:\\Windows", SIGNED_FILE: "app.exe" });
  assert.equal("PSModulePath" in signatureCheckEnv({ psmodulepath: "x" }, "a.exe"), false);
});

test(
  "Windows PowerShell reads a signature even under PowerShell 7's module path",
  { skip: process.platform !== "win32" && "needs Windows PowerShell" },
  () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    // A stand-in for PowerShell 7's Core-only Microsoft.PowerShell.Security,
    // listed first as a PowerShell 7 step lists it.
    const modules = fs.mkdtempSync(path.join(os.tmpdir(), "6529-ps7-"));
    const dir = path.join(modules, "Microsoft.PowerShell.Security", "7.0.0");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "Microsoft.PowerShell.Security.psd1"),
      "@{ ModuleVersion = '7.0.0'; PowerShellVersion = '7.0'; CompatiblePSEditions = @('Core'); CmdletsToExport = @('Get-AuthenticodeSignature'); RootModule = 'missing.dll' }",
    );
    const saved = process.env.PSModulePath;
    try {
      process.env.PSModulePath = `${modules};${saved ?? ""}`;
      const { status } = signatureOf(path.join(process.env.SystemRoot ?? "C:\\Windows", "explorer.exe"));
      assert.equal(status, "Valid");
    } finally {
      if (saved === undefined) delete process.env.PSModulePath;
      else process.env.PSModulePath = saved;
      fs.rmSync(modules, { recursive: true, force: true });
    }
  },
);

const INSTALLERS = [
  // Legacy universal filenames remain supported by the verifier, but the
  // current production pipeline deliberately builds only x64 and ARM64.
  "6529-DESKTOP-win-0.3.15.exe",
  "6529-DESKTOP-win-x64-0.3.15.exe",
  "6529-DESKTOP-win-arm64-0.3.15.exe",
];

/** Small binary fixtures only: never sign or rewrite a real release artifact. */
async function installerFixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "6529-blockmap-test-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const files = [];
  for (const name of INSTALLERS) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, crypto.randomBytes(96000));
    files.push({
      url: name,
      ...(await buildBlockMap(file, "gzip", `${file}.blockmap`)),
    });
  }
  const manifest = {
    version: "0.3.15",
    files,
    path: files[0].url,
    sha512: files[0].sha512,
  };
  return { directory, manifest };
}

/** Model the manifest updater without relying on blockmap generation's hash. */
function refreshFixtureHashes(directory, manifest) {
  for (const entry of manifest.files) {
    const contents = fs.readFileSync(path.join(directory, entry.url));
    entry.size = contents.length;
    entry.sha512 = crypto
      .createHash("sha512")
      .update(contents)
      .digest("base64");
  }
  manifest.sha512 = manifest.files[0].sha512;
}

test("post-signing maps validate combined, x64 and ARM64 final EXEs and manifest hashes", async (t) => {
  const { directory, manifest } = await installerFixture(t);
  assert.doesNotThrow(() => assertWindowsUpdateArtifacts(directory, manifest));
  for (const entry of manifest.files) {
    // Azure signing appends a certificate: the old maps no longer cover it.
    fs.appendFileSync(
      path.join(directory, entry.url),
      Buffer.alloc(12124, 0x53),
    );
    refreshFixtureHashes(directory, manifest);
    assert.throws(
      () => assertWindowsUpdateArtifacts(directory, manifest),
      /blockmap does not match final EXE/,
    );
    // Regenerate from the final signed file, never the unsigned installer.
    const file = path.join(directory, entry.url);
    Object.assign(entry, await buildBlockMap(file, "gzip", `${file}.blockmap`));
    manifest.sha512 = manifest.files[0].sha512;
    assert.doesNotThrow(() =>
      assertWindowsUpdateArtifacts(directory, manifest),
    );
  }
});

test("a stale map is rejected even when the final EXE has the same size", async (t) => {
  const { directory, manifest } = await installerFixture(t);
  const file = path.join(directory, INSTALLERS[1]);
  const contents = fs.readFileSync(file);
  contents[20000] ^= 0xff;
  fs.writeFileSync(file, contents);
  refreshFixtureHashes(directory, manifest);
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /blockmap does not match final EXE/,
  );
});

test("correct maps do not excuse an incorrect manifest hash or size", async (t) => {
  const { directory, manifest } = await installerFixture(t);
  const entry = manifest.files[2];
  const hash = entry.sha512;
  entry.sha512 = "wrong";
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /manifest hash\/size/,
  );
  entry.sha512 = hash;
  entry.size++;
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /manifest hash\/size/,
  );
  entry.size--;
  manifest.sha512 = "wrong legacy hash";
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /manifest path\/sha512/,
  );
});

test("installer metadata rejects missing maps and nonlocal paths", async (t) => {
  const { directory, manifest } = await installerFixture(t);
  fs.unlinkSync(path.join(directory, `${INSTALLERS[0]}.blockmap`));
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /ENOENT/,
  );
  manifest.files[0].url = "../other.exe";
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, manifest),
    /local installer filenames/,
  );
  assert.throws(
    () => assertWindowsUpdateArtifacts(directory, { files: [] }),
    /no installers/,
  );
});
