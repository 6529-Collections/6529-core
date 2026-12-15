export interface LegacyStorageResult {
  status: {
    hasLegacyData: boolean;
    canExport: boolean;
    compactionPending: boolean;
    estimatedBytes: number;
  };
  export: { fileName: string } | { error: "unsupportedDestination" };
  clear: { reclaimedBytes: number };
}
