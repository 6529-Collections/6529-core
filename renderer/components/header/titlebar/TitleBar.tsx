"use client";

import { ReactQueryWrapperContext } from "@/components/react-query-wrapper/ReactQueryWrapper";
import { publicEnv } from "@/config/env";
import { useGlobalRefresh } from "@/contexts/RefreshContext";
import { useSearch } from "@/contexts/SearchContext";
import {
  faAnglesUp,
  faArrowLeft,
  faArrowRight,
  faCheck,
  faDesktop,
  faInfo,
  faLink,
  faRefresh,
  faSearch,
} from "@fortawesome/free-solid-svg-icons";
import { useVersionStatus } from "@/contexts/VersionStatusContext";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  type CSSProperties,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import styles from "./TitleBar.module.css";
import TooltipButton from "./TooltipButton";
import DesktopValidatorStatus from "./DesktopValidatorStatus";
import {
  CLASSIC_RETIREMENT_BUTTON_ID,
  getClassicRetirementNotice,
  getServerClassicRetirementNotice,
  openClassicRetirementNotice,
  subscribeClassicRetirementNotice,
} from "@/components/core/classic-retirement/classicRetirementNoticeState";
import { useBrowserLocale } from "@/hooks/useBrowserLocale";
import { t } from "@/i18n/messages";
import { CORE_TITLEBAR_HEIGHT_PX } from "./titlebar.constants";
import { getDesktopNavigationTarget } from "./titlebar-navigation";

function isMac() {
  return /Mac/i.test(navigator.userAgent);
}

// The OS is constant for this renderer. During hydration, use the same unknown
// snapshot as the server rather than interpreting Node's user agent as Windows.
const subscribePlatform = () => () => undefined;
const getServerPlatform = (): null => null;

const TITLEBAR_HEIGHT_STYLE = {
  "--core-titlebar-height": `${CORE_TITLEBAR_HEIGHT_PX}px`,
} as CSSProperties & Record<"--core-titlebar-height", string>;

function getEnvironmentLabel(
  environment: unknown,
  backendTarget: unknown
): string {
  const name =
    environment === "dev"
      ? "Dev"
      : environment === "local"
        ? "Local"
        : environment === "staging"
          ? "Staging"
          : "";
  if (!name) {
    return "";
  }
  if (backendTarget === "test") {
    return `${name} / Test`;
  }
  if (backendTarget === "live") {
    return `${name} / Live`;
  }
  return name;
}

interface AppInfo {
  readonly app_version?: unknown;
  readonly environment?: unknown;
  readonly backend_target?: unknown;
}

export default function TitleBar() {
  const router = useRouter();
  const locale = useBrowserLocale();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { isOpen, open, close } = useSearch();
  const { globalRefresh, refreshKey } = useGlobalRefresh();
  const { invalidateAll } = useContext(ReactQueryWrapperContext);
  const retirementNotice = useSyncExternalStore(
    subscribeClassicRetirementNotice,
    getClassicRetirementNotice,
    getServerClassicRetirementNotice
  );
  const isContentRefreshingRef = useRef(false);

  const prevPathnameRef = useRef(pathname);
  const prevSearchParamsRef = useRef(searchParams?.toString() || "");

  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [navigationLoading, setNavigationLoading] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const updateAvailable = useVersionStatus();
  const [version, setVersion] = useState("");
  const [environmentLabel, setEnvironmentLabel] = useState("");
  const [isCopied, setIsCopied] = useState(false);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
  } | null>(null);
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const contextMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    window.api.getInfo().then((newInfo) => {
      const appInfo = newInfo as AppInfo;
      if (typeof appInfo.app_version === "string" && appInfo.app_version) {
        setVersion(`v${appInfo.app_version}`);
      }
      setEnvironmentLabel(
        getEnvironmentLabel(appInfo.environment, appInfo.backend_target)
      );
    });
  }, []);

  useEffect(() => {
    const updateNavState = () => {
      window.api.getNavigationState().then(({ canGoBack, canGoForward }) => {
        setCanGoBack(canGoBack);
        setCanGoForward(canGoForward);
        if (!isContentRefreshingRef.current) {
          setNavigationLoading(false);
        }
      });
    };

    window.api.onNavigationStateChange(updateNavState);
    updateNavState();

    const handleNavigate = (_event: any, url: string) => {
      const target = getDesktopNavigationTarget(
        url, window.location.origin, pathname
      );
      if (!target) return;
      setNavigationLoading(true);
      if (!target.replace) {
        router.push(target.url);
      } else {
        router.replace(target.url, { scroll: false });
      }
    };
    window.api.onNavigate(handleNavigate);
    void window.api.navigationReady().catch(() => {
      console.error("Desktop navigation readiness could not be reported");
    });

    return () => {
      window.api.offNavigationStateChange(updateNavState);
      window.api.offNavigate(handleNavigate);
    };
  }, [pathname, router]);

  useEffect(() => {
    const handleLinkClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;
      const link = target.closest("a");

      if (!link) return;

      const href = link.getAttribute("href");
      if (!href || href === "#") return;
      if (link.target === "_blank" || link.hasAttribute("download")) return;

      try {
        const url =
          href.startsWith("/") || href.startsWith("?")
            ? new URL(href, window.location.origin)
            : new URL(href);
        const currentUrl = new URL(window.location.href);

        if (
          url.origin === currentUrl.origin &&
          (url.pathname !== currentUrl.pathname ||
            url.search !== currentUrl.search)
        ) {
          setNavigationLoading(true);
        }
      } catch {
        if (href.startsWith("/") && href !== pathname) {
          setNavigationLoading(true);
        }
      }
    };

    const handlePopState = () => {
      setNavigationLoading(true);
    };

    document.addEventListener("click", handleLinkClick, true);
    window.addEventListener("popstate", handlePopState);

    return () => {
      document.removeEventListener("click", handleLinkClick, true);
      window.removeEventListener("popstate", handlePopState);
    };
  }, [pathname]);

  useEffect(() => {
    const currentPathname = pathname;
    const currentSearchParams = searchParams?.toString() || "";
    const prevPathname = prevPathnameRef.current;
    const prevSearchParams = prevSearchParamsRef.current;

    const pathnameChanged = currentPathname !== prevPathname;
    const searchParamsChanged = currentSearchParams !== prevSearchParams;

    if (pathnameChanged || searchParamsChanged) {
      prevPathnameRef.current = currentPathname;
      prevSearchParamsRef.current = currentSearchParams;

      setNavigationLoading(false);
    }
  }, [pathname, searchParams]);

  const handleOpenSearch = () => {
    if (navigationLoading) return;
    if (isOpen) {
      close();
    } else {
      open();
    }
  };

  const handleBack = () => {
    if (navigationLoading || !canGoBack) return;
    setNavigationLoading(true);
    window.api.goBack();
  };

  const handleForward = () => {
    if (navigationLoading || !canGoForward) return;
    setNavigationLoading(true);
    window.api.goForward();
  };

  const handleRefreshContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (refreshButtonRef.current) {
      const rect = refreshButtonRef.current.getBoundingClientRect();
      setContextMenu({ x: rect.left - 150, y: rect.top });
    }
  };

  const handleContentRefresh = () => {
    setContextMenu(null);
    if (navigationLoading) return;

    isContentRefreshingRef.current = true;
    setNavigationLoading(true);
    invalidateAll();
    globalRefresh();
  };

  const handleHardRefresh = () => {
    if (navigationLoading) return;
    setNavigationLoading(true);
    setContextMenu(null);
    window.location.reload();
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        contextMenuRef.current &&
        !contextMenuRef.current.contains(event.target as Node) &&
        refreshButtonRef.current &&
        !refreshButtonRef.current.contains(event.target as Node)
      ) {
        setContextMenu(null);
      }
    };

    if (contextMenu) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => {
        document.removeEventListener("mousedown", handleClickOutside);
      };
    }
    return undefined;
  }, [contextMenu]);

  useEffect(() => {
    const handleScroll = () => {
      if (window.scrollY > 600) {
        setShowScrollTop(true);
      } else {
        setShowScrollTop(false);
      }
    };

    window.addEventListener("scroll", handleScroll);

    return () => {
      window.removeEventListener("scroll", handleScroll);
    };
  }, []);

  const handleScrollTop = () => {
    if (navigationLoading) return;
    window.scrollTo({
      top: 0,
      behavior: "smooth",
    });
  };

  useEffect(() => {
    if (!isContentRefreshingRef.current) {
      return;
    }

    const timeoutId = setTimeout(() => {
      setNavigationLoading(false);
      isContentRefreshingRef.current = false;
    }, 200);

    return () => clearTimeout(timeoutId);
  }, [refreshKey]);

  const getLinkPath = () => {
    let path = window.location.pathname;
    if (path.startsWith("/")) {
      path = path.slice(1);
    }
    return path;
  };

  const getQueryParams = () => {
    const queryParams = new URLSearchParams(window.location.search);
    const queryString = queryParams.toString();
    return queryString ? `?${queryString}` : "";
  };

  const copyCurrentUrl = () => {
    const link = `${
      publicEnv.BASE_ENDPOINT
    }/${getLinkPath()}${getQueryParams()}`;
    navigator.clipboard.writeText(link).then(() => {
      setIsCopied(true);
      setTimeout(() => {
        setIsCopied(false);
      }, 1000);
    });
  };

  const isMacPlatform = useSyncExternalStore(
    subscribePlatform,
    isMac,
    getServerPlatform
  );
  const platformPendingClass =
    isMacPlatform === null ? styles["platformPending"] : "";
  const versionPositionClass = (() => {
    if (isMacPlatform) {
      return updateAvailable
        ? (styles["versionMacUpdate"] ?? "")
        : (styles["versionMac"] ?? "");
    }
    return updateAvailable
      ? (styles["versionWinUpdate"] ?? "")
      : (styles["versionWin"] ?? "");
  })();
  const infoPositionClass = isMacPlatform
    ? (styles["infoMac"] ?? "")
    : (styles["infoWin"] ?? "");
  const versionClass = styles["version"] ?? "";
  const infoClass = styles["info"] ?? "";
  const disabledClass = styles["disabled"] ?? "";
  const environmentLabelElement = environmentLabel ? (
    <span className={styles["environmentLabel"]}>{environmentLabel}</span>
  ) : null;
  const versionElement = version ? (
    <span className={styles["versionNumber"]}>{version}</span>
  ) : null;

  return (
    <>
      <div className={styles["spacer"]} style={TITLEBAR_HEIGHT_STYLE}></div>
      <span className={styles["buttonWrapper"]}>
        <TooltipButton
          buttonStyles={`${styles["button"]} ${
            navigationLoading ? styles["disabled"] : styles["enabled"]
          }`}
          onClick={handleOpenSearch}
          icon={faSearch}
          content="Search"
        />
        <TooltipButton
          buttonStyles={`${styles["button"]} ${
            canGoBack && !navigationLoading
              ? styles["enabled"]
              : styles["disabled"]
          }`}
          onClick={handleBack}
          icon={faArrowLeft}
          content="Go Back"
        />
        <TooltipButton
          buttonStyles={`${styles["button"]} ${
            canGoForward && !navigationLoading
              ? styles["enabled"]
              : styles["disabled"]
          }`}
          onClick={handleForward}
          icon={faArrowRight}
          content="Go Forward"
        />
        {isCopied ? (
          <TooltipButton
            buttonStyles={`${styles["button"]} ${styles["buttonCopied"]}`}
            icon={faCheck}
            content="Copied"
            onClick={() => setIsCopied(false)}
            hideOnClick={false}
          />
        ) : (
          <TooltipButton
            buttonStyles={`${styles["button"]} ${
              navigationLoading ? styles["disabled"] : styles["enabled"]
            }`}
            onClick={copyCurrentUrl}
            icon={faLink}
            content="Copy Current URL"
            hideOnClick={false}
          />
        )}
        <div style={{ position: "relative" }}>
          <TooltipButton
            buttonRef={refreshButtonRef}
            buttonStyles={`${styles["button"]} ${
              navigationLoading ? styles["disabled"] : styles["enabled"]
            }`}
            onClick={handleContentRefresh}
            onContextMenu={handleRefreshContextMenu}
            icon={faRefresh}
            iconStyles={navigationLoading ? (styles["refreshSpin"] ?? "") : ""}
            content="Refresh"
          />
          {contextMenu && (
            <div
              ref={contextMenuRef}
              className={styles["contextMenu"]}
              style={{
                position: "fixed",
                left: contextMenu.x,
                top: contextMenu.y,
                zIndex: 10000,
              }}
            >
              <button
                className={styles["contextMenuItem"]}
                onClick={handleContentRefresh}
              >
                Content refresh
              </button>
              <button
                className={styles["contextMenuItem"]}
                onClick={handleHardRefresh}
              >
                Hard refresh
              </button>
            </div>
          )}
        </div>
        {!retirementNotice.open && (
          <TooltipButton
            id={CLASSIC_RETIREMENT_BUTTON_ID}
            buttonStyles={`${styles["button"]} ${styles["retirement"]}`}
            onClick={() => openClassicRetirementNotice(true)}
            icon={faDesktop}
            content={t(locale, "desktop.classicRetirement.titlebarButtonLabel")}
          />
        )}
        {showScrollTop && (
          <TooltipButton
            buttonStyles={`${styles["button"]} ${
              navigationLoading ? styles["disabled"] : styles["enabled"]
            }`}
            onClick={handleScrollTop}
            icon={faAnglesUp}
            content="Scroll to top"
          />
        )}
      </span>
      <div
        className={`${versionClass} ${versionPositionClass} ${platformPendingClass}`}
        style={TITLEBAR_HEIGHT_STYLE}
      >
        {isMacPlatform ? (
          <>
            <DesktopValidatorStatus align="right" />
            {environmentLabelElement}
            {versionElement}
          </>
        ) : (
          <>
            {versionElement}
            {environmentLabelElement}
            <DesktopValidatorStatus align="left" />
          </>
        )}
      </div>
      <TooltipButton
        buttonStyles={`${infoClass} ${infoPositionClass} ${platformPendingClass} ${
          updateAvailable ? styles["infoUpdate"] : ""
        } ${
          navigationLoading ? disabledClass : ""
        }`}
        style={TITLEBAR_HEIGHT_STYLE}
        placement="left"
        onClick={() => !navigationLoading && router.push("/core/core-info")}
        icon={faInfo}
        content={updateAvailable ? "App Info (update available)" : "App Info"}
        buttonContent={updateAvailable ? "Update Available" : ""}
      />
    </>
  );
}
