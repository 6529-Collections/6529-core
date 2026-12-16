"use client";

import { useLayout } from "@/components/brain/my-stream/layout/LayoutContext";
import ClassicRetirementNotice from "@/components/core/classic-retirement/ClassicRetirementNotice";
import SearchBar from "@/components/core/search-bar/SearchBar";
import TitleBar from "@/components/header/titlebar/TitleBar";
import { CORE_TITLEBAR_HEIGHT_PX } from "@/components/header/titlebar/titlebar.constants";
import DesktopNotificationsBridge from "@/components/notifications/DesktopNotificationsBridge";
import { isElectron } from "@/helpers";
import type { CSSProperties } from "react";

export default function TitleBarWrapper({
  children,
}: {
  children: React.ReactNode;
}) {
  const { spaces } = useLayout();
  const layoutStyle = {
    "--classic-titlebar-height": `${CORE_TITLEBAR_HEIGHT_PX}px`,
    "--classic-notice-height": `${spaces.classicNoticeSpace}px`,
    "--desktop-top-inset":
      "calc(var(--classic-titlebar-height) + var(--classic-notice-height))",
  } as CSSProperties;

  return isElectron() ? (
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
