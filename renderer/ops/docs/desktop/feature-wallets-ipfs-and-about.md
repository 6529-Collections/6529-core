# Desktop Wallets, IPFS, and About

Parent: [Desktop index](README.md)

## Overview

6529 Desktop wallets handle local signing, My IPFS opens the bundled content node, and
About exposes updates and diagnostics. They are independent tools; no wallet
secret is required to index transactions or calculate TDH.

## Location in the Site

These controls live inside the installed desktop application under the
**6529 Desktop** sidebar menu. Desktop-only routes are not public website links.

## Entry Points

Open the monitor icon in the app sidebar. If a control described here is absent,
check your installed version under **6529 Desktop > About**; a mobile or browser
session does not expose 6529 Desktop workers.

## User Journey

### Create, import, and connect a 6529 Desktop wallet

Open 6529 Desktop > Wallets for 6529 Desktop wallets stored on this computer. These are separate from mobile App Wallets and from connecting an external wallet or sharing a website login session.

Create Wallet opens Create New Wallet: choose a name and password and select Create. 6529 Desktop generates a wallet and stores its private key and recovery phrase encrypted with that password in the local database.

Import Wallet offers Mnemonic (the current form accepts 12 words) or Private Key. Enter it only in the trusted local app, Validate, check the resulting address, then Import Wallet with a name and password. Never send a phrase, key, or password to the help bot.

On macOS, **Generate** fills the password field during setup. Use **Create & Save to Keychain** or **Import & Save to Keychain** to keep the generated password masked and save it in this Mac’s Keychain. Choosing **Save it myself** lets you reveal or copy the password and confirm you’ve backed it up. When the connected wallet unlock dialog opens, authenticate with macOS to fill the saved password, then choose **Unlock**. You can cancel the macOS prompt and type the wallet password manually. Choose **Wallet settings** on the wallet details page and select **Forget saved password** to remove it from Keychain. Deleting the wallet also removes its saved password.

Use the 6529 Desktop wallet connector in the wallet connection flow to select a saved wallet and unlock it when prompted. Review signature/transaction requests before approving; an unlocked wallet and an authenticated 6529 session are distinct states.

Wallet details show the address and password-protected recovery controls. **Save encrypted file** creates a keystore containing the private key, protected by a new file password. Keep the file and its password separately. **Show recovery phrase** displays the words for you to write down. Wallets imported from a private key have no recovery phrase.

### Move a wallet from Classic to 6529 Desktop

The Classic notice links to the 6529 Desktop download and offers **Export wallets** when you have wallets stored in Classic. Open a wallet from that list and use its recovery controls. Wallet secrets stay on this device until you export or back them up yourself. **Remind me later** hides the notice for three days. Use the desktop icon in Classic’s title bar to reopen it at any time.

Delete removes the saved local wallet record after confirmation; disconnect first if it is the currently connected wallet. It does not erase the Ethereum address or move on-chain funds. There is no documented bot/password-recovery service; the bot cannot decrypt or recover a forgotten wallet password.

A 6529 Desktop wallet is optional for node indexing and TDH calculation. You can run workers with an active RPC provider without importing any funded wallet, and connecting a wallet does not enable RPC workers.

### Explore My IPFS

6529 Desktop bundles a local IPFS daemon. My IPFS stays in a fixed menu position. It is disabled with a spinner while starting, disabled with a warning icon when unavailable, and enabled with an external-link icon when ready. It updates automatically if the node recovers later. Open it when enabled to launch its WebUI; My IPFS is separate from ETH Transactions and the Ethereum RPC Providers list.

The app uses a local IPFS API, gateway, and swarm port. Find the actual IPFS Port, IPFS RPC Port, and IPFS Swarm Port in 6529 Desktop > About; do not assume a fixed port or share a localhost URL as a public link.

The Desktop IPFS file service pins added files and keeps a named entry under /6529-Desktop in the node file system. A CID identifies content; local storage/pinning is not a promise of permanent availability or replication elsewhere.

The bundled node uses configured bootstrap peers with automatic peer discovery/routing features restricted. Do not describe it as an unrestricted network crawler, a backup of every NFT, or proof that TDH consensus has completed.

If My IPFS remains unavailable or the WebUI cannot connect, keep the app open, check About > App Logs for IPFS startup/connection errors and confirm the displayed ports. Restart the app normally if initialization failed; persistent errors need the app version, OS, and redacted log details.

The IPFS API and gateway are bound to loopback. Do not expose the local administrative API publicly, upload wallet secrets, or delete the IPFS repository to fix an unrelated TDH mismatch. IPFS storage and Ethereum transaction indexing are separate concerns.

## Common Scenarios

### Restore saved profiles after denying Keychain access

If you deny macOS Keychain access while Desktop is loading your saved profiles, the app opens for signed-out browsing and keeps the encrypted profiles on disk. To recover them, choose **Restart to restore profiles**, then allow access when macOS prompts you.

### Wallet backup and unlocking

6529 Desktop wallets live in 6529 Desktop > Wallets on this device. The stored private key and, when present, mnemonic are encrypted with the wallet password; a connected website profile is not a backup.

Open the saved wallet details and choose **Save encrypted file**, **Show recovery phrase**, or **Show private key**. Enter the wallet password and confirm the desktop warning. For a keystore, also set a separate file password and choose where to save it. A revealed secret warns you shortly before closing. Choose **More time** if you need to keep reading it. Never send the file, passwords, recovery phrase, or private key to the help bot.

If you cannot unlock a wallet, verify that you selected the right saved wallet and are entering its wallet password. The bot cannot inspect the wallet, bypass encryption, reset its password, or recover missing secrets.

If you have an independent recovery phrase or private-key backup, the local Import Wallet flow can restore the corresponding address; validate the address before using it. Do not delete the only local copy while investigating a password problem.

Deleting a wallet or app database is not a TDH repair step. Transaction/NFT worker recovery only needs the relevant indexed-data controls, not your wallet secrets. Keep independently recoverable wallet backups before any app-data removal.

### Show or hide the local Validator

When Desktop detects the installed 6529 Validator, the title bar shows its health. Select the badge to see the Validator version, today's signing status and, when available, the next signing time in UTC and today's result name and picture. Choose **Open 6529 Validator** in the popover to open or focus the standalone app. Click outside the popover or press **Escape** to dismiss it.

In **6529 Desktop > About**, turn off **Show 6529 Validator** to hide the title bar badge and its update notices. The preference is on by default and saved on this computer across restarts. The separate Validator continues to run and sign when hidden. If Validator is missing, About shows **Get 6529 Validator** in place of the switch and opens the download page in your browser.

Under **6529 Desktop > Local Services**, choose **6529 Validator** to launch the installed app or **Get 6529 Validator** to open its download page. This menu is available with the title bar badge hidden.

- **Stopped** means the service is off. **Not answering** means Desktop could not read its status. Open Validator to start it or check its status. If Desktop has no Validator installation to show, the badge is absent.
- **Getting ready** means Validator is preparing or catching up. **Not signing yet** means it is running without signing. **Paused** means signing is on hold. Open Validator to check what it is waiting for or to resume signing.
- **Update available** signals a newer release. **Update needed** calls for action. **Needs attention** is another issue to check in Validator.
- If **Open 6529 Validator** fails, the popover shows an error. You can launch the standalone app from your system's app list.

### App version, updates, and diagnostics

In the desktop title bar, select **App info**, then **Check for updates**. The dialog shows **Checking for updates…** followed by **No updates found** or an available-update message. If the check fails, select **Check for updates** to try again. The app shows the download action in its update notice.

In 6529 Desktop Classic, open **6529 Desktop Classic > About** in the sidebar for the installed version, OS/architecture, app scheme, app port, IPFS ports, updater status, and App Logs. Opening this page checks for updates and shows any download or installation progress.

When Electron detects a new desktop version, an Update rocket appears above
Search in the sidebar. Select it to open About and use the existing download
and install controls. It replaces the desktop update toast; it does not reload
the web page or download automatically. The App Info indicator remains available.
In local, dev, and staging builds, `?showDesktopUpdate=true` previews the sidebar
item (`showDesktopUpdateModal=true` remains supported). Production ignores these
preview parameters.

The update area shows checking, available, downloading progress, downloaded, no-update, or error states. Use the action offered for that state; the bot does not know the latest available build unless it has current release evidence.

In builds that install their own updates (after 0.1.0-rc.2), the info button in the title strip opens **About 6529 Desktop** with an **Updates** section: the running version, the update state in the app's own words (release standard states U1-U14), **Last checked**, and the buttons that apply: **Check now**, **Update now**, **Restart to update** or **Try again**. Two switches, **Check for new releases** and **Install updates automatically**, change at once; automatic installs need the first, and both are on by default. Before installing, the section shows the offered release's notes (**What's in {version}**) and links them on 6529.io. An install that cannot update by itself shows no switches and links the download page. After a release went back, **Try again** is not offered: the app does not retry that release. A later release installs by itself when **Check for new releases** and **Install updates automatically** are on; otherwise use **Update now** when it is offered. When the app does not go ahead (for example "Please wait a moment and try again." or "The last download failed. Try again after …"), the section shows its reason; nothing is retried by itself. **Restart to update** waits while a file is still uploading or a drop is still being sent in the app window, and says so. The title strip's info button carries the state's short label, with a mark when there is something to do (red only when the person must update: the running release is listed unsafe or below the minimum).

The update notice in the app window, by build:

- **0.1.0-rc.2:** 0.1.0-rc.2 runs the copy of 6529.io that was built into it, with the old update notice. When a newer version is published, that notice shows a **Download** button that does not work, and nothing published on 6529.io changes that for 0.1.0-rc.2. If you use 0.1.0-rc.2, open [https://6529.io/desktop](https://6529.io/desktop) in your browser and download the next version by hand, once.
- **Later releases:** Later releases install updates themselves: the notice offers **Download update**, shows the progress, then **Restart to update**, and offers **Try again** if a download fails. Only an app that cannot install updates itself (or cannot tell whether it can) offers **Open download page** instead, which opens the download page in your browser. You can always download a release by hand from the [download page](https://6529.io/desktop).

Use ETH Transactions > the affected worker > Logs for a worker-specific failure. Expand Advanced Options for recovery controls. Logs > Locate opens the log file location; selecting log text enables Copy Selection.

For a TDH issue include both Last Block values, the mismatched field, last calculation time, and the failing worker message. For a missing transfer include a public transaction hash and the expected block; distinguish a local-node mismatch from personal website TDH.

Share only relevant redacted diagnostic lines. Remove RPC API keys/credential URLs, passwords, private keys, and recovery phrases. The bot cannot inspect your filesystem, operate workers, or confirm the node is repaired without observations from you.

The native titlebar identifies a Live/Test backend where applicable. That backend target is distinct from TDH TestNet Mode Phase 1. Desktop-only menu controls and routes are unavailable on mobile and ordinary web browsers.

## Edge Cases

A private-key-only wallet cannot display a mnemonic it never had. A website
connection or Mobile connection transfer is not a backup of the locally saved
6529 Desktop wallet. My IPFS stays visible but disabled when the local node is starting or unavailable.
The IPFS RPC port is unrelated to the Ethereum RPC provider URL.

## Failure and Recovery

For an IPFS startup or updater error, inspect About > App Logs and report the
version, OS, and relevant redacted error. Avoid deleting local storage as a
generic remedy. For a forgotten wallet password, preserve the local copy and
use only independently backed-up recovery material in the local import flow.
The bot cannot recover the encryption password.

## Limitations / Notes

The help bot explains documented controls. It cannot read or change your local
node, confirm a repair remotely, decrypt wallets, or promise a sync duration.
Never provide it passwords, private keys, recovery phrases, or credential-bearing
RPC URLs. Use the installed app's confirmation text before a recovery action.

## Localization fallback debt

| Field                     | Current exception                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route or component        | The **Updates** section of About 6529 Desktop (`DesktopUpdatePanel`), the update notice (`DesktopAutoUpdateNotice`) and the title strip's info button label                                          |
| Untranslated surface      | Text the app reports: the state's `headline`, `note`, `label` and `cannotInstallWhy`, and the reasons it gives when it refuses an action; plus the website's `desktop.update.*` copy outside `en-US` |
| Current fallback behavior | The app's text is shown as it comes, in English (the release standard's words); the website's own copy falls back to `en-US`                                                                         |
| User impact               | 6529 Desktop users with another locale see the update states in English                                                                                                                              |
| Owner or follow-up        | 6529 Desktop (localized state text from the app) and frontend localization maintainers (`desktop.update.*` entries)                                                                                  |

## Related Pages

- [Desktop index](README.md)
- [Get started](flow-getting-started.md)
- [Workers and TDH](feature-workers-and-tdh.md)
- [Sync and recovery](troubleshooting-sync-and-recovery.md)
