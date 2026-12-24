// The Mac app lets a closed window go after a while to free its memory, and asks here first. Drafts
// are kept (unsent.ts) and the page reopens where it was; anything else unfinished keeps the window.
import { unfinished } from "./unsent";

declare global {
  interface Window {
    /** Asked by the Mac app (apps/desktop window.ts). */
    shipwithCanLetGo?: () => boolean;
  }
}

/** Text someone may have typed outside a chat: a form, an editor. */
function hasTypedText(): boolean {
  const fields = document.querySelectorAll<HTMLElement>("input, textarea, [contenteditable='true']");
  return [...fields].some((el) => {
    if (el.closest("[data-composer]")) return false; // a draft, kept
    if (el instanceof HTMLInputElement) return !/^(button|checkbox|radio|submit|hidden|range|color|image|reset)$/.test(el.type) && el.value !== "";
    if (el instanceof HTMLTextAreaElement) return el.value !== "";
    return !!el.textContent?.trim();
  });
}

export function canLetGo(): boolean {
  return !unfinished() && !document.querySelector("[role='dialog'], [role='alertdialog'], [data-terminal]") && !hasTypedText();
}

window.shipwithCanLetGo = canLetGo;
