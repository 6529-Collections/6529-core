import databasePath from "../utils/databasePath";
import { encryptSeedWalletSecrets } from "./seed-wallet-secrets";
import type { SeedWalletImport } from "../../shared/wallet-passwords";

import { ethers } from "ethers";
import { SeedWallet } from "./entities/ISeedWallet";
import { DataSource } from "typeorm";
import Logger from "electron-log";
import { BetterSqlite3ConnectionOptions } from "typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions";

let AppDataSource: DataSource;

const baseDataSourceParams: BetterSqlite3ConnectionOptions = {
  type: "better-sqlite3",
  database: databasePath,
};

export async function addSeedWallet(
  name: string,
  pass: string
): Promise<string | undefined> {
  const seedWallet = await prepareSeedWallet(name, pass);
  await AppDataSource.manager.save(seedWallet);
  return seedWallet.address;
}

export async function importSeedWallet(
  name: string,
  pass: string,
  address: string,
  mnemonic: string,
  privateKey: string
): Promise<void> {
  const seedWallet = await prepareSeedWallet(name, pass, { address, mnemonic, privateKey });
  await AppDataSource.manager.save(seedWallet);
}

export async function prepareSeedWallet(
  name: string,
  pass: string,
  source?: SeedWalletImport,
): Promise<SeedWallet> {
  let details = source;
  if (!details) {
    const wallet = ethers.Wallet.createRandom();
    details = {
      address: wallet.address,
      mnemonic: wallet.mnemonic!.phrase,
      privateKey: wallet.privateKey,
    };
  }
  const { address, mnemonic, privateKey } = details;
  const secrets = await encryptSeedWalletSecrets(
    address,
    mnemonic,
    privateKey,
    pass
  );

  const seedWallet = new SeedWallet();
  seedWallet.address = address;
  seedWallet.address_hashed = secrets.address_hashed;
  seedWallet.name = name;
  seedWallet.mnemonic = secrets.mnemonic;
  seedWallet.private_key = secrets.private_key;
  seedWallet.imported = Boolean(source);
  return seedWallet;
}

export async function insertSeedWallet(wallet: SeedWallet): Promise<void> {
  // Setup with Keychain provisions a new local wallet and must not replace a row.
  await AppDataSource.manager.insert(SeedWallet, wallet);
}

export async function getSeedWallets(): Promise<SeedWallet[]> {
  return await AppDataSource.manager.find(SeedWallet);
}

export async function getSeedWallet(
  address: string
): Promise<SeedWallet | null> {
  return await AppDataSource.manager.findOne(SeedWallet, {
    where: { address },
  });
}

export async function deleteSeedWallet(address: string): Promise<void> {
  await AppDataSource.manager.delete(SeedWallet, { address });
}

export const initDb = async () => {
  try {
    AppDataSource = new DataSource({
      ...baseDataSourceParams,
      entities: [SeedWallet],
      synchronize: true,
    });
    await AppDataSource.initialize();
    Logger.info("Database connection established");
  } catch (error) {
    Logger.error("Error during Data Source initialization:", error);
  }
};
