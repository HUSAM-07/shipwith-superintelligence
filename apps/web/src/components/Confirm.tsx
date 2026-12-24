// Asks before something that can't be undone: `if (!(await confirmAction({ … }))) return;`. One
// dialog for the app (mounted once, in the shell), in place of the browser's own confirm box.
import { useSyncExternalStore } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";

export interface Question {
  title: string;
  /** What will happen, and what won't come back. */
  body: string;
  /** The button that does it, e.g. "Delete file". */
  action: string;
}

let open: { question: Question; answer: (yes: boolean) => void } | null = null;
/** Kept while the dialog fades out, so its words don't vanish first. */
let last: Question | null = null;
const subs = new Set<() => void>();
const changed = () => subs.forEach((f) => f());

export function confirmAction(question: Question): Promise<boolean> {
  open?.answer(false);
  last = question;
  return new Promise((resolve) => {
    open = {
      question,
      answer: (yes) => {
        open = null;
        changed();
        resolve(yes);
      },
    };
    changed();
  });
}

const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};

export function ConfirmHost() {
  const asked = useSyncExternalStore(subscribe, () => open);
  const q = asked?.question ?? last;
  return (
    <AlertDialog open={!!asked} onOpenChange={(o) => !o && asked?.answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{q?.title}</AlertDialogTitle>
          <AlertDialogDescription>{q?.body}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => asked?.answer(true)}>
            {q?.action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
