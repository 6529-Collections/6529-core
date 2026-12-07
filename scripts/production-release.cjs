#!/usr/bin/env node

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { isDeepStrictEqual } = require("node:util");
const yaml = require("js-yaml");
const {
  S3Client,
  HeadObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
} = require("@aws-sdk/client-s3");
const { hashFile } = require("./helpers/mac-release.cjs");
const productionConfig = require("../electron-builder.production.json");

const { bucket: Bucket, region, path: feedPath } = productionConfig.publish[0];
const PLATFORMS = {
  mac: { feed: "latest-mac.yml", suffixes: ["", ".blockmap"] },
  win: { feed: "latest.yml", suffixes: ["", ".blockmap"] },
  linux: { feed: "latest-linux.yml", suffixes: [""] },
};
const LINUX_X64_ARTIFACT_ARCH = {
  AppImage: "x86_64",
  deb: "amd64",
  rpm: "x86_64",
};

function versionParts(version) {
  assert(
    /^\d+\.\d+\.\d+$/.test(version ?? ""),
    `Invalid production release version: ${version}`,
  );
  return version.split(".").map(BigInt);
}

function isNewer(candidate, previous) {
  const left = versionParts(candidate);
  const right = versionParts(previous);
  const index = left.findIndex((value, i) => value !== right[i]);
  return index !== -1 && left[index] > right[index];
}

function objectKey(platform, file) {
  return `${feedPath.replace("${os}", platform)}/${file}`;
}

function expectedFiles(platform, version) {
  const { artifactName, target: targets } = productionConfig[platform];
  return targets.flatMap(({ target, arch }) =>
    arch.map((architecture) => {
      const artifactArch =
        platform === "linux" && architecture === "x64"
          ? (LINUX_X64_ARTIFACT_ARCH[target] ?? architecture)
          : architecture;
      return artifactName
        .replace("${arch}", artifactArch)
        .replace("${version}", version)
        .replace("${ext}", target === "nsis" ? "exe" : target);
    }),
  );
}

function readCandidate(platform, version, manifestPath) {
  versionParts(version);
  const body = fs.readFileSync(manifestPath);
  const manifest = yaml.load(body.toString("utf8"));
  assert.equal(
    manifest?.version,
    version,
    `${platform} manifest must match ${version}`,
  );
  assert(
    Array.isArray(manifest.files) && manifest.files.length > 0,
    `${platform} manifest is empty`,
  );
  const expected = expectedFiles(platform, version);
  const files = new Map();
  for (const file of manifest.files) {
    assert(
      expected.includes(file.url),
      `Unexpected ${platform} manifest entry: ${file.url}`,
    );
    assert(
      Number.isSafeInteger(file.size) && file.size > 0,
      `Invalid size for ${file.url}`,
    );
    assert(
      /^[A-Za-z0-9+/]{86}==$/.test(file.sha512),
      `Invalid SHA-512 for ${file.url}`,
    );
    const previous = files.get(file.url);
    if (previous) {
      // Electron Builder can list the same DEB and RPM packages twice.
      assert(
        platform === "linux" && isDeepStrictEqual(previous, file),
        `Invalid duplicate ${platform} manifest entry: ${file.url}`,
      );
      continue;
    }
    files.set(file.url, file);
  }
  const required =
    platform === "linux"
      ? expected.filter((name) => name.endsWith(".AppImage"))
      : expected;
  assert(
    required.every((name) => files.has(name)),
    `${platform} manifest is missing an updater artifact`,
  );
  assert.equal(
    files.get(manifest.path)?.sha512,
    manifest.sha512,
    `${platform} manifest path/hash mismatch`,
  );
  assert(files.has(manifest.path), `${platform} manifest path is missing`);
  return { body, files, expected };
}

async function getLive(s3, Key) {
  try {
    const result = await s3.send(new GetObjectCommand({ Bucket, Key }));
    assert(result.Body && result.ETag, `Missing body or ETag for ${Key}`);
    return {
      body: Buffer.from(await result.Body.transformToByteArray()),
      etag: result.ETag,
    };
  } catch (error) {
    if (error.$metadata?.httpStatusCode !== 404 && error.name !== "NoSuchKey")
      throw error;
    return undefined;
  }
}

function assertCanAdvance(live, version, key) {
  if (live) {
    const current = yaml.load(live.body.toString("utf8"))?.version;
    assert(
      isNewer(version, current),
      `${key} is already at ${current}; refusing to replace it with ${version}`,
    );
  }
}

async function stageArtifacts(
  platform,
  version,
  manifestPath,
  locations,
  s3 = new S3Client({ region }),
) {
  const { files, expected } = readCandidate(platform, version, manifestPath);

  // A partially promoted release may have updated only one feed. Preserve
  // all of its uploaded assets so the original promotion can still be retried.
  await Promise.all(
    Object.entries(PLATFORMS).map(async ([name, { feed }]) => {
      const key = objectKey(name, feed);
      assertCanAdvance(await getLive(s3, key), version, key);
    }),
  );

  const assets = [];
  for (const name of expected) {
    const location = locations.get(name);
    assert(location, `Missing packaged artifact: ${name}`);
    for (const suffix of PLATFORMS[platform].suffixes) {
      const source = `${location}${suffix}`;
      assert(
        fs.existsSync(source),
        `Missing packaged artifact: ${name}${suffix}`,
      );
      const size = fs.statSync(source).size;
      const sha512 = await hashFile(source);
      assert(size > 0, `Empty release artifact: ${name}${suffix}`);
      if (!suffix && files.has(name)) {
        assert.equal(size, files.get(name).size, `Size mismatch for ${name}`);
        assert.equal(
          sha512,
          files.get(name).sha512,
          `SHA-512 mismatch for ${name}`,
        );
      }
      const key = objectKey(platform, `${name}${suffix}`);
      execFileSync(
        "aws",
        [
          "s3",
          "cp",
          source,
          `s3://${Bucket}/${key}`,
          "--region",
          region,
          "--metadata",
          JSON.stringify({ sha512 }),
          "--checksum-algorithm",
          "SHA256",
          "--only-show-errors",
        ],
        { stdio: "inherit" },
      );
      assets.push({ name: `${name}${suffix}`, size, sha512 });
    }
  }
  fs.writeFileSync(
    path.join(path.dirname(manifestPath), `${platform}-assets.json`),
    JSON.stringify(assets),
  );
}

async function promoteFeeds(s3, directory, version, runId) {
  assert(
    /^\d+$/.test(runId ?? ""),
    "Production feed promotion requires the GitHub run ID",
  );
  const pending = [];
  for (const [platform, { feed, suffixes }] of Object.entries(PLATFORMS)) {
    const key = objectKey(platform, feed);
    const { body, files, expected } = readCandidate(
      platform,
      version,
      path.join(directory, feed),
    );
    const assets = JSON.parse(
      fs.readFileSync(path.join(directory, `${platform}-assets.json`), "utf8"),
    );
    const expectedObjects = expected.flatMap((name) =>
      suffixes.map((suffix) => `${name}${suffix}`),
    );
    assert.deepEqual(
      assets.map((asset) => asset.name).sort(),
      expectedObjects.sort(),
      `Incomplete ${platform} upload receipt`,
    );
    for (const { name, size, sha512 } of assets) {
      assert(
        Number.isSafeInteger(size) &&
          size > 0 &&
          /^[A-Za-z0-9+/]{86}==$/.test(sha512),
        `Invalid receipt for ${name}`,
      );
      if (files.has(name)) {
        assert.equal(
          size,
          files.get(name).size,
          `Receipt size mismatch for ${name}`,
        );
        assert.equal(
          sha512,
          files.get(name).sha512,
          `Receipt hash mismatch for ${name}`,
        );
      }
      const remote = await s3.send(
        new HeadObjectCommand({ Bucket, Key: objectKey(platform, name) }),
      );
      assert.equal(
        remote.ContentLength,
        size,
        `Uploaded size mismatch for ${name}`,
      );
      assert.equal(
        remote.Metadata?.sha512,
        sha512,
        `Uploaded checksum metadata mismatch for ${name}`,
      );
    }
    const live = await getLive(s3, key);
    if (live?.body.equals(body)) continue;
    assertCanAdvance(live, version, key);
    pending.push({ platform, feed, key, body, live });
  }

  // Verify every platform before touching any live feed. Retain the original
  // rollback copies on retries and stop if a feed changed after verification.
  for (const { platform, feed, live } of pending) {
    if (!live) continue;
    const Key = objectKey(platform, `manifest-backups/${runId}-${feed}`);
    try {
      await s3.send(
        new PutObjectCommand({
          Bucket,
          Key,
          Body: live.body,
          ContentType: "text/yaml",
          IfNoneMatch: "*",
        }),
      );
    } catch (error) {
      if (error.$metadata?.httpStatusCode !== 412) throw error;
      const backup = await getLive(s3, Key);
      assert(
        backup?.body.equals(live.body),
        `Live feed changed since the rollback copy was made: ${platform}`,
      );
    }
  }
  for (const { key: Key, body: Body, live } of pending) {
    await s3.send(
      new PutObjectCommand({
        Bucket,
        Key,
        Body,
        ContentType: "text/yaml",
        CacheControl: "no-cache",
        ...(live ? { IfMatch: live.etag } : { IfNoneMatch: "*" }),
      }),
    );
    console.log(`[production-release] Published ${Key} for ${version}`);
  }
}

if (require.main === module) {
  const [command, version, directory, runId] = process.argv.slice(2);
  async function main() {
    assert(directory, "Expected the release artifact directory");
    if (command === "stage-linux") {
      const locations = new Map(
        expectedFiles("linux", version).map((name) => [
          name,
          path.join(directory, name),
        ]),
      );
      await stageArtifacts(
        "linux",
        version,
        path.join(directory, PLATFORMS.linux.feed),
        locations,
      );
    } else {
      assert.equal(command, "promote", "Expected stage-linux or promote");
      await promoteFeeds(new S3Client({ region }), directory, version, runId);
    }
  }
  main().catch((error) => {
    console.error(`[production-release] ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { expectedFiles, stageArtifacts, promoteFeeds };
