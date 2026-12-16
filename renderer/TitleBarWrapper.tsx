"use client";

import { useLayout } from "@/components/brain/my-stream/layout/LayoutContext";
import ClassicRetirementNotice from "@/components/core/classic-retirement/ClassicRetirementNotice";
import SearchBar from "@/components/core/search-bar/SearchBar";
import TitleBar from "@/components/header/titlebar/TitleBar";
import { CORE_TITLEBAR_HEIGHT_PX } from "@/components/header/titlebar/titlebar.constants";
import DesktopNotificationsBridge from "@/components/notifications/DesktopNotificationsBridge";
import { isElectron } from "@/helpers";
import { useLayoutEffect, type CSSProperties } from "react";

export default function TitleBarWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const { spaces } = useLayout();
  const isDesktop = isElectron();
  const scrollPadding = CORE_TITLEBAR_HEIGHT_PX + spaces.classicNoticeSpace;

  useLayoutEffect(() => {
    if (!isDesktop) return undefined;
    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--classic-scroll-padding-top", `${scrollPadding}px`);
    return () => {
      rootStyle.removeProperty("--classic-scroll-padding-top");
    };
  }, [isDesktop, scrollPadding]);

  const layoutStyle = {
    "--classic-titlebar-height": `${CORE_TITLEBAR_HEIGHT_PX}px`,
    "--classic-notice-height": `${spaces.classicNoticeSpace}px`,
    "--desktop-top-inset":
      "calc(var(--classic-titlebar-height) + var(--classic-notice-height))",
  } as CSSProperties;

  return isDesktop ? (
    <div style={layoutStyle}>
      <TitleBar />
      <DesktopNotificationsBridge />
      <SearchBar />
      <div aria-hidden style={{ height: CORE_TITLEBAR_HEIGHT_PX }} />
      <ClassicRetirementNotice />
      {children}
    </div>
  ) : null;
}
