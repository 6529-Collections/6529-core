// Whether the "6529 Desktop replaces Classic" card is open. The title bar's
// button opens it; the card closes itself. Shared through this small store so
// neither component has to own the other.

type Listener = () => void;

const closed = { open: false, focusHeading: false };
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

export function openClassicRetirementNotice(focusHeading = false): void {
  if (!notice.open || focusHeading) setNotice({ open: true, focusHeading });
}

export function closeClassicRetirementNotice(): void {
  if (notice.open) setNotice(closed);
}
