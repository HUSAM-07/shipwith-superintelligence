// First run's "Connect your intelligence" (03-connect-ux.md §7): an account with no model connected
// sees the add wizard's Source step. Picking a source continues in Settings → Models; coming back
// without a working connection shows it again, until one works or you skip it. In the Mac app the
// subscription cards already say what this Mac has ("Found · signed in as …"), so connecting is one click.
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useConnections, useThisRunnerId } from "../../lib/connections";
import { statusView } from "../../lib/connections.logic";
import { useStore } from "../../lib/store";
import { Modal } from "../controls";
import { SourceStep } from "../settings/models/AddConnectionWizard";
import { onboarding, type OnboardingStep } from "./onboarding.logic";

const KEY = "shipwith.onboarding.models";
const keyFor = (account: string) => `${KEY}.${account}`;

function readStep(account: string): OnboardingStep {
  try {
    // Before this was kept per account, "1" meant skipped: the account that finds it takes it over.
    if (localStorage.getItem(KEY) === "1") {
      localStorage.removeItem(KEY);
      localStorage.setItem(keyFor(account), "skipped");
    }
    return localStorage.getItem(keyFor(account)) as OnboardingStep;
  } catch {
    return "skipped";
  }
}

/** `hold`: something else is asking first (this Mac's setup, or Settings is open). */
export function ConnectOnboarding({ hold = false }: { hold?: boolean }) {
  const account = useStore((s) => s.me?.id ?? "");
  const { connections, runners } = useConnections();
  const thisRunnerId = useThisRunnerId();
  const navigate = useNavigate();
  const [saved, setSaved] = useState<OnboardingStep>(() => readStep(account));
  const { step, open } = onboarding(saved, connections && connections.map((c) => statusView(c, { runners, now: Date.now(), thisRunnerId })));
  const go = (next: OnboardingStep) => {
    setSaved(next);
    try {
      localStorage.setItem(keyFor(account), next ?? "");
    } catch {
      // storage unavailable: it asks again next visit
    }
  };
  useEffect(() => {
    if (step !== saved) go(step);
  }, [step, saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const skip = () => go("skipped");
  return (
    <Modal open={open && !hold} onClose={skip} title="Connect your intelligence" width={680}>
      <div className="space-y-4">
        <p className="text-[13.5px] text-foreground-2">Your agents think with the models you bring: your Claude or ChatGPT plan through your own machine, or an API key. You can add more later in Settings → Models.</p>
        <SourceStep
          compact
          onPick={(s) => {
            go("connecting");
            navigate(`/app/settings/models/new?source=${encodeURIComponent(s.driverId)}`);
          }}
        />
        <div className="flex justify-end">
          <Button variant="ghost" onClick={skip}>
            Skip for now
          </Button>
        </div>
      </div>
    </Modal>
  );
}
