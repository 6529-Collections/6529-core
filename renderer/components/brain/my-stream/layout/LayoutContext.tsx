"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { CORE_TITLEBAR_HEIGHT_PX } from "@/components/header/titlebar/titlebar.constants";
import { isElectron } from "@/helpers";
import useCapacitor from "@/hooks/useCapacitor";
import { useNativeKeyboard } from "@/hooks/useNativeKeyboard";
import type { ReactNode } from "react";
import {
  LAYOUT_VIEWPORT_HEIGHT,
  useViewportLayoutLock,
} from "./useViewportLayoutLock";

// Define the different spaces that need to be measured
interface LayoutSpaces {
  // Space used by persistent UI elements (header, breadcrumb, etc)
  headerSpace: number;

  // Space used by dynamic elements (pinned waves, etc)
  pinnedSpace: number;

  // Space used by tab elements when present
  tabsSpace: number;

  // Space used by spacer elements
  spacerSpace: number;

  // Space above the app content occupied by the Classic retirement notice.
  classicNoticeSpace: number;

  // Space used by mobile tabs
  mobileTabsSpace: number;

  // Space used by mobile nav
  mobileNavSpace: number;

  // Whether the standard page header is currently mounted
  hasHeader: boolean;

  // Whether measurements have completed
  measurementsComplete: boolean;
}

const spacesAreEqual = (a: LayoutSpaces, b: LayoutSpaces) =>
  a.headerSpace === b.headerSpace &&
  a.pinnedSpace === b.pinnedSpace &&
  a.tabsSpace === b.tabsSpace &&
  a.spacerSpace === b.spacerSpace &&
  a.classicNoticeSpace === b.classicNoticeSpace &&
  a.mobileTabsSpace === b.mobileTabsSpace &&
  a.mobileNavSpace === b.mobileNavSpace &&
  a.hasHeader === b.hasHeader &&
  a.measurementsComplete === b.measurementsComplete;

const NATIVE_KEYBOARD_INSET = "var(--native-keyboard-inset-bottom, 0px)";
const NATIVE_KEYBOARD_LAYOUT_TRANSITION_DURATION =
  "var(--native-keyboard-layout-transition-duration, 0ms)";

const NATIVE_KEYBOARD_LAYOUT_TRANSITION_EASING =
  "var(--native-keyboard-layout-transition-easing, ease-out)";

const formatCssLength = (value: number | string): string =>
  typeof value === "number" ? `${value}px` : value;

// Helper function to calculate height style
const calculateHeightStyle = (
  spaces: LayoutSpaces,
  bottomInset: number | string
): React.CSSProperties => {
  const heightCalc = `calc(${LAYOUT_VIEWPORT_HEIGHT} - ${spaces.headerSpace}px - ${spaces.pinnedSpace}px - ${spaces.tabsSpace}px - ${spaces.spacerSpace + spaces.classicNoticeSpace}px - ${spaces.mobileTabsSpace}px - ${spaces.mobileNavSpace}px - ${formatCssLength(bottomInset)})`;
  return {
    height: heightCalc,
    maxHeight: heightCalc,
  };
};

export const calculateNativeKeyboardHeightStyle = (
  spaces: LayoutSpaces,
  isCapacitor: boolean,
  isViewportLocked: boolean,
  fallbackInset: number | string = 0
): React.CSSProperties => {
  const shouldFollowKeyboard = isCapacitor && !isViewportLocked;
  const style = calculateHeightStyle(
    spaces,
    shouldFollowKeyboard ? NATIVE_KEYBOARD_INSET : fallbackInset
  );

  if (!shouldFollowKeyboard) return style;
  return {
    ...style,
    transition: `height ${NATIVE_KEYBOARD_LAYOUT_TRANSITION_DURATION} ${NATIVE_KEYBOARD_LAYOUT_TRANSITION_EASING}, max-height ${NATIVE_KEYBOARD_LAYOUT_TRANSITION_DURATION} ${NATIVE_KEYBOARD_LAYOUT_TRANSITION_EASING}`,
  };
};

// Context type definition
// Define valid ref types for type safety
export type LayoutRefType =
  | "header"
  | "pinned"
  | "tabs"
  | "spacer"
  | "classicNotice"
  | "mobileTabs"
  | "mobileNav";

type MeasuredLayoutSpaceKey = Exclude<
  keyof LayoutSpaces,
  "measurementsComplete" | "hasHeader"
>;

const layoutMeasurementConfigs: readonly {
  readonly key: MeasuredLayoutSpaceKey;
  readonly refType: LayoutRefType;
  readonly label: string;
}[] = [
  { key: "headerSpace", refType: "header", label: "header" },
  { key: "pinnedSpace", refType: "pinned", label: "pinned" },
  { key: "tabsSpace", refType: "tabs", label: "tabs" },
  { key: "spacerSpace", refType: "spacer", label: "spacer" },
  { key: "classicNoticeSpace", refType: "classicNotice", label: "Classic notice" },
  { key: "mobileTabsSpace", refType: "mobileTabs", label: "mobile tabs" },
  { key: "mobileNavSpace", refType: "mobileNav", label: "mobile nav" },
];

const measureElementHeight = (
  element: HTMLDivElement | null,
  label: string
): number => {
  if (!element) {
    return 0;
  }

  try {
    return element.getBoundingClientRect().height;
  } catch (error) {
    console.error(`Error measuring ${label} element:`, error);
    return 0;
  }
};

const measureLayoutSpaces = (
  refs: Record<LayoutRefType, HTMLDivElement | null>
): Record<MeasuredLayoutSpaceKey, number> =>
  layoutMeasurementConfigs.reduce(
    (measurements, { key, refType, label }) => ({
      ...measurements,
      [key]: measureElementHeight(refs[refType], label),
    }),
    {
      headerSpace: 0,
      pinnedSpace: 0,
      tabsSpace: 0,
      spacerSpace: 0,
      classicNoticeSpace: 0,
      mobileTabsSpace: 0,
      mobileNavSpace: 0,
    }
  );

interface LayoutContextType {
  // Calculated spaces
  spaces: LayoutSpaces;

  // Registration system
  registerRef: (refType: LayoutRefType, element: HTMLDivElement | null) => void;

  // Pre-calculated styles for main containers
  contentContainerStyle: React.CSSProperties;

  // Style for chat view
  waveViewStyle: React.CSSProperties;

  // Style for leaderboard view
  leaderboardViewStyle: React.CSSProperties;

  // Style for winners view
  winnersViewStyle: React.CSSProperties;

  // Style for sales view
  salesViewStyle: React.CSSProperties;

  // Style for outcome view
  outcomeViewStyle: React.CSSProperties;

  // Style for my votes view
  myVotesViewStyle: React.CSSProperties;

  // Style for FAQ view
  faqViewStyle: React.CSSProperties;

  // Style for notifications view
  notificationsViewStyle: React.CSSProperties;

  // Style for feed view
  myStreamFeedStyle: React.CSSProperties;

  // Style for homepage view (excludes header/breadcrumbs, includes tabs)
  homepageFeedStyle: React.CSSProperties;

  // Style for small screen layout (includes header and tabs)
  smallScreenFeedStyle: React.CSSProperties;

  // Style for mobile waves view
  mobileWavesViewStyle: React.CSSProperties;

  // Style for mobile about view
  mobileAboutViewStyle: React.CSSProperties;

  // Keeps the background layout stable while a keyboard-owning overlay is open.
  acquireViewportLock: () => () => void;

  isViewportLocked: boolean;
}

// Default context values
export const defaultSpaces: LayoutSpaces = {
  headerSpace: 0,
  pinnedSpace: 0,
  tabsSpace: 0,
  spacerSpace: 0,
  classicNoticeSpace: 0,
  mobileTabsSpace: 0,
  mobileNavSpace: 0,
  hasHeader: false,
  measurementsComplete: false,
};

const getStyleSpaces = (spaces: LayoutSpaces): LayoutSpaces =>
  spaces.measurementsComplete ? spaces : defaultSpaces;

// Create context
export const LayoutContext = createContext<LayoutContextType>({
  spaces: defaultSpaces,
  registerRef: () => {}, // No-op for default value
  contentContainerStyle: {}, // Empty style object as default
  waveViewStyle: {}, // Empty style object as default
  leaderboardViewStyle: {}, // Empty style object as default
  winnersViewStyle: {}, // Empty style object as default
  salesViewStyle: {}, // Empty style object as default
  myVotesViewStyle: {}, // Empty style object as default
  outcomeViewStyle: {}, // Empty style object as default
  faqViewStyle: {}, // Empty style object as default for FAQ
  notificationsViewStyle: {}, // Empty style object as default
  myStreamFeedStyle: {}, // Empty style object as default
  homepageFeedStyle: {}, // Empty style object as default
  smallScreenFeedStyle: {}, // Empty style object as default
  mobileWavesViewStyle: {}, // Empty style object as default
  mobileAboutViewStyle: {}, // Empty style object as default
  acquireViewportLock: () => () => {},
  isViewportLocked: false,
});

// Provider component
export const LayoutProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const { isCapacitor, isAndroid } = useCapacitor();
  const { isVisible: isKeyboardVisible, phase: keyboardPhase } =
    useNativeKeyboard();

  // Internal ref storage (source of truth)
  const refMap = useRef<Record<LayoutRefType, HTMLDivElement | null>>({
    header: null,
    pinned: null,
    tabs: null,
    spacer: null,
    classicNotice: null,
    mobileTabs: null,
    mobileNav: null,
  });

  // Keep track of the ResizeObserver instance
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  // State for calculated spaces
  const [spaces, setSpaces] = useState<LayoutSpaces>(defaultSpaces);
  // Android can finish restoring its viewport without a final did-hide event.
  // The lock still waits for the captured viewport geometry before releasing.
  const isViewportReleaseBlocked = isAndroid
    ? isKeyboardVisible
    : keyboardPhase !== "hidden";
  const {
    acquire: acquireViewportLock,
    isLocked: isViewportLocked,
    lockedValue: lockedSpaces,
  } = useViewportLayoutLock(spaces, isViewportReleaseBlocked);

  // Only measured element heights feed the context. Viewport changes stay in CSS.
  const calculateSpaces = useCallback(() => {
    const nextSpaces: LayoutSpaces = {
      ...measureLayoutSpaces(refMap.current),
      hasHeader: refMap.current.header !== null,
      measurementsComplete: true,
    };

    setSpaces((prevSpaces) =>
      spacesAreEqual(prevSpaces, nextSpaces) ? prevSpaces : nextSpaces
    );
  }, []);

  // Registration function for components to register their elements
  const registerRef = useCallback(
    (refType: LayoutRefType, element: HTMLDivElement | null) => {
      // Skip if element is the same (no change)
      if (refMap.current[refType] === element) return;

      // Get the previous element before updating
      const previousElement = refMap.current[refType];

      // Store in our internal map (source of truth)
      refMap.current[refType] = element;

      // Handle observer management
      if (resizeObserverRef.current) {
        // Unobserve old element if it exists and isn't the new element
        if (previousElement) {
          resizeObserverRef.current.unobserve(previousElement);
        }

        // Observe new element if it exists
        if (element) {
          resizeObserverRef.current.observe(element);
        }
      }

      // Commit-time registration must size the new screen before its first paint.
      calculateSpaces();
    },
    [calculateSpaces]
  );

  // Set up ResizeObserver to monitor elements and recalculate on changes
  useEffect(() => {
    // Create ResizeObserver and store it in the ref
    resizeObserverRef.current = new ResizeObserver(() => {
      requestAnimationFrame(calculateSpaces);
    });

    // Observe all existing elements in our refMap
    Object.entries(refMap.current).forEach(([_, element]) => {
      if (element) {
        resizeObserverRef.current?.observe(element);
      }
    });

    // Nothing needed here - we'll observe elements as they're registered

    // Window resizes can reflow the measured elements. Measure at most once
    // per frame; resize can fire many times per frame while dragging.
    let resizeFramePending = false;
    let resizeFrame = 0;
    const scheduleResizeCalculation = () => {
      if (resizeFramePending) return;
      resizeFramePending = true;
      resizeFrame = requestAnimationFrame(() => {
        resizeFramePending = false;
        calculateSpaces();
      });
    };
    window.addEventListener("resize", scheduleResizeCalculation);

    // Initial calculation
    const initialCalculationFrame = requestAnimationFrame(calculateSpaces);

    // Cleanup function
    return () => {
      if (resizeObserverRef.current) {
        resizeObserverRef.current.disconnect();
        resizeObserverRef.current = null;
      }
      cancelAnimationFrame(initialCalculationFrame);
      if (resizeFramePending) cancelAnimationFrame(resizeFrame);
      window.removeEventListener("resize", scheduleResizeCalculation);
    };
  }, [calculateSpaces]);

  const effectiveSpaces = lockedSpaces ?? spaces;
  const isNavHiddenForKeyboard = isKeyboardVisible && !isViewportLocked;
  const electronTitlebarSpace =
    isElectron() && !effectiveSpaces.hasHeader ? CORE_TITLEBAR_HEIGHT_PX : 0;

  // Calculate the content container style based on header space
  const contentContainerStyle = useMemo(() => {
    const styleSpaces = getStyleSpaces(effectiveSpaces);

    return {
      height: `calc(${LAYOUT_VIEWPORT_HEIGHT} - ${styleSpaces.headerSpace}px - ${styleSpaces.spacerSpace + styleSpaces.classicNoticeSpace}px - ${electronTitlebarSpace}px)`,
      display: "flex",
    };
  }, [effectiveSpaces, electronTitlebarSpace]);

  const navAdjustedSpaces = useMemo(() => {
    const styleSpaces = getStyleSpaces(effectiveSpaces);
    return isNavHiddenForKeyboard
      ? { ...styleSpaces, mobileNavSpace: 0 }
      : styleSpaces;
  }, [effectiveSpaces, isNavHiddenForKeyboard]);

  const waveViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateNativeKeyboardHeightStyle(
      navAdjustedSpaces,
      isCapacitor,
      isViewportLocked,
      electronTitlebarSpace
    );
  }, [electronTitlebarSpace, navAdjustedSpaces, isCapacitor, isViewportLocked]);

  const leaderboardViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const winnersViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const salesViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const myVotesViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateNativeKeyboardHeightStyle(
      navAdjustedSpaces,
      isCapacitor,
      isViewportLocked,
      electronTitlebarSpace
    );
  }, [electronTitlebarSpace, navAdjustedSpaces, isCapacitor, isViewportLocked]);

  const outcomeViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const faqViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const notificationsViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateNativeKeyboardHeightStyle(
      { ...navAdjustedSpaces, mobileNavSpace: 0 },
      isCapacitor,
      isViewportLocked,
      electronTitlebarSpace
    );
  }, [electronTitlebarSpace, navAdjustedSpaces, isCapacitor, isViewportLocked]);

  const myStreamFeedStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  // Homepage-specific feed style that excludes header/breadcrumb space
  const homepageFeedStyle = useMemo<React.CSSProperties>(() => {
    // For homepage: exclude header and breadcrumb spacer, but include tabs height
    const homepageSpaces = {
      ...navAdjustedSpaces,
      headerSpace: 0, // No header in new homepage layout
      spacerSpace: 0, // No breadcrumb spacer in new homepage layout
    };
    return calculateHeightStyle(homepageSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  // Small screen layout feed style (properly accounts for header)
  const smallScreenFeedStyle = useMemo<React.CSSProperties>(() => {
    const totalOffset =
      navAdjustedSpaces.headerSpace +
      navAdjustedSpaces.pinnedSpace +
      navAdjustedSpaces.tabsSpace +
      navAdjustedSpaces.spacerSpace +
      navAdjustedSpaces.classicNoticeSpace +
      navAdjustedSpaces.mobileTabsSpace +
      navAdjustedSpaces.mobileNavSpace +
      electronTitlebarSpace;
    const heightCalc = `calc(${LAYOUT_VIEWPORT_HEIGHT} - ${totalOffset}px)`;
    return {
      height: heightCalc,
      maxHeight: heightCalc,
    };
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  const mobileWavesViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateNativeKeyboardHeightStyle(
      { ...navAdjustedSpaces, mobileNavSpace: 0 },
      isCapacitor,
      isViewportLocked,
      electronTitlebarSpace
    );
  }, [electronTitlebarSpace, navAdjustedSpaces, isCapacitor, isViewportLocked]);

  const mobileAboutViewStyle = useMemo<React.CSSProperties>(() => {
    return calculateHeightStyle(navAdjustedSpaces, electronTitlebarSpace);
  }, [electronTitlebarSpace, navAdjustedSpaces]);

  // Memoize the context value to prevent unnecessary re-renders
  const contextValue = useMemo<LayoutContextType>(
    () => ({
      spaces: effectiveSpaces,
      registerRef,
      contentContainerStyle,
      waveViewStyle,
      leaderboardViewStyle,
      winnersViewStyle,
      salesViewStyle,
      myVotesViewStyle,
      outcomeViewStyle,
      faqViewStyle,
      notificationsViewStyle,
      myStreamFeedStyle,
      homepageFeedStyle,
      smallScreenFeedStyle,
      mobileWavesViewStyle,
      mobileAboutViewStyle,
      acquireViewportLock,
      isViewportLocked,
    }),
    [
      effectiveSpaces,
      registerRef,
      contentContainerStyle,
      waveViewStyle,
      leaderboardViewStyle,
      winnersViewStyle,
      salesViewStyle,
      myVotesViewStyle,
      outcomeViewStyle,
      faqViewStyle,
      notificationsViewStyle,
      myStreamFeedStyle,
      homepageFeedStyle,
      smallScreenFeedStyle,
      mobileWavesViewStyle,
      mobileAboutViewStyle,
      acquireViewportLock,
      isViewportLocked,
    ]
  );

  return (
    <LayoutContext.Provider value={contextValue}>
      {children}
    </LayoutContext.Provider>
  );
};

// Custom hook to use the layout context
export const useLayout = () => useContext(LayoutContext);

export const useLayoutViewportLock = (isLocked: boolean) => {
  const { acquireViewportLock } = useLayout();

  useLayoutEffect(() => {
    if (!isLocked) return;
    return acquireViewportLock();
  }, [acquireViewportLock, isLocked]);
};
