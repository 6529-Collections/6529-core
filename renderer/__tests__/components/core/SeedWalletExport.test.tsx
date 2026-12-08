import {
  ExportKeystoreModal,
  PrivateKeyDialog,
  RecoveryPhraseDialog,
  useRevealedSecret,
} from "@/components/core/core-wallet/SeedWalletExport";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const showToast = jest.fn();
jest.mock("@/contexts/ToastContext", () => ({
  useToast: () => ({ showToast }),
}));

const showConfirm = jest.fn(
  (_title: string, _message: string, onConfirm: () => void) => onConfirm()
);
jest.mock("@/contexts/ConfirmContext", () => ({
  useConfirm: () => ({ showConfirm }),
}));

const ADDRESS = "0x123456789012345678901234567890123456abcd";
const FILE_PASSWORD = "correct horse battery";
// The public BIP-39 test vector, not anyone's wallet.
const WORDS = [...Array(11).fill("abandon"), "about"];
// Not anyone's key: 32 bytes of 0x11.
const PRIVATE_KEY = `0x${"11".repeat(32)}`;
const FIVE_MINUTES = 5 * 60_000;

function installBridge() {
  const exportKeystore = jest.fn();
  const copyPrivateKey = jest.fn().mockResolvedValue(true);
  const releaseWindowProtection = jest.fn().mockResolvedValue(undefined);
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
    copyPrivateKey,
    releaseWindowProtection,
    offerSave: jest.fn(),
    setupWithKeychain: jest.fn(),
    forget: jest.fn(),
  };
  return { exportKeystore, copyPrivateKey, releaseWindowProtection };
}

function setVisibility(state: DocumentVisibilityState, notify = true) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
  if (notify) fireEvent(document, new Event("visibilitychange"));
}

let frameSpy: jest.SpyInstance | undefined;

/** Holds animation frames until the test draws them. */
function queueFrames() {
  const frames: FrameRequestCallback[] = [];
  frameSpy = jest
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
  return {
    draw: () => {
      for (const callback of frames.splice(0)) callback(0);
    },
    pending: () => frames.length,
  };
}

afterEach(() => {
  delete window.walletPasswords;
  setVisibility("visible", false);
  frameSpy?.mockRestore();
  frameSpy = undefined;
  jest.useRealTimers();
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

it("shows the recovery phrase once, in order, with copying blocked anywhere in the dialog", async () => {
  installBridge();
  const onClose = jest.fn();
  const user = userEvent.setup();
  const { rerender } = render(
    <RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />
  );
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(12);
  expect(items[11]).toHaveTextContent("12about");
  expect(
    screen.queryByRole("button", { name: /copy/i })
  ).not.toBeInTheDocument();
  expect(screen.getByText(/closes by itself after 5 minutes/)).toBeInTheDocument();

  const list = screen.getByRole("list");
  expect(fireEvent.copy(list)).toBe(false);
  expect(fireEvent.contextMenu(list)).toBe(false);
  expect(screen.getByText(/Copying is turned off/)).toBeInTheDocument();
  // A selection that starts outside the list is blocked too.
  const dialog = screen.getByRole("dialog");
  expect(fireEvent.copy(dialog)).toBe(false);
  expect(fireEvent.cut(screen.getByRole("heading"))).toBe(false);
  expect(fireEvent.dragStart(list.firstElementChild ?? list)).toBe(false);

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
  // Copying works again once the dialog is closed.
  expect(fireEvent.copy(document.body)).toBe(true);
});

it("closes the recovery phrase after five minutes", () => {
  jest.useFakeTimers();
  installBridge();
  const onClose = jest.fn();
  render(<RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />);
  act(() => {
    jest.advanceTimersByTime(FIVE_MINUTES - 1);
  });
  expect(onClose).not.toHaveBeenCalled();
  act(() => {
    jest.advanceTimersByTime(1);
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("warns before closing the phrase and lets the user restart the timer", () => {
  jest.useFakeTimers();
  installBridge();
  const onClose = jest.fn();
  render(<RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />);
  act(() => jest.advanceTimersByTime(FIVE_MINUTES - 30_000));
  expect(screen.getByText(/This will close in 30 seconds/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "More time" }));
  act(() => jest.advanceTimersByTime(30_000));
  expect(onClose).not.toHaveBeenCalled();
  act(() => jest.advanceTimersByTime(FIVE_MINUTES - 30_000));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("closes the recovery phrase when the window is hidden or minimized", () => {
  installBridge();
  const onClose = jest.fn();
  render(<RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />);
  setVisibility("visible");
  expect(onClose).not.toHaveBeenCalled();
  setVisibility("hidden");
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("closes the recovery phrase at once when the window is already hidden", () => {
  installBridge();
  setVisibility("hidden", false);
  const onClose = jest.fn();
  render(<RecoveryPhraseDialog words={WORDS} name="Test" onClose={onClose} />);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("shows the private key once, copies it only after the confirmation, and blocks other copying", async () => {
  const { copyPrivateKey } = installBridge();
  const onClose = jest.fn();
  const user = userEvent.setup();
  const { rerender } = render(
    <PrivateKeyDialog privateKey={PRIVATE_KEY} name="Test" onClose={onClose} />
  );
  expect(screen.getByText(PRIVATE_KEY)).toBeInTheDocument();
  expect(fireEvent.copy(screen.getByText(PRIVATE_KEY))).toBe(false);
  expect(screen.getByText(/Selecting and copying the key is turned off/)).toBeInTheDocument();
  expect(copyPrivateKey).not.toHaveBeenCalled();

  await user.click(screen.getByRole("button", { name: "Copy private key" }));
  expect(showConfirm).toHaveBeenCalledWith(
    "Copy private key?",
    expect.stringContaining("if it is still there"),
    expect.any(Function)
  );
  expect(copyPrivateKey).toHaveBeenCalledWith(PRIVATE_KEY);
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledWith(
      expect.stringContaining("Private key copied"),
      "success",
      true
    )
  );

  await user.click(screen.getByRole("button", { name: "Done" }));
  expect(onClose).toHaveBeenCalled();
  rerender(<PrivateKeyDialog privateKey={null} name="Test" onClose={onClose} />);
  expect(screen.queryByText(PRIVATE_KEY)).not.toBeInTheDocument();
});

it.each(["close", "unmount"])("does not copy a key after %s while confirmation is open", async (action) => {
  const { copyPrivateKey } = installBridge();
  let confirm: (() => void) | undefined;
  showConfirm.mockImplementationOnce((_title, _message, onConfirm) => {
    confirm = onConfirm;
  });
  const onClose = jest.fn();
  const user = userEvent.setup();
  const { rerender, unmount } = render(
    <PrivateKeyDialog privateKey={PRIVATE_KEY} name="Test" onClose={onClose} />
  );
  await user.click(screen.getByRole("button", { name: "Copy private key" }));
  if (action === "unmount") unmount();
  else rerender(<PrivateKeyDialog privateKey={null} name="Test" onClose={onClose} />);
  act(() => confirm?.());
  expect(copyPrivateKey).not.toHaveBeenCalled();
  expect(showToast).toHaveBeenCalledWith(
    "Nothing was copied: the private key closed first. Show it again to copy it.",
    "error",
    true
  );
});

it("closes the private key after five minutes or when the window is hidden", () => {
  jest.useFakeTimers();
  installBridge();
  const onClose = jest.fn();
  const { unmount } = render(
    <PrivateKeyDialog privateKey={PRIVATE_KEY} name="Test" onClose={onClose} />
  );
  act(() => {
    jest.advanceTimersByTime(FIVE_MINUTES);
  });
  expect(onClose).toHaveBeenCalledTimes(1);
  unmount();

  const onHiddenClose = jest.fn();
  render(
    <PrivateKeyDialog
      privateKey={PRIVATE_KEY}
      name="Test"
      onClose={onHiddenClose}
    />
  );
  setVisibility("hidden");
  expect(onHiddenClose).toHaveBeenCalledTimes(1);
});

it("never turns capture protection on itself and releases it once per revealed secret", () => {
  const { releaseWindowProtection } = installBridge();
  const frames = queueFrames();
  const { result, unmount } = renderHook(() => useRevealedSecret<string[]>());

  // Main counted a result without the secret, or with an empty one; it was
  // never drawn, so it is released at once.
  act(() => result.current.open(undefined));
  act(() => result.current.open([]));
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
  expect(result.current.secret).toBeNull();

  act(() => result.current.open(WORDS));
  expect(result.current.secret).toEqual(WORDS);
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
  act(() => result.current.close());
  expect(result.current.secret).toBeNull();
  // Released only after two more frames have been drawn without it.
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(3);
  act(() => result.current.close());
  frames.draw();
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(3);

  // A secret still on screen when the page goes is released on unmount,
  // after the page has drawn without it.
  act(() => result.current.open(WORDS));
  unmount();
  frames.draw();
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(4);

  // A secret that arrives after unmount is released at once.
  act(() => result.current.open(WORDS));
  expect(releaseWindowProtection).toHaveBeenCalledTimes(5);
});

it("waits for a hidden or minimized window to be shown and redrawn before releasing", () => {
  const { releaseWindowProtection } = installBridge();
  const frames = queueFrames();
  const { result } = renderHook(() => useRevealedSecret<string>());
  act(() => result.current.open(""));
  expect(releaseWindowProtection).toHaveBeenCalledTimes(1);

  act(() => result.current.open(PRIVATE_KEY));
  setVisibility("hidden");
  act(() => result.current.close());
  frames.draw();
  expect(frames.pending()).toBe(0);
  expect(releaseWindowProtection).toHaveBeenCalledTimes(1);

  setVisibility("visible");
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(1);
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
  setVisibility("hidden");
  setVisibility("visible");
  frames.draw();
  frames.draw();
  expect(releaseWindowProtection).toHaveBeenCalledTimes(2);
});
