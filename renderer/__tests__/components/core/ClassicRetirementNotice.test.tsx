import ClassicRetirementNotice from "@/components/core/classic-retirement/ClassicRetirementNotice";
import TitleBarWrapper from "@/TitleBarWrapper";
import {
  closeClassicRetirementNotice,
} from "@/components/core/classic-retirement/classicRetirementNoticeState";
import { getSeedWallets } from "@/electron";
import {
  CLASSIC_RETIREMENT_DISMISSED_KEY,
  CLASSIC_RETIREMENT_REMIND_AFTER_MS,
} from "@/shared/classic-retirement";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

jest.mock("@/electron", () => ({ getSeedWallets: jest.fn() }));
jest.mock("@/helpers", () => ({
  isElectron: () => true,
  openInExternalBrowser: (url: string) => window.api.openExternal(url),
}));
jest.mock("@/hooks/useBrowserLocale", () => ({ useBrowserLocale: () => "en-US" }));
jest.mock("@/config/env", () => ({ publicEnv: { BASE_ENDPOINT: "https://6529.io" } }));
jest.mock("@/contexts/RefreshContext", () => ({ useGlobalRefresh: () => ({}) }));
jest.mock("@/contexts/SearchContext", () => ({ useSearch: () => ({ isOpen: false }) }));
jest.mock("@/contexts/VersionStatusContext", () => ({ useVersionStatus: () => null }));
jest.mock("@/components/react-query-wrapper/ReactQueryWrapper", () => ({
  ReactQueryWrapperContext: jest.requireActual("react").createContext({}),
}));
jest.mock("@/components/core/search-bar/SearchBar", () => () => null);
jest.mock("@/components/header/titlebar/DesktopValidatorStatus", () => () => null);
jest.mock("@/components/notifications/DesktopNotificationsBridge", () => () => null);
jest.mock("@/components/header/titlebar/TooltipButton", () => {
  return function ToolbarButton({
    id,
    content,
    onClick,
  }: {
    id?: string;
    content?: string;
    onClick: () => void;
  }) {
    return <button type="button" id={id} aria-label={content} onClick={onClick} />;
  };
});

const push = jest.fn();
const mockRouter = { push };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/",
  useSearchParams: () => null,
}));

const TITLE = "6529 Desktop replaces 6529 Desktop Classic";
const SHORTCUT = "6529 Desktop replaces Classic. Show what to do";
let stored: Record<string, unknown>;

async function openNotice(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole("button", { name: /view details/i }));
  await screen.findByRole("dialog", { name: TITLE });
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
      getInfo: jest.fn(async () => ({})),
      getNavigationState: jest.fn(async () => ({ canGoBack: false, canGoForward: false })),
      onNavigationStateChange: jest.fn(),
      offNavigationStateChange: jest.fn(),
      onNavigate: jest.fn(),
      offNavigate: jest.fn(),
      navigationReady: jest.fn(async () => undefined),
    },
  });
  jest.mocked(getSeedWallets).mockResolvedValue({ error: false, data: [] });
});

afterEach(() => {
  act(() => closeClassicRetirementNotice());
  jest.clearAllMocks();
});

it("opens the download from the popup and keeps the banner after closing", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  expect(
    await screen.findByRole("region", { name: TITLE })
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Get 6529 Desktop" })).toBeNull();
  await openNotice(user);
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
  await user.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /view details/i })).toHaveFocus();
  });
  expect(window.store.set).not.toHaveBeenCalled();
});

it("says nothing about wallets to users without Classic seed wallets", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await openNotice(user);
  await waitFor(() => expect(getSeedWallets).toHaveBeenCalled());
  expect(
    screen.queryByText(/Wallets created or imported in Classic/)
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "Export Wallets" })
  ).not.toBeInTheDocument();
});

it("Remind me later hides it and stores when", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await openNotice(user);
  await user.click(
    await screen.findByRole("button", { name: "Remind me later" })
  );
  expect(screen.queryByRole("region", { name: TITLE })).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(typeof stored[CLASSIC_RETIREMENT_DISMISSED_KEY]).toBe("number");
});

it("keeps the notice snoozed when a pending focus check returns stale data", async () => {
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await openNotice(user);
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

it("snoozes the banner and reopens the popup from the yellow shortcut", async () => {
  const user = userEvent.setup();
  render(<TitleBarWrapper><main>Classic page</main></TitleBarWrapper>);
  const banner = await screen.findByRole("region", { name: TITLE });
  const page = screen.getByRole("main");
  expect(banner.compareDocumentPosition(page) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.queryByRole("button", { name: SHORTCUT })).toBeNull();
  await openNotice(user);
  expect(screen.queryByRole("button", { name: SHORTCUT })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Remind me later" }));
  expect(screen.queryByRole("region", { name: TITLE })).toBeNull();
  const shortcut = screen.getByRole("button", { name: SHORTCUT });
  await waitFor(() => expect(shortcut).toHaveFocus());
  await user.click(shortcut);
  const popup = await screen.findByRole("dialog", { name: TITLE });
  expect(popup).toBeVisible();
  expect(screen.queryByRole("button", { name: SHORTCUT })).toBeNull();
  await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toHaveFocus());
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => {
    expect(screen.getByRole("button", { name: /view details/i })).toHaveFocus();
  });
  expect(window.store.set).toHaveBeenCalledTimes(1);
});

it("returns focus to the collapsed banner when a reminder expires on the focused shortcut", async () => {
  stored[CLASSIC_RETIREMENT_DISMISSED_KEY] = Date.now() - 1000;
  render(<TitleBarWrapper><main>Classic page</main></TitleBarWrapper>);
  await waitFor(() => expect(window.store.get).toHaveBeenCalled());
  screen.getByRole("button", { name: SHORTCUT }).focus();
  stored[CLASSIC_RETIREMENT_DISMISSED_KEY] =
    Date.now() - CLASSIC_RETIREMENT_REMIND_AFTER_MS - 1000;
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(screen.queryByRole("button", { name: SHORTCUT })).toBeNull();
  const summary = screen.getByRole("button", { name: /view details/i });
  await waitFor(() => expect(summary).toHaveFocus());
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("returns three days after a dismissal", async () => {
  stored[CLASSIC_RETIREMENT_DISMISSED_KEY] =
    Date.now() - CLASSIC_RETIREMENT_REMIND_AFTER_MS - 1000;
  render(<ClassicRetirementNotice />);
  expect(
    await screen.findByRole("region", { name: TITLE })
  ).toBeInTheDocument();
  expect(screen.queryByRole("dialog")).toBeNull();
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
  await openNotice(user);
  const [notifyWalletsChanged] = jest.mocked(window.api.onSeedWalletsChange).mock.calls[0]!;
  expect(screen.queryByRole("button", { name: "Export Wallets" })).toBeNull();

  jest.mocked(getSeedWallets).mockResolvedValueOnce({ error: false, data: [savedWallet] });
  await act(async () => notifyWalletsChanged());
  expect(screen.getByRole("button", { name: "Export Wallets" })).toBeInTheDocument();

  jest.mocked(getSeedWallets).mockRejectedValueOnce(new Error("wallet list unavailable"));
  await act(async () => notifyWalletsChanged());
  expect(screen.queryByRole("button", { name: "Export Wallets" })).toBeNull();
});

it("keeps the notice snoozed and offers a retry if saving fails", async () => {
  jest.mocked(window.store.set).mockRejectedValueOnce(new Error("disk full"));
  const user = userEvent.setup();
  render(<ClassicRetirementNotice />);
  await openNotice(user);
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
  await openNotice(user);
  expect(
    await screen.findByText(/Wallets created or imported in Classic/)
  ).toBeInTheDocument();
  const getDesktop = screen.getByRole("button", { name: "Get 6529 Desktop" });
  const exportWallets = screen.getByRole("button", { name: "Export Wallets" });
  expect(getDesktop.nextElementSibling).toBe(exportWallets);
  await user.click(exportWallets);
  expect(push).toHaveBeenCalledWith("/core/core-wallets");
  expect(typeof stored[CLASSIC_RETIREMENT_DISMISSED_KEY]).toBe("number");
});
