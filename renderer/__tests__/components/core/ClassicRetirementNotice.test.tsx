import ClassicRetirementNotice from "@/components/core/classic-retirement/ClassicRetirementNotice";
import {
  closeClassicRetirementNotice,
  openClassicRetirementNotice,
} from "@/components/core/classic-retirement/classicRetirementNoticeState";
import { getSeedWallets } from "@/electron";
import {
  CLASSIC_RETIREMENT_DISMISSED_KEY,
  CLASSIC_RETIREMENT_REMIND_AFTER_MS,
} from "@/shared/classic-retirement";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

jest.mock("@/electron", () => ({ getSeedWallets: jest.fn() }));

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const TITLE = "6529 Desktop replaces 6529 Desktop Classic";
let stored: Record<string, unknown>;

async function expandBanner(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /view details/i }));
}

beforeEach(() => {
  stored = {};
  Object.defineProperty(window, "store", {
    configurable: true,
    value: {
      get: jest.fn(async (key: string) => stored[key]),
      set: jest.fn(async (key: string, value: unknown) => {
        stored[key] = value;
      }),
      remove: jest.fn(),
    },
  });
  Object.defineProperty(window, "api", {
    configurable: true,
    value: {
      openExternal: jest.fn(),
      onSeedWalletsChange: jest.fn(),
      offSeedWalletsChange: jest.fn(),
    },
  });
  jest.mocked(getSeedWallets).mockResolvedValue({ error: false, data: [] });
});

afterEach(() => {
  act(() => closeClassicRetirementNotice());
  jest.clearAllMocks();
});

it("starts collapsed and opens the 6529 Desktop download from the details", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  expect(
    await screen.findByRole("region", { name: TITLE })
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Get 6529 Desktop" })).toBeNull();
  await expandBanner(user);
  expect(
    screen.getByText("This is the last planned update of 6529 Desktop Classic.")
  ).toBeInTheDocument();
  expect(screen.queryByText(/security fixes|6529 AI/)).not.toBeInTheDocument();
  expect(
    screen.getByText(/Your identity, waves and drops/)
  ).toBeInTheDocument();
  expect(screen.getByText(/Classic must be running with local IPFS enabled/)).toBeVisible();
  expect(screen.queryByText(/profile/i)).not.toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "Get 6529 Desktop" }));
  expect(window.api.openExternal).toHaveBeenCalledWith(
    "https://6529.io/desktop"
  );
  await user.click(screen.getByRole("button", { name: /hide details/i }));
  expect(screen.queryByRole("button", { name: "Get 6529 Desktop" })).toBeNull();
});

it("says nothing about wallets to users without Classic seed wallets", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  await waitFor(() => expect(getSeedWallets).toHaveBeenCalled());
  expect(
    screen.queryByText(/Wallets created or imported in Classic/)
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Export wallets" })
  ).not.toBeInTheDocument();
});

it("Remind me later hides it and stores when", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  await user.click(
    await screen.findByRole("button", { name: "Remind me later" })
  );
  expect(screen.queryByRole("region", { name: TITLE })).not.toBeInTheDocument();
  expect(typeof stored[CLASSIC_RETIREMENT_DISMISSED_KEY]).toBe("number");
});

it("keeps the notice snoozed when a pending focus check returns stale data", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  const remind = await screen.findByRole("button", { name: "Remind me later" });
  let finishRead: (value: undefined) => void = () => undefined;
  jest.mocked(window.store.get).mockImplementationOnce(
    () =>
      new Promise<undefined>((resolve) => {
        finishRead = resolve;
      })
  );
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await user.click(remind);
  await act(async () => finishRead(undefined));
  expect(screen.queryByRole("region", { name: TITLE })).not.toBeInTheDocument();
});

it("stays hidden during the reminder period and returns expanded on explicit reopen", async () => {
  stored[CLASSIC_RETIREMENT_DISMISSED_KEY] = Date.now() - 1000;
  render(<ClassicRetirementNotice />);
  await waitFor(() => expect(window.store.get).toHaveBeenCalled());
  expect(screen.queryByRole("region", { name: TITLE })).not.toBeInTheDocument();
  act(() => openClassicRetirementNotice(true));
  expect(screen.getByRole("region", { name: TITLE })).toBeInTheDocument();
  const summary = screen.getByRole("button", { name: /hide details/i });
  expect(summary).toHaveAttribute("aria-expanded", "true");
  expect(summary).toHaveFocus();
  expect(screen.getByRole("button", { name: "Get 6529 Desktop" })).toBeVisible();
});

it("returns three days after a dismissal", async () => {
  stored[CLASSIC_RETIREMENT_DISMISSED_KEY] =
    Date.now() - CLASSIC_RETIREMENT_REMIND_AFTER_MS - 1000;
  render(<ClassicRetirementNotice />);
  expect(
    await screen.findByRole("region", { name: TITLE })
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /view details/i })).toHaveAttribute(
    "aria-expanded",
    "false"
  );
});

const savedWallet = {
  name: "Test",
  address: "0x123456789012345678901234567890123456abcd",
  address_hashed: "",
  mnemonic: "",
  private_key: "",
  imported: false,
};

it("refreshes the export action when wallets change while the notice is open", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  const [notifyWalletsChanged] = jest.mocked(window.api.onSeedWalletsChange).mock.calls[0]!;
  expect(screen.queryByRole("button", { name: "Export wallets" })).toBeNull();

  jest.mocked(getSeedWallets).mockResolvedValueOnce({ error: false, data: [savedWallet] });
  await act(async () => notifyWalletsChanged());
  expect(screen.getByRole("button", { name: "Export wallets" })).toBeInTheDocument();

  jest.mocked(getSeedWallets).mockRejectedValueOnce(new Error("wallet list unavailable"));
  await act(async () => notifyWalletsChanged());
  expect(screen.queryByRole("button", { name: "Export wallets" })).toBeNull();
});

it("keeps the notice snoozed and offers a retry if saving fails", async () => {
  jest.mocked(window.store.set).mockRejectedValueOnce(new Error("disk full"));
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  await user.click(await screen.findByRole("button", { name: "Remind me later" }));
  expect(screen.queryByRole("region", { name: TITLE })).not.toBeInTheDocument();
  expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t save your reminder");
  await user.click(screen.getByRole("button", { name: "Retry saving reminder" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(window.store.set).toHaveBeenCalledTimes(2);
  expect(typeof stored[CLASSIC_RETIREMENT_DISMISSED_KEY]).toBe("number");
});

it("sends seed-wallet users to their wallets to export them", async () => {
  jest.mocked(getSeedWallets).mockResolvedValue({ error: false, data: [savedWallet] });
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await expandBanner(user);
  expect(
    await screen.findByText(/Wallets created or imported in Classic/)
  ).toBeInTheDocument();
  const getDesktop = screen.getByRole("button", { name: "Get 6529 Desktop" });
  const exportWallets = screen.getByRole("button", { name: "Export wallets" });
  expect(getDesktop.nextElementSibling).toBe(exportWallets);
  await user.click(exportWallets);
  expect(push).toHaveBeenCalledWith("/core/core-wallets");
  expect(typeof stored[CLASSIC_RETIREMENT_DISMISSED_KEY]).toBe("number");
});
