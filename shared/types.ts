export interface ISeedWallet {
  name: string;
  address: string;
  address_hashed: string;
  mnemonic: string;
  private_key: string;
  imported: boolean;
}

export enum BROWSER_CONNECTOR {
  CHROME,
  FIREFOX,
  BRAVE,
}

export interface SeedWalletRequest {
  requestId: string;
  from: string;
  chainId: number;
  method: string;
  params: any[];
}

export type SeedWalletRequestResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly code: "rejected" | "failed"; readonly message: string };

export interface LogLine {
  id: number;
  content: string;
}
