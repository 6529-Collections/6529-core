# Get started with 6529 Desktop Classic

Parent: [6529 Desktop Classic](README.md)

Install Classic from [6529 Apps](https://6529.io/about/6529-apps) and open the
desktop menu using the monitor icon. **Wallets** lets you create or import a
wallet for signing. **About** shows the app version, ports, update controls,
and App Logs. **Local Services** includes My IPFS and 6529 Validator.

Classic has retired local Ethereum indexing and TDH calculation. The old
**ETH Transactions** and **TDH Calculation** pages now open **About**.
Profile TDH comes from 6529.io. The standalone
[6529 Validator](https://6529.io/validator) performs independent daily TDH
verification.

## Legacy indexing data

Upgrading keeps the old index on disk until you choose to clear it. If you have
an old index, **About → Legacy Data** shows the approximate disk space it uses.
The section appears after Classic checks the database. Fresh installs have no
legacy data to clear.

1. To keep an archive, select **Export** and choose a location and a new file
   name in the Save dialog. The SQLite archive includes old transaction, NFT,
   delegation, and TDH tables. Wallet records and saved RPC settings are
   excluded. If the destination drive is unsupported, save to a folder on
   your internal drive and move the finished archive.
2. Select **Clear data**, then **Clear legacy data** in the confirmation dialog.
   Classic permanently removes the old index and its settings, compacts the
   database, and reports the space reclaimed. Wallets, profiles, and local
   services are kept. If compaction is interrupted, return to **Legacy Data**
   and select **Retry compaction**.

### Keeping a rollback backup

**Export** creates an archive for inspecting the retired data. To keep a
rollback copy, fully quit Classic before copying the entire `database.sqlite`
and any matching `-wal` or `-journal` files to a private folder. Restore the
matching set together with Classic fully quit. Restoring that backup replaces
later database changes. Viewing the old indexing pages requires a Classic
build that still includes them.

- [Wallets, IPFS, updates, and logs](feature-wallets-ipfs-and-about.md)
- [Sign with your browser wallet](feature-browser-wallet-signing.md)

### Localization follow-up

The save and clear-confirmation dialogs are native Electron dialogs with
English copy. The panel follows the browser locale, so those dialogs may
appear in English for users with another locale. The Classic desktop
maintainers can localize the dialogs when main-process locale support is
available. Keep confirmation text owned by the main process.
