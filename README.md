# 6529 Desktop Classic

## Overview

6529 Desktop Classic supports Windows, macOS, and Linux.

| Build | App name | Link scheme |
| --- | --- | --- |
| Production | 6529 Desktop Classic | `classiccore6529://` |
| Staging | 6529 Desktop Classic Staging | `stagingclassiccore6529://` |
| Local | 6529 Desktop Classic Local | `localclassiccore6529://` |

Classic keeps its existing app IDs, local storage, and update feeds. Open the
updated app once to register its new scheme. On macOS and Windows, Classic
releases its previous scheme if it still owns that association. Create fresh
Classic links after upgrading. The `core6529://` scheme belongs to the new
6529 Desktop app. For browser Connect Device on staging, use a Classic
Staging build configured for the test backend.

## Legacy indexing data

Classic has retired local Ethereum indexing and TDH calculation. The old
**ETH Transactions** and **TDH Calculation** pages now open **About**.
Classic displays profile TDH from 6529.io. For independent daily TDH
verification, open the standalone **6529 Validator** from **Local Services**.

Upgrades retain old indexing data until you choose to clear it.
Open **About → Legacy Data** to **Export** an optional SQLite archive or
select **Clear data** to reclaim disk space. Cleanup preserves wallets,
profiles, and local services. Fresh installs have no old index to clear.
See the [Legacy Data guide](renderer/ops/docs/desktop/flow-getting-started.md#legacy-indexing-data)
for export, cleanup, and full database backup instructions.

## Native notification previews

Desktop notifications on Windows, macOS, and Linux show readable plain text
from drop Markdown. Headings, list bullets and numbering, link labels, mentions,
emoji, and code remain readable. Emphasis and strikethrough markers, media URLs,
and empty lines are removed. Blockquotes use curly double quotes (alternating
with single quotes when nested); inline code uses curly single quotes. Multiline
code remains plain text.

Formatting happens before the operating system clips the preview. Empty previews
show attachment filenames, a media attachment label, or the usual default message.
Drop content and Markdown rendering inside the app are unchanged.

## Structure

### electron-src

This folder holds the code specific to ElectronJS

### renderer

This is a subtree of `6529seize-frontend` repository (https://github.com/6529-Collections/6529seize-frontend)

## Usage

### 6529seize-frontend

#### Get Updates from 6529seize-frontend repository

Checkout branch 'pull-web' and merge main into it (make sure your local main is up to date)

```
git checkout pull-web
git merge main
```

Bootstrap the repo-scoped `6529` wrapper once from the repo root:

```
./bin/6529 bootstrap
```

Then open a new shell, or activate the current one immediately:

```bash
source <(./bin/6529 bootstrap --print-export)
```

Install dependencies for both the Electron repo and the `renderer/` subtree:

```bash
6529 install
```

Do not `cd renderer` for bootstrap or installs in this repo. The supported
entrypoint is the root wrapper only.

Run the following command to fetch new changes from branch `main` of `6529seize-frontend`:

```
6529 pull-web
```

The command refuses to run outside the long-lived `pull-web` branch and checks
the desktop renderer contract after the subtree import. In particular, Electron
wallet sessions must remain `client_type=desktop`, use the secure main-process
`nativeAuth` bridge, and retain working Cancel/Escape behavior while a signature
is pending. Authentication must stay below Core wallet unlock/request prompts,
cancelled signatures must not commit later, and a Core connector must never
reuse another wallet's stored address. The Core connector chooser must remain
wide enough for compact active/switch wallet states, must render inside the
connection context those states consume, and must share the Core request
prompt's responsive `40rem` maximum width and `min(78dvh, 40rem)` maximum
height. Neither modal uses a fixed height; long bodies scroll internally while
request actions remain fixed. Route error fallback UI must remain independent
of application providers. The
`/browser-connector` transfer page
must also remain isolated from
app-global Quick Direct Messages, cookie consent/analytics, version notices,
and automatic wallet-auth prompts. Restore those desktop adaptations if the
guard fails; do not remove or weaken the guard.

The Core renderer does not mount the web frontend's environment badges or
favicon manager in any app mode. Desktop environment/backend information is
shown by the native titlebar instead, so do not add a second badge below the
logo or favicon links to the renderer layout during conflict resolution.

Core-only `/core` routes do not expose page sharing because they have no public
browser equivalent. On other shareable routes, Electron uses `BASE_ENDPOINT`
for public links and shows a globe-labeled `Open in 6529.io` instead of the
redundant `Open in 6529 Desktop` action; the public page opens in the system
browser.

⚠️ Note: there might be conflicts that need resolving

#### Packages

Renderer dependencies are installed from `renderer/package.json`.  
After pulling frontend changes (or on a fresh clone), run:

```bash
6529 install
```

##### Checklist

- start from latest `main`
- checkout branch `pull-web`
- merge `main` into `pull-web`
- run `6529 pull-web`
- resolve conflicts
- keep the root package version and related version metadata identical to current `main`; never bump the desktop version on `pull-web`
- run `6529 install`
- update `tailwind.config.js` with any incoming changes from `renderer/tailwind.config.js`
- merge any relevant `renderer/next.config.ts` changes into root `next.config.ts`
- ensure `renderer/next.config.ts` is removed; this repo uses the root Next config overlay
- run `6529 run guard:desktop-renderer-contract`

### Running locally - dev

Use:

```bash
6529 install
6529 run dev
```

or if running on a Windows machine:

```bash
6529 install
6529 run dev-win
```

Optional dependency security check:

```bash
6529 run audit-deps
```

The `6529` shim is repo-scoped. After bootstrap it is only injected while your current working directory is inside this repository tree; it is not intended to become a machine-global command.

CI and GitHub Actions now use the same root pnpm flow. There is no separate
npm bootstrap path for Windows signing or CloudFront invalidation jobs.

Normal desktop builds run the Core-owned Electron test suite before compiling
the renderer. That suite includes a contract test outside `renderer/`, so a
future frontend subtree sync cannot silently remove desktop authentication or
modal-escape behavior, hide Core wallet prompts behind authentication, accept a
late cancelled signature, cross-wire Core wallet addresses, or reintroduce
global application UI on the isolated browser connector. It also preserves the
shared responsive chooser/request envelope, its required connection-context
nesting, a provider-independent route error fallback, compact Core wallet
active/switch states, fixed request actions, and public-origin page sharing in
Electron.

## Signed posts and encrypted messages

Desktop dev and distribution commands enable signed posts, encrypted DMs and
approved app device grants for both Live and Test backends, matching frontend
production. The shared feature flags are baked into the renderer and native
public runtime; production CSP permits the verified MLS WebAssembly module.
A rebuild is required for an installed app to receive these settings.

Core seed wallets and the browser wallet connector support EIP-712 app grants,
including v2 grants that name MLS ciphersuites as a `uint16[]` set. Encrypted DMs
use MLS 0x004E (AES-256), and the Core wallet prompt labels the suites it signs.
Setup remains explicit: enabling the feature does not enroll wallets or devices
without consent. Connection sharing carries ciphertext through native auth;
the unlock secret stays in the private link fragment and refresh tokens stay
in the main process. On the production website, Connect Device cannot yet
enable Signed Posts and Encrypted DMs on Desktop. That option rolls out after
a compatible Desktop version is available.

The renderer remembers its first successfully bound port (`renderer_port` in
its existing store). Later launches prefer that origin for device keys and
local encrypted history, retaining the saved port if it is temporarily busy.
Desktop always binds its own loopback server; it never adopts another app's
listener. Existing native profile recovery remains active on fallback ports.
That recovery restores accounts, not origin-bound encryption keys: keys and
history remain at their original origin and become available on returning to
it. Do not re-enroll on a temporary fallback just to recover existing history.

Encrypted desktop notifications contain no sender, message text or image.
Clicking one restores/focuses the existing main window and opens the chat;
foreign navigation targets fall back to Notifications.

## Moving to 6529 Desktop

6529 Desktop replaces Classic (6529 decision D256). The last Classic update
says so in a notice and lets seed-wallet users take their keys out.

- **Notice.** Select **View details** on the banner to open the notice. It marks
  this as the last planned update and links to the 6529 Desktop download.
  Sign in with the same wallet to keep your identity,
  waves and drops. Classic's seed wallets, local IPFS files, pins and any
  legacy indexing data stay on this computer. Classic must be running with
  local IPFS enabled to serve its files. Closing the notice leaves the banner
  visible. **Remind me later** hides it for three days and shows the yellow
  desktop button. Select that button to reopen the notice.
  The wallet lines and **Export Wallets** appear only when the user has
  Classic seed wallets. Standalone routes, including the browser connector,
  do not show it.
- **Saved wallets.** Open **Wallets** to unlock, use, or export the wallets
  already saved in Classic. Set up new wallets in a browser or mobile wallet
  app and connect them to 6529 Desktop.
- **Encrypted keystore file.** On a wallet's page, **Save encrypted file** asks
  for the wallet password and a new file password (printable ASCII, 12-256
  characters, typed twice). The main process checks the wallet password, shows
  a native warning and Save dialog, then writes a Web3 Secret Storage v3 file
  (scrypt N=2^17, r=8, p=1; aes-128-ctr; lowercase `crypto`, no `x-ethers`),
  checked by decrypting it again, under geth's `UTC--<time>--<address>.json`
  name. On macOS and Linux the file gets mode 0600 before anything is written
  to it; on Windows, and on drives that do not keep Unix modes (FAT or exFAT
  USB sticks, network shares), it takes the folder's or the drive's
  permissions. When replacing a file, Classic writes and syncs a new file
  beside the destination before renaming it over the original. A failed
  replacement leaves the original backup intact. The renderer receives only
  the file name.
- **Recovery phrase and private key.** Each is shown once in its own dialog
  after the wallet password and the native warning, with copy/cut/drag/context
  menu blocked on the whole page. The phrase dialog has no copy button and
  closes with **Done** after confirming the words were written down. Both
  warn 30 seconds before closing. **More time** restarts the five-minute
  timer. Minimizing or hiding the window closes the dialog immediately.
  Opening it again requires the wallet password.
- **No clipboard by default.** The phrase cannot be copied. The private key
  dialog's **Copy private key** needs a confirmation; the main process clears
  the clipboard after a minute or at quit if it still holds the key.
  The old plain-text recovery file download is gone.
- **Screen capture.** The main process asks Windows and macOS to keep the
  window out of screenshots and screen sharing before it returns a phrase or
  private key to the page, and allows capture again only after the last one
  has closed, the page has drawn without it while visible, and a short delay
  has passed; a minimized or hidden window stays protected until it is back on
  screen. A reload or navigation resets it, with capture allowed again a few
  seconds later (Linux ignores all of this).

Users without seed wallets see only the notice.

The native reveal, keystore warning, and Save dialogs currently use English
for every locale, so users may miss safety instructions in their preferred
language. The Classic maintainers own this localization follow-up. Pass the
selected locale through the wallet IPC bridge and resolve the native copy
from a shared message table.

## Building and Publishing

For the separate 6529 Validator Companion app, see [Companion release signing](.github/companion-signing/README.md).

Publish the first Desktop release with encrypted DMs only after the C+ backend
and web releases are live in production. The
[C+ release checklist](renderer/ops/workstreams/e2ee-suite-0x004e/release-checklist.md#23-desktop-and-phone-within-1-day-of-web-live)
calls for releasing Desktop within one day of the web release.

> ⚠️ **IMPORTANT:** Before building and publishing a new version of the app, make sure to **update the version in `package.json`**.
> If you skip this step, the previous version may be overwritten and the `electron-updater` will not function correctly.

Perform that version update only on an explicitly requested release branch
created from `main` and named for the version. Release from that branch, then
merge it back to `main`. Never update the desktop version as part of a
`pull-web` renderer sync; `pull-web` must retain the version from current
`main`.

### Desktop Backend Targets

Desktop distribution scripts take an optional backend target argument:

- default or `live`: use the live backend
- `test`: use the staging/test backend

The backend target is separate from the app environment (`local`, `staging`, or
`production`). The app environment still controls the package config, protocol
scheme, update channel, and splash/titlebar app label. The backend target
controls the canonical public web origin, API and WebSocket endpoints, plus the
staging access header when building against Test. The embedded renderer still
runs on localhost; public page sharing uses the canonical web origin instead of
exposing that internal address.

Live backend:

```bash
BASE_ENDPOINT=https://6529.io
API_ENDPOINT=https://api.6529.io
WS_ENDPOINT=wss://ws.6529.io
```

Test backend:

```bash
BASE_ENDPOINT=https://staging.6529.io
API_ENDPOINT=https://api.staging.6529.io
WS_ENDPOINT=wss://ws.staging.6529.io
```

Examples:

```bash
6529 run dev                     # Dev app, Live backend; label: Dev / Live
6529 run dev test                # Dev app, Test backend; label: Dev / Test
6529 run dist-mac-local          # Local app, Live backend; label: Local / Live
6529 run dist-mac-local test     # Local app, Test backend; label: Local / Test
6529 run dist-mac-staging        # Staging app, Live backend; label: Staging / Live
6529 run dist-mac-staging test   # Staging app, Test backend; label: Staging / Test
6529 run dist-mac-production     # Production app, Live backend; no label suffix
```

Mac staging/production commands package without electron-builder's automatic
publication, then run `scripts/mac-release.cjs`. The shared local/GitHub publisher
deduplicates the manifest, verifies every final ZIP/DMG hash and size, requires its blockmap,
uploads artifacts with the AWS CLI (multipart for large files), and conditionally
writes `latest-mac.yml` last. The previous manifest is retained under
`mac/manifest-backups/`; a concurrently changed feed is never overwritten.
The AWS CLI and the normal S3 credentials are required for publishing.
In GitHub Actions the release workflows sign in through the GitHub OIDC role in
the repository variable `AWS_RELEASE_ROLE_ARN` (release paths in `6529bucket`
and the release CloudFront invalidation only; no stored access keys). The role
accepts runs from `main` and `v*` release branches.
These staging/production commands always publish, as before; use the Local
or architecture-specific production targets for packaging without publication.
Run only one Mac publisher per environment at a time. The ETag protects the
manifest, not the artifact keys: same-version rebuilds deliberately replace
versioned files, so concurrent publishes of the same version can overwrite each
other's ZIP/DMG before a conflicting manifest write is rejected. A manifest
backup alone cannot restore overwritten artifacts.

The app bundle requires macOS 13+, while the updater manifest uses Darwin
`22.0.0` because electron-updater compares against `os.release()`. Keep these
requirements aligned when raising the minimum. The publisher emits a separate
`minimumMacOSVersion` for download-page display; Darwin/macOS mappings are
explicit because macOS 26 uses Darwin 25. Unknown mappings fail closed until
verified. Existing feeds without this display field use known mappings in FE.
To retry publication of an
already completed local build without rebuilding:

```bash
6529 exec node scripts/mac-release.cjs publish electron-builder.production.json 0.3.16 dist/latest-mac.yml dist
```

Use the build's actual version and staging config when appropriate. The frozen
production `mac/latest-macos-12.yml` is a separate **download-only** feed for
the last Monterey-compatible release (0.3.15 Intel/Apple silicon DMGs). Normal
publishing never regenerates or overwrites it; do not configure the app's
auto-updater to use it. The Apps page reads current/legacy feeds independently,
so new releases appear without a frontend deployment. `publish-links` also
writes `links/<version>.json` with optional Arweave mirrors, alongside the
existing HTML pages. Catalog entries include the artifact SHA-512;
CloudFront-only republishing retains a mirror only when that hash still matches.
Older entries without hashes lose their optional mirror until Arweave publication
recreates it. Failed/missing mirror metadata does not block downloads.

Production app builds must not target the Test backend. Commands such as
`6529 run dist-mac-production test` fail immediately before build work starts.
The same optional `live`/`test` argument applies to the Windows, macOS, and
Linux `dist-*` scripts.

Distribution targets prepare the Kubo binaries and matching IPFS WebUI before
building. `config/kubo.json` pins the binary checksums, WebUI release/CID,
archive SHA-256 and size. Verified cached files are reused; missing binaries
require the AWS CLI but no AWS credentials (public S3 downloads use
`--no-sign-request`), and a missing WebUI archive is fetched from its
official GitHub release. `6529 ci` installs npm dependencies but does not fetch
these resources. For development without packaging, prepare them explicitly:

```bash
6529 exec node scripts/download-kubo.cjs mac  # or win / linux
```

The WebUI CAR is packaged outside ASAR. After the IPFS daemon has started and
finished any repository migration, the app imports and recursively pins the
matching UI if it is not already pinned. MyIPFS therefore loads local files
without needing DHT discovery or a peer to serve the interface. Existing user
pins are not removed. WebUI setup errors are logged without disabling an
otherwise running daemon or its file operations. CI-only `check-linux-staging`
leaves resource downloads to an unconditional workflow step, including on PRs
without AWS secrets. Downloaded binaries and the WebUI are ignored build inputs,
not tracked Git/LFS assets; preparing them does not dirty the checkout.
Test fresh profiles and upgrades on disposable copies:
normal Local, Staging and Production launches can share the same user data.

### Desktop headings

Desktop-owned top-level page titles use the same typography as FE Network
page titles: semibold near-white, 22px below 640px and 26px from 640px up.
Only those page titles lose the muted-prefix/bold-suffix treatment. Section
headings, labels, wallet cards, body copy and the IPFS WebUI retain their styling.

### Optional local IPFS node

Desktop → About (`/core/core-info`) has an **Enable local IPFS node** switch.
It defaults to on and is saved in the current user-data profile. Changes take
effect only after fully quitting and reopening the app, not after refreshing
the renderer or closing a window while the app remains in the background.
The compact panel keeps a stable status/action row when the preference changes.
**Restart now** restarts the app with the same profile. It gives active
Legacy Data operations and IPFS shutdown time to finish before relaunching.
Saving alone never restarts the app. More details expands the explanation. When IPFS is off, the
My IPFS menu item shows an Off badge and links directly to this setting.

When disabled, the app does not initialize, migrate, configure, attach to or
start Kubo. Public IPFS media uses the remote resolver; My IPFS/local file and
pinning operations are unavailable. The existing `ipfs-repo`, files and pins
are not deleted. Re-enabling and restarting uses the same repository. This is
not a repository downgrade or backup mechanism, and public resolvers cannot
serve content available only on the stopped local node. Local, Staging and
Production builds sharing a user-data profile also share this preference.

The new settings copy currently falls back to English in untranslated locales;
see the [desktop IPFS localization follow-up](ops/workstreams/desktop-ipfs-localization.md).

Test backend builds require a local staging access key:

```bash
# .env.local, never committed
STAGING_API_KEY=your-staging-access-key
```

`.env.local` is gitignored. The key is baked only for `test` backend builds.
For desktop builds it is written to Electron's private main-process runtime
config, not the renderer/public runtime bundle. Live backend builds
intentionally omit `STAGING_API_KEY`, even if it exists in the local shell or
`.env.local`.

Public GIF provider keys are read from local environment variables and baked
into the renderer runtime config for desktop builds. `config/public-runtime.json`
keeps an empty placeholder for the Giphy key and remains the tracked fallback for
non-secret public defaults. Keep real GIF key values in `.env`, never in
`config/public-runtime.json`. Keep `.env.local` for machine-specific local-only
values such as `STAGING_API_KEY`. Both root `.env` and `.env.local` are
gitignored:

```bash
# .env, never committed
GIPHY_API_KEY=your-giphy-api-key
```

### SQLite

This project uses `better-sqlite3`, which ships a prebuilt N-API binary for each platform, so nothing needs rebuilding when you switch between Electron versions or build platforms. afterPack keeps only the target platform's binary in the app.


Use the following steps to build for each platform:

### Windows

#### Build

Staging

```
6529 run dist-win-staging-upload
```

Production

```
6529 run dist-win-production-upload
```

The above commands will:

- build the project (renderer + electron-src)
- run `electron-builder` which will create Windows related artifacts
- upload artifacts to S3 at location `6529bucket/6529-staging-core-app/win-unsigned/` or `6529bucket/6529-core-app/win-unsigned/`

#### Sign

Use [**Build All Platforms** GitHub workflow](https://github.com/6529-Collections/6529-core/actions/workflows/build-all-platforms.yml)

- Branch: select `main` or a `v*` release branch at the commit that built the unsigned ZIPs
- Environment: select between Staging or Production
- Version: type version to build (must match the new version in package.json)
- Flow: Sign Windows

### MacOS

Staging

```
6529 run dist-mac-staging
```

Production

```
6529 run dist-mac-production
```

Packaged versions: arm64 (silicon), x64 (intel)

### Linux

Use [**Build All Platforms** GitHub workflow](https://github.com/6529-Collections/6529-core/actions/workflows/build-all-platforms.yml)

- Branch: select your branch
- Environment: select between Staging or Production
- Version: type version to build (must match the new version in package.json)
- Flow: Linux

### GitHub Actions release flow

Run [**Build 6529 Desktop**](https://github.com/6529-Collections/6529-core/actions/workflows/build-all-platforms.yml)
from `main` or a `v*` release branch. Use the version in `package.json`.

See the [desktop release workflow diagrams](ops/diagrams/desktop-release-workflow.md)
for all dispatch options and when each one publishes an update.
