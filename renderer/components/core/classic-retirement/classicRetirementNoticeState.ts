// The banner and the title bar shortcut share this state.

type Listener = () => void;

const closed = { open: false, dialogOpen: false, focusSummary: false };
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

export function showClassicRetirementBanner(focusSummary: boolean): void {
  if (!notice.open) setNotice({ open: true, dialogOpen: false, focusSummary });
}

export function openClassicRetirementDialog(): void {
  if (!notice.dialogOpen) {
    setNotice({ open: true, dialogOpen: true, focusSummary: false });
  }
}

export function closeClassicRetirementDialog(): void {
  if (notice.dialogOpen) setNotice({ ...notice, dialogOpen: false });
}

export function closeClassicRetirementNotice(): void {
  if (notice.open) setNotice(closed);
}
