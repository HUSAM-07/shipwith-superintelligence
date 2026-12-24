import { ArrowLeft } from "@/components/icons";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Logo, Wordmark } from "../components/ui";

const UPDATED = "October 24, 2026";
const CONTACT = "uni.husam@gmail.com";

function LegalPage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background text-foreground">
      <div className="mx-auto max-w-[720px] px-5 py-12 sm:px-8">
        <Link to="/" className="mb-10 inline-flex items-center gap-2 text-[14px] text-muted-foreground hover:text-foreground">
          <ArrowLeft size={15} /> <Logo size={20} /> <Wordmark />
        </Link>
        <h1 className="text-display-lg font-medium">{title}</h1>
        <p className="mt-2 text-[14px] text-muted-foreground">Last updated {UPDATED}</p>
        <div className="legal mt-8 space-y-6 text-[15px] leading-[1.6] text-foreground-2 [&_h2]:mt-10 [&_h2]:text-[19px] [&_h2]:font-medium [&_h2]:text-foreground [&_li]:ml-5 [&_li]:list-disc [&_a]:underline">{children}</div>
      </div>
    </div>
  );
}

export function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        shipwith (app.shipwith.si) runs always-on AI assistants ("bots") for you. This policy explains what shipwith stores, why, and who it's shared with. Questions: <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>

      <h2>What shipwith stores</h2>
      <ul>
        <li>Your account: email, name and, if you set a password, a salted hash of it.</li>
        <li>What you and your bots create: messages, bot settings, memories, routines, skills, images you attach, and files on your account's computer.</li>
        <li>Credentials for services you connect (your OpenRouter key, Telegram and Slack tokens, Google access), encrypted at rest.</li>
        <li>Usage records such as run history and model cost, so you can see what your bots did.</li>
      </ul>

      <h2>How shipwith uses it</h2>
      <p>
        Only to run your bots: to answer you, carry out the tasks and routines you set up, and show you their activity. shipwith doesn't sell your data, doesn't show ads, and doesn't use your data to
        train AI models.
      </p>

      <h2>Signing in with Google or Apple</h2>
      <p>
        If you sign in with Google or Apple, shipwith receives your name, your email address (with Apple this can be a private relay address from Hide My Email) and an account identifier from
        that provider. shipwith uses them only to sign you in and to find your account. It doesn't receive your password or any other data from those accounts. You can see and disconnect sign-in
        methods under Settings.
      </p>

      <h2>Google user data</h2>
      <p>If you connect Google on the Connect apps page, shipwith asks for access to:</p>
      <ul>
        <li>Gmail: send email you ask a bot to send. shipwith can't read your inbox or your drafts.</li>
        <li>Google Drive: only files shipwith creates or that you open with shipwith.</li>
        <li>Google Docs: create, read and append to documents you point your bots at.</li>
        <li>Your Google account email, to show which account is connected.</li>
      </ul>
      <p>
        shipwith reads Google data only when one of your bots needs it for something you asked for or set up. To do that, the relevant content is sent to the AI model your bot uses, through your own
        OpenRouter account. Google data isn't stored apart from what ends up in your bot's conversation (for example, a summary you asked for), isn't shared with anyone else, isn't used for
        advertising, and isn't read by people unless you ask us to for support, or it's needed for security or the law.
      </p>
      <p>
        shipwith's use and transfer of information received from Google APIs to any other app will adhere to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy" target="_blank" rel="noreferrer">
          Google API Services User Data Policy
        </a>
        , including the Limited Use requirements.
      </p>

      <h2>Who else processes your data</h2>
      <ul>
        <li>Cloudflare hosts shipwith and stores its data.</li>
        <li>OpenRouter and the model provider you choose process the prompts your bots send, under your OpenRouter account and their own terms.</li>
        <li>Google, Telegram and Slack, only if you connect them, to carry out actions there.</li>
        <li>Google and Apple, if you sign in with them, to confirm who you are.</li>
      </ul>

      <h2>Your choices</h2>
      <ul>
        <li>Disconnect any service on the Connect apps page at any time. Disconnecting Google also revokes shipwith's access. You can revoke it from Google too, at myaccount.google.com/permissions.</li>
        <li>You can view and delete your bots' memories in the app.</li>
        <li>To delete your account and its data, email {CONTACT}.</li>
      </ul>
    </LegalPage>
  );
}

export function TermsPage() {
  return (
    <LegalPage title="Terms of Service">
      <p>By using shipwith (app.shipwith.si, the shipwith CLI and shipwith's Telegram and Slack integrations) you agree to these terms.</p>

      <h2>The service</h2>
      <p>
        shipwith is an early-stage service that runs AI bots on your behalf. It's provided as is, without warranties, and it may change or be unavailable at times. AI output can be wrong; check
        anything important before you rely on it.
      </p>

      <h2>Your responsibilities</h2>
      <ul>
        <li>You're responsible for what your bots do with the access you give them, including email they send and changes they make in connected services. Sensitive actions ask for your approval.</li>
        <li>Model calls run on your own OpenRouter key, and you pay OpenRouter for them.</li>
        <li>Don't use shipwith for anything illegal, to send spam, to harm others, or to break the terms of the services you connect.</li>
        <li>Keep your login and API tokens private.</li>
      </ul>

      <h2>Accounts</h2>
      <p>We may suspend accounts that abuse the service or put others at risk. You can stop using shipwith and ask us to delete your account at any time.</p>

      <h2>Liability</h2>
      <p>To the extent the law allows, shipwith isn't liable for indirect or consequential damages, or for losses caused by AI output or actions your bots take with your approval or configuration.</p>

      <h2>Contact</h2>
      <p>
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>
      </p>
    </LegalPage>
  );
}
