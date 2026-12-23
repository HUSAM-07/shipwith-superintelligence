// First run's one sequence, per account: (Mac app) use this Mac → set up its CLIs → connect a model.
// Choosing a source is only a step: it's finished by a connection that works, or by "Skip for now".
import { isReady, type StatusView } from "../../lib/connections.logic";

/** `null`: not started. `connecting`: picked a source and went to connect it. */
export type OnboardingStep = null | "connecting" | "done" | "skipped";

/** What to do, given each connection's status (null: not loaded yet). */
export function onboarding(step: OnboardingStep, views: StatusView[] | null): { step: OnboardingStep; open: boolean } {
  if (step === "done" || step === "skipped" || !views) return { step, open: false };
  // At its usage limit is still connected.
  if (views.some((v) => isReady(v) || v.kind === "limited")) return { step: "done", open: false };
  // A connection made some other way that needs attention says so in Settings and in the chat.
  return { step, open: views.length === 0 || (step === "connecting" && !views.some((v) => v.kind === "checking")) };
}
