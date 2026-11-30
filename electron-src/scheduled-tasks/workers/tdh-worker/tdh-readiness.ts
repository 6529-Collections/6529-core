import { NFT_DELEGATION_FREEZE_BLOCK } from "../../../../electron-constants";

export function getTdhCheckpointWaitingMessage(
  targetBlock: number,
  transactionsBlock: number,
  nftDelegationBlock: number,
): string | null {
  if (transactionsBlock < targetBlock) {
    return `Waiting for Transactions to reach block ${targetBlock} — currently ${transactionsBlock}`;
  }
  const delegationTarget = Math.min(targetBlock, NFT_DELEGATION_FREEZE_BLOCK);
  if (nftDelegationBlock < delegationTarget) {
    return `Waiting for NFTDelegation to reach block ${delegationTarget} — currently ${nftDelegationBlock}`;
  }
  return null;
}
