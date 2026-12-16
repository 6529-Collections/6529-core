import databasePath from "../utils/databasePath";
import { SeedWallet } from "./entities/ISeedWallet";
import { DataSource } from "typeorm";
import Logger from "electron-log";
import { BetterSqlite3ConnectionOptions } from "typeorm/driver/better-sqlite3/BetterSqlite3ConnectionOptions";

let AppDataSource: DataSource;

const baseDataSourceParams: BetterSqlite3ConnectionOptions = {
  type: "better-sqlite3",
  database: databasePath,
};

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
