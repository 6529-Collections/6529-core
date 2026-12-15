# Get started with 6529 Desktop Classic

Parent: [6529 Desktop](README.md)

Install Classic from [6529 Apps](https://6529.io/about/6529-apps) and open the
desktop menu using the monitor icon. **Wallets** lets you create or import a
wallet for signing. **About** shows the app version, ports, update controls,
and App Logs. **Local Services** includes My IPFS and 6529 Validator.

Classic has retired the ETH Transactions and TDH Calculation screens. The
standalone [6529 Validator](https://6529.io/validator) performs independent
daily TDH verification.

## Legacy indexing data

If you upgraded from a build that indexed Ethereum locally, open
**About → Local Storage**. **Export legacy data** saves the old transaction,
NFT, delegation, and TDH tables to a separate SQLite file for archival use.
Wallet records and saved RPC settings are excluded. Export to a new file on
your local drive before moving the archive to a removable drive.

**Clear legacy data** asks for confirmation, deletes the retired data and
indexing settings, and compacts the database to reclaim disk space. Existing
wallets, profiles, and local services are kept. If compaction is interrupted,
return to this page to retry it. Fresh installs have no legacy data to clear.

- [Wallets, IPFS, updates, and logs](feature-wallets-ipfs-and-about.md)
- [Sign with your browser wallet](feature-browser-wallet-signing.md)

### Localization follow-up

The save and clear-confirmation dialogs are native Electron dialogs with
English copy. The panel follows the browser locale, so those dialogs may
appear in English for users with another locale. The Classic desktop
maintainers can localize the dialogs when main-process locale support is
available. Keep confirmation text owned by the main process.
