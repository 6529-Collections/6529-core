// Whether the "6529 Desktop replaces Classic" card is open. The title bar's
// button opens it; the card closes itself. Shared through this small store so
// neither component has to own the other.

type Listener = () => void;

let open = false;
const listeners = new Set<Listener>();

function setOpen(value: boolean): void {
  if (open === value) return;
  open = value;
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

export const getClassicRetirementNoticeOpen = (): boolean => open;
export const getServerClassicRetirementNoticeOpen = (): boolean => false;

export function openClassicRetirementNotice(): void {
  setOpen(true);
}

export function closeClassicRetirementNotice(): void {
  setOpen(false);
}
