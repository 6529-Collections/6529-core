export type WalletPasswordError =
  | "unavailable"
  | "busy"
  | "cancelled"
  | "not-saved"
  | "invalid-password"
  | "wallet-setup-failed"
  | "keystore-password-invalid"
  | "failed";

export type WalletPasswordResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: WalletPasswordError };

export type WalletRecoveryField = "mnemonic" | "privateKey";

export interface WalletRecoveryResult {
  readonly mnemonic?: string;
  readonly privateKey?: string;
}

/** A saved keystore file. Only its name comes back, never key material. */
export interface WalletKeystoreExport {
  readonly fileName: string;
}

export interface SeedWalletImport {
  readonly address: string;
  readonly mnemonic: string;
  readonly privateKey: string;
}

/** Saved passwords stay in main. A password typed by the user may be sent to main. */
export interface ElectronWalletPasswords {
  isAvailable(): Promise<boolean>;
  generate(): Promise<WalletPasswordResult<string>>;
  hasSavedPassword(address: string): Promise<boolean>;
  prepareUnlock(address: string, attempt: string): Promise<WalletPasswordResult<null>>;
  cancelUnlock(attempt: string): Promise<void>;
  unlock(
    address: string,
    password?: string,
    savedPasswordAttempt?: string,
  ): Promise<WalletPasswordResult<null>>;
  lock(): Promise<void>;
  /**
   * The recovery phrase or private key, after the wallet password and a
   * native warning. Main turns on screen-capture protection before it
   * returns the secret; call `releaseWindowProtection` once for every
   * successful result, when that secret has left the screen.
   */
  recover(
    address: string,
    field: WalletRecoveryField,
    password: string,
  ): Promise<WalletPasswordResult<WalletRecoveryResult>>;
  /**
   * Saves an encrypted keystore (v3) file of the wallet's private key, after
   * the wallet password, a native warning and a native Save dialog. The key
   * stays in main.
   */
  exportKeystore(
    address: string,
    walletPassword: string,
    filePassword: string,
    confirmation: string,
  ): Promise<WalletPasswordResult<WalletKeystoreExport>>;
  /**
   * Copies a revealed private key; main clears the clipboard after a minute
   * if it still holds it. False when the text is not a private key.
   */
  copyPrivateKey(privateKey: string): Promise<boolean>;
  /**
   * A secret `recover` returned has left the screen. Main allows screen
   * capture again once no secret is on screen.
   */
  releaseWindowProtection(): Promise<void>;
  offerSave(
    address: string,
    password: string,
  ): Promise<WalletPasswordResult<boolean>>;
  setupWithKeychain(
    name: string,
    password: string,
    source?: SeedWalletImport,
  ): Promise<WalletPasswordResult<null>>;
  forget(address: string): Promise<WalletPasswordResult<null>>;
}
