// Option+key shortcuts. Option+letter types characters (Option+N is the tilde dead key on a Mac), so letters
// do not fire while the user is typing. Option+digit switches views from anywhere, a text field included,
// since every nav item shows it. Nothing fires while composing text or inside a modal.

export interface ShortcutEvent {
  altKey: boolean;
  metaKey: boolean;
  ctrlKey: boolean;
  code: string;
  defaultPrevented: boolean;
  isComposing: boolean;
  target: EventTarget | null;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT";
}

export function matchShortcut<T extends { code: string }>(event: ShortcutEvent, shortcuts: readonly T[], modalOpen: boolean): T | null {
  if (!event.altKey || event.metaKey || event.ctrlKey) return null;
  if (event.defaultPrevented || event.isComposing || modalOpen) return null;
  if (!event.code.startsWith("Digit") && isEditableTarget(event.target)) return null;
  return shortcuts.find((s) => s.code === event.code) ?? null;
}

// Open modal dialogs only: a non-modal popover (the Search options) is also role=dialog with data-state=open,
// and must not stop the shortcuts.
export const MODAL_SELECTOR = "dialog[open]:modal, [role=alertdialog][data-state=open], [role=dialog][aria-modal=true][data-state=open]";
