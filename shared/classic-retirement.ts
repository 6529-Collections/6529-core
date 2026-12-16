// The last 6529 Desktop Classic update points its users to 6529 Desktop
// (6529 decision D256). Pure values and timing shared by the notice and tests.

/** The 6529 Desktop download page on the website (app/desktop/page.tsx). */
export const DESKTOP_DOWNLOAD_PAGE = "https://6529.io/desktop";

/** Classic main-process store key holding when the notice was last dismissed. */
export const CLASSIC_RETIREMENT_DISMISSED_KEY =
  "classic-retirement-notice-dismissed-at";

/** "Remind me later" hides the full notice for this long. */
export const CLASSIC_RETIREMENT_REMIND_AFTER_MS = 3 * 24 * 60 * 60 * 1000;

/** A stored dismissal time, or null when the value is missing or unusable. */
export function readDismissedAt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

/**
 * Whether the full notice shows now. It shows until it is dismissed, and
 * again once the reminder interval has passed. A dismissal stamped in the
 * future (the clock moved back) does not hide it.
 */
export function shouldShowClassicRetirementNotice(
  dismissedAt: unknown,
  now: number,
): boolean {
  const at = readDismissedAt(dismissedAt);
  if (at === null || at > now) return true;
  return now - at >= CLASSIC_RETIREMENT_REMIND_AFTER_MS;
}

/** Milliseconds until a dismissed notice returns; 0 when it shows now. */
export function msUntilClassicRetirementReminder(
  dismissedAt: unknown,
  now: number,
): number {
  if (shouldShowClassicRetirementNotice(dismissedAt, now)) return 0;
  const at = readDismissedAt(dismissedAt) as number;
  return at + CLASSIC_RETIREMENT_REMIND_AFTER_MS - now;
}
