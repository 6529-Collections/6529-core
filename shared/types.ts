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

export enum ScheduledWorkerStatus {
  IDLE,
  DISABLED,
  STARTING,
  STOPPED,
  RUNNING,
  COMPLETED,
  THROTTLED,
  ERROR,
}

export enum ScheduledWorkerNames {
  TRANSACTIONS_WORKER = "transactions-worker",
  NFT_DELEGATION_WORKER = "nftdelegation-worker",
  NFTS_WORKER = "nfts-worker",
  TDH_WORKER = "tdh-worker",
}

export enum ScheduledWorkerDisplay {
  TRANSACTIONS_WORKER = "Transactions",
  NFT_DELEGATION_WORKER = "Ethereum delegation snapshot",
  NFTS_WORKER = "NFTs",
  TDH_WORKER = "TDH",
}

export enum TransactionsWorkerScope {
  RECALCULATE_OWNERS,
  RESET_TO_BLOCK,
  RECONCILE,
}

export const TRANSACTIONS_START_BLOCK = 13360860;

export interface LogLine {
  id: number;
  content: string;
}

export interface PaginatedResponseLocal<T> {
  page: number;
  total: number;
  totalPages: number;
  data: T[];
}
