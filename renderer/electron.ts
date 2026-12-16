import { ISeedWallet } from "@/shared/types";
import {
  DELETE_SEED_WALLET,
  GET_SEED_WALLET,
  GET_SEED_WALLETS,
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

export async function deleteSeedWallet(address: string) {
  const data = await window.api.sendSync(DELETE_SEED_WALLET, address);
  return data;
}
