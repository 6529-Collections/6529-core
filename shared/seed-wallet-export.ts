// Rules for exporting a Classic seed wallet, shared by the renderer (for
// immediate feedback) and the main process (which enforces them).

/** Shortest password accepted for an exported keystore file. */
export const KEYSTORE_PASSWORD_MIN_LENGTH = 12;
/** Longest password accepted for an exported keystore file. */
export const KEYSTORE_PASSWORD_MAX_LENGTH = 256;

export type KeystorePasswordProblem =
  | "too-short"
  | "too-long"
  | "characters"
  | "edge-space"
  | "mismatch";

// Printable ASCII, space included. Wallets disagree on Unicode normalisation
// (ethers applies NFKC, geth and ethereumjs-wallet use the raw bytes), so a
// password outside ASCII could open the file in one wallet and not another.
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * The first problem with a chosen keystore file password and its
 * confirmation, or null when both are acceptable.
 */
export function checkKeystorePassword(
  password: unknown,
  confirmation: unknown,
): KeystorePasswordProblem | null {
  if (typeof password !== "string") return "too-short";
  if (!PRINTABLE_ASCII.test(password)) return "characters";
  if (password.length < KEYSTORE_PASSWORD_MIN_LENGTH) return "too-short";
  if (password.length > KEYSTORE_PASSWORD_MAX_LENGTH) return "too-long";
  if (password.trim() !== password) return "edge-space";
  if (confirmation !== password) return "mismatch";
  return null;
}

/** A private key exactly as Classic stores it: 0x and 64 hex digits. */
export function isPrivateKeyText(value: unknown): value is string {
  return typeof value === "string" && /^0x[0-9a-fA-F]{64}$/.test(value);
}

/** How long a copied private key stays on the clipboard. */
export const PRIVATE_KEY_CLIPBOARD_CLEAR_MS = 60_000;
