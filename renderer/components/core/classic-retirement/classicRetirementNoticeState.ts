// The banner and the title bar shortcut share this state.

type Listener = () => void;

const closed = { open: false, expanded: false, focusSummary: false };
let notice = closed;
const listeners = new Set<Listener>();
export const CLASSIC_RETIREMENT_BUTTON_ID = "classic-retirement-notice-button";

function setNotice(value: typeof closed): void {
  notice = value;
  for (const listener of listeners) listener();
}

export function subscribeClassicRetirementNotice(
  listener: Listener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const getClassicRetirementNotice = () => notice;
export const getServerClassicRetirementNotice = () => closed;

export function openClassicRetirementNotice(expanded = false): void {
  if (!notice.open || expanded) {
    setNotice({ open: true, expanded, focusSummary: expanded });
  }
}

export function toggleClassicRetirementNoticeDetails(): void {
  if (notice.open) {
    setNotice({ ...notice, expanded: !notice.expanded, focusSummary: false });
  }
}

export function closeClassicRetirementNotice(): void {
  if (notice.open) setNotice(closed);
}
