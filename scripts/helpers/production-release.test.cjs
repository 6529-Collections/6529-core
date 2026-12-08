const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const yaml = require("js-yaml");
const { promoteFeeds, stageArtifacts } = require("../production-release.cjs");

const version = "0.4.2";
const releaseFiles = {
  mac: ["latest-mac.yml", ["arm64.zip", "arm64.dmg", "x64.zip", "x64.dmg"]],
  win: ["latest.yml", ["x64.exe", "arm64.exe"]],
  linux: [
    "latest-linux.yml",
    ["x86_64.AppImage", "amd64.deb", "x86_64.rpm", "x64.zip"],
  ],
};

function fixture(t) {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "classic-production-release-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const objects = new Map();
  const writes = [];
  const liveKeys = [];
  const putLive = (key, liveVersion) =>
    objects.set(key, {
      body: Buffer.from(`version: ${liveVersion}\n`),
      etag: `"${liveVersion}"`,
    });
  for (const [platform, [feed, names]] of Object.entries(releaseFiles)) {
    const key = `6529-core-app/${platform}/${feed}`;
    liveKeys.push(key);
    putLive(key, "0.4.1");
    const files = names.map((value) => {
      const [arch, ext] = value.split(".");
      const url = `6529-DESKTOP-${platform}-${arch}-${version}.${ext}`;
      return {
        url,
        size: 10,
        sha512: createHash("sha512").update(url).digest("base64"),
      };
    });
    const assets = files.flatMap(({ url: name, ...metadata }) => {
      const file = { name, ...metadata };
      return platform === "linux"
        ? [file]
        : [file, { ...file, name: `${name}.blockmap` }];
    });
    for (const asset of assets)
      objects.set(`6529-core-app/${platform}/${asset.name}`, asset);
    fs.writeFileSync(
      path.join(directory, `${platform}-assets.json`),
      JSON.stringify(assets),
    );
    const manifestFiles = platform === "linux"
      ? files.filter(({ url }) => !url.endsWith(".zip")).flatMap((file) =>
          file.url.endsWith(".AppImage") ? [file] : [file, { ...file }],
        )
      : files;
    fs.writeFileSync(
      path.join(directory, feed),
      yaml.dump({
        version,
        files: manifestFiles,
        path: files[0].url,
        sha512: files[0].sha512,
      }),
    );
  }

  let failsOnce;
  const s3 = {
    async send(command) {
      const { Key, Body, IfMatch, IfNoneMatch } = command.input;
      const object = objects.get(Key);
      if (command.constructor.name === "PutObjectCommand") {
        if (Key === failsOnce) {
          failsOnce = undefined;
          throw new Error("simulated interrupted promotion");
        }
        if (
          (IfNoneMatch === "*" && object) ||
          (IfMatch && object?.etag !== IfMatch)
        ) {
          throw Object.assign(new Error("conditional write failed"), {
            $metadata: { httpStatusCode: 412 },
          });
        }
        assert(IfMatch || IfNoneMatch, `Unconditional write to ${Key}`);
        objects.set(Key, {
          body: Buffer.from(Body),
          etag: `"${writes.length}"`,
        });
        writes.push(Key);
        return {};
      }
      if (!object)
        throw Object.assign(new Error(`Missing ${Key}`), {
          $metadata: { httpStatusCode: 404 },
        });
      if (command.constructor.name === "HeadObjectCommand") {
        return {
          ContentLength: object.size,
          Metadata: { sha512: object.sha512 },
        };
      }
      assert.equal(command.constructor.name, "GetObjectCommand");
      return {
        Body: { transformToByteArray: async () => object.body },
        ETag: object.etag,
      };
    },
  };
  return {
    objects,
    writes,
    liveKeys,
    linuxManifest: path.join(directory, releaseFiles.linux[0]),
    putLive,
    promote: () => promoteFeeds(s3, directory, version, "456"),
    stage: (platform, locations) =>
      stageArtifacts(
        platform,
        version,
        path.join(directory, releaseFiles[platform][0]),
        locations,
        s3,
      ),
    failNextWrite: (key) => {
      failsOnce = key;
    },
  };
}

test("verifies Linux uploads before any production feed is written", async (t) => {
  const release = fixture(t);
  const linuxApp = `6529-core-app/linux/6529-DESKTOP-linux-x86_64-${version}.AppImage`;
  release.objects.get(linuxApp).sha512 = "wrong";
  await assert.rejects(
    release.promote(),
    /Uploaded checksum metadata mismatch/,
  );
  assert.deepEqual(release.writes, []);
});

test("rejects conflicting duplicate Linux entries before staging or promotion", async (t) => {
  const release = fixture(t);
  const manifest = yaml.load(fs.readFileSync(release.linuxManifest, "utf8"));
  manifest.files.findLast(({ url }) => url.endsWith(".deb")).size++;
  fs.writeFileSync(release.linuxManifest, yaml.dump(manifest));

  await assert.rejects(
    release.stage("linux", new Map()),
    /Invalid duplicate linux manifest entry: .*\.deb/,
  );
  await assert.rejects(
    release.promote(),
    /Invalid duplicate linux manifest entry: .*\.deb/,
  );
  assert.deepEqual(release.writes, []);
});

test("retries interrupted feed promotion without rewriting live feeds or rollback copies", async (t) => {
  const release = fixture(t);
  const [mac, win, linux] = release.liveKeys;
  release.failNextWrite(win);
  await assert.rejects(release.promote(), /simulated interrupted promotion/);
  const backups = release.writes.slice(0, 3);
  assert(backups.every((key) => key.includes("/manifest-backups/456-")));
  assert.deepEqual(release.writes.slice(3), [mac]);

  // A fresh run must leave the interrupted run's Windows and Linux assets
  // intact even while their feeds still point to the previous version.
  const locations = {
    get: () =>
      assert.fail("An artifact was accessed before rejecting the release"),
  };
  for (const platform of Object.keys(releaseFiles)) {
    await assert.rejects(
      release.stage(platform, locations),
      /mac\/latest-mac\.yml is already at 0\.4\.2/,
    );
  }

  await release.promote();
  await release.promote();
  assert.deepEqual(release.writes, [...backups, mac, win, linux]);
  for (const backup of backups)
    assert.equal(
      yaml.load(release.objects.get(backup).body.toString()).version,
      "0.4.1",
    );
});

test("a newer live feed prevents a delayed retry from publishing an older release", async (t) => {
  const release = fixture(t);
  release.putLive(release.liveKeys[2], "0.5.0");
  await assert.rejects(release.promote(), /already at 0\.5\.0/);
  assert.deepEqual(release.writes, []);
});
