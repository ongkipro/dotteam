import type { RefObject } from "react";

/** Opens a create form by a command of the palette: at once and without its button (`ui.shortcuts`, TASK-120). */
export interface FormShortcut {
  returnFocusRef: RefObject<HTMLElement | null>;
  /** `leaves`: another page opens with it. */
  onClose: (leaves: boolean) => void;
}

/** The dialog has no trigger to return to, and its entries go with it, so a click beside it does not close it. */
export function shortcutDialogProps({ returnFocusRef }: FormShortcut) {
  return {
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      returnFocusRef.current?.focus();
    },
    onInteractOutside: (event: Event) => event.preventDefault(),
  };
}
