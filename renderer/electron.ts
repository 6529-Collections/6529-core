import { ISeedWallet } from "@/shared/types";
import {
  ADD_SEED_WALLET,
  DELETE_SEED_WALLET,
  GET_SEED_WALLET,
  GET_SEED_WALLETS,
  IMPORT_SEED_WALLET,
} from "../electron-constants";

export async function getSeedWallets(): Promise<{
  error: boolean;
  data: ISeedWallet[];
}> {
  if (typeof window === "undefined") return { error: true, data: [] };
  const data = await window.api.sendSync(GET_SEED_WALLETS);
  return data;
}

export async function getSeedWallet(address: string) {
  const data = await window.api.sendSync(GET_SEED_WALLET, address);
  return data;
}

export async function createSeedWallet(name: string, password: string) {
  const data = await window.api.sendSync(ADD_SEED_WALLET, name, password);
  return data;
}

export async function importSeedWallet(
  name: string,
  pass: string,
  address: string,
  mnemonic: string,
  privateKey: string
) {
  const data = await window.api.sendSync(
    IMPORT_SEED_WALLET,
    name,
    pass,
    address,
    mnemonic,
    privateKey
  );
  return data;
}

export async function deleteSeedWallet(address: string) {
  const data = await window.api.sendSync(DELETE_SEED_WALLET, address);
  return data;
}
