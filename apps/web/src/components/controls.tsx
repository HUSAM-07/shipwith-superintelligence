// Overlays and form controls built on the shadcn primitives (components/ui/*), with the props
// the app has always used, so call sites stay simple.
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/** A dialog: a centred card on larger screens, a bottom sheet on phones. */
export function Modal({ open, onClose, title, children, width = 520 }: { open: boolean; onClose: () => void; title: string; children: ReactNode; width?: number }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        style={{ maxWidth: width }}
        className={cn(
          "w-full gap-0 overflow-hidden p-0",
          // Phones: a bottom sheet clear of the home indicator.
          "max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:pb-[env(safe-area-inset-bottom)]",
        )}
      >
        <DialogHeader className="px-6 pt-5 pb-2 text-left">
          <DialogTitle className="text-lg font-medium">{title}</DialogTitle>
          <DialogDescription className="sr-only">{title}</DialogDescription>
        </DialogHeader>
        <div className="max-h-[78dvh] overflow-y-auto overscroll-contain px-6 pt-2 pb-6 sm:max-h-[72dvh]">{children}</div>
      </DialogContent>
    </Dialog>
  );
}

/** An on/off switch with an optional label. */
export function Toggle({ checked, onChange, label, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; ariaLabel?: string }) {
  return (
    <label className="inline-flex cursor-pointer items-center gap-3 text-[15px]">
      <Switch checked={checked} onCheckedChange={onChange} aria-label={ariaLabel} />
      {label && <span>{label}</span>}
    </label>
  );
}
