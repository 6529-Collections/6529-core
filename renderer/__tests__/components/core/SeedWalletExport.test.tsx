import {
  ExportKeystoreModal,
  RecoveryPhraseDialog,
} from "@/components/core/core-wallet/SeedWalletExport";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const showToast = jest.fn();
jest.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));

const ADDRESS = "0x123456789012345678901234567890123456abcd";
const FILE_PASSWORD = "correct horse battery";
// The public BIP-39 test vector, not anyone's wallet.
const WORDS = [...Array(11).fill("abandon"), "about"];

function installBridge() {
  const exportKeystore = jest.fn();
  const protectWindow = jest.fn().mockResolvedValue(undefined);
  window.walletPasswords = {
    isAvailable: jest.fn(),
    generate: jest.fn(),
    hasSavedPassword: jest.fn(),
    prepareUnlock: jest.fn(),
    cancelUnlock: jest.fn(),
    unlock: jest.fn(),
    lock: jest.fn(),
    recover: jest.fn(),
    exportKeystore,
    copyPrivateKey: jest.fn(),
    protectWindow,
    offerSave: jest.fn(),
    setupWithKeychain: jest.fn(),
    forget: jest.fn(),
  };
  return { exportKeystore, protectWindow };
}

afterEach(() => {
  delete window.walletPasswords;
  jest.clearAllMocks();
});

async function fillKeystoreForm(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("Wallet Password"), "wallet-pass");
  await user.type(
    screen.getByLabelText("New password for the file"),
    FILE_PASSWORD
  );
  await user.type(screen.getByLabelText("New password again"), FILE_PASSWORD);
  await user.click(screen.getByRole("checkbox", { name: /different places/ }));
}

it("saves only with a valid, confirmed file password and the acknowledgement", async () => {
  const { exportKeystore } = installBridge();
  exportKeystore.mockResolvedValue({
    ok: true,
    value: { fileName: "UTC--x.json" },
  });
  const onHide = jest.fn();
  const user = userEvent.setup();
  render(
    <ExportKeystoreModal show address={ADDRESS} name="Test" onHide={onHide} />
  );
  const save = screen.getByRole("button", { name: "Save file" });
  expect(save).toBeDisabled();

  await user.type(screen.getByLabelText("New password for the file"), "short");
  expect(screen.getByText("Use at least 12 characters.")).toBeInTheDocument();
  await user.clear(screen.getByLabelText("New password for the file"));
  await user.type(
    screen.getByLabelText("New password for the file"),
    "pässwörd-is-long"
  );
  expect(
    screen.getByText(
      "Use only letters, numbers, spaces and symbols without accents."
    )
  ).toBeInTheDocument();
  await user.clear(screen.getByLabelText("New password for the file"));
  await user.type(
    screen.getByLabelText("New password for the file"),
    FILE_PASSWORD
  );
  await user.type(
    screen.getByLabelText("New password again"),
    `${FILE_PASSWORD}x`
  );
  expect(
    screen.getByText("The two new passwords do not match.")
  ).toBeInTheDocument();
  await user.clear(screen.getByLabelText("New password again"));
  await user.clear(screen.getByLabelText("New password for the file"));
  expect(save).toBeDisabled();

  await fillKeystoreForm(user);
  expect(save).toBeEnabled();
  await user.click(save);

  expect(exportKeystore).toHaveBeenCalledWith(
    ADDRESS,
    "wallet-pass",
    FILE_PASSWORD,
    FILE_PASSWORD
  );
  expect(showToast).toHaveBeenCalledWith(
    expect.stringContaining("UTC--x.json"),
    "success"
  );
  expect(onHide).toHaveBeenCalled();
});

it("stays open on a wrong wallet password", async () => {
  const { exportKeystore } = installBridge();
  exportKeystore.mockResolvedValue({ ok: false, code: "invalid-password" });
  const onHide = jest.fn();
  const user = userEvent.setup();
  render(
    <ExportKeystoreModal show address={ADDRESS} name="Test" onHide={onHide} />
  );
  await fillKeystoreForm(user);
  await user.click(screen.getByRole("button", { name: "Save file" }));
  expect(
    await screen.findByText("Failed to unlock wallet")
  ).toBeInTheDocument();
  expect(onHide).not.toHaveBeenCalled();
});

it("says nothing when the user cancels a native dialog", async () => {
  const { exportKeystore } = installBridge();
  exportKeystore.mockResolvedValue({ ok: false, code: "cancelled" });
  const onHide = jest.fn();
  const user = userEvent.setup();
  render(
    <ExportKeystoreModal show address={ADDRESS} name="Test" onHide={onHide} />
  );
  await fillKeystoreForm(user);
  await user.click(screen.getByRole("button", { name: "Save file" }));
  expect(
    screen.queryByText("Could not save the file. Try again.")
  ).not.toBeInTheDocument();
  expect(onHide).not.toHaveBeenCalled();
});

it("shows the recovery phrase once, in order, with copying blocked and capture protection", async () => {
  const { protectWindow } = installBridge();
  const onClose = jest.fn();
  const user = userEvent.setup();
  const { rerender } = render(
    <RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />
  );
  expect(protectWindow).toHaveBeenCalledWith(true);
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(12);
  expect(items[11]).toHaveTextContent("12about");
  expect(
    screen.queryByRole("button", { name: /copy/i })
  ).not.toBeInTheDocument();

  const list = screen.getByRole("list");
  expect(fireEvent.copy(list)).toBe(false);
  expect(fireEvent.contextMenu(list)).toBe(false);
  expect(screen.getByText(/Copying is turned off/)).toBeInTheDocument();

  const done = screen.getByRole("button", { name: "Done" });
  expect(done).toBeDisabled();
  await user.click(
    screen.getByRole("checkbox", {
      name: "I wrote down all 12 words, in order.",
    })
  );
  await user.click(done);
  expect(onClose).toHaveBeenCalled();

  rerender(<RecoveryPhraseDialog words={null} name="Test" onClose={onClose} />);
  expect(screen.queryByRole("listitem")).not.toBeInTheDocument();
  expect(protectWindow).toHaveBeenLastCalledWith(false);
});
