import { useState } from "react";
import { discordInstallUrl } from "./discordInstall";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f5f1e9]";

type Option = { id: string; label: string; detail: string; tradeOff: string };
type Step = {
  id: string;
  question: string;
  why: string;
  options: Option[];
  defaultId: string;
  command?: string;
};

const steps: Step[] = [
  {
    id: "test-user",
    question: "Has the operator added your Gmail address as a named test user?",
    why: "Gmail access is still in Google testing mode. Google only lets named test users connect, and Gmail access expires every 7 days in testing mode, so testers reconnect weekly. Everyone else is refused at the Google sign-in screen. This is a Google rule, not a MailDM choice.",
    defaultId: "not-sure",
    options: [
      {
        id: "yes",
        label: "Yes, I was added",
        detail: "You can connect Gmail in step 3.",
        tradeOff:
          "Google may still show an “unverified app” warning. That is normal in testing mode.",
      },
      {
        id: "not-sure",
        label: "I am not sure",
        detail:
          "Ask the operator before you start. One short message saves a failed sign-in.",
        tradeOff:
          "You can still read this guide and try /sample in Discord first.",
      },
      {
        id: "no",
        label: "No, not yet",
        detail: "Ask the operator to add your Gmail address, then come back.",
        tradeOff:
          "Until then, Gmail connection will fail. There is no way around this.",
      },
    ],
  },
  {
    id: "install",
    question: "Where will MailDM live in Discord?",
    why: "MailDM is a Discord app. You install it once, then talk to it in direct messages. All setup happens there. There is no web dashboard.",
    defaultId: "shared-server",
    options: [
      {
        id: "shared-server",
        label: "A server we both use",
        detail:
          "Install MailDM to a server you are in. Then open a DM with it and type /start.",
        tradeOff:
          "You need permission to add apps to that server, or ask someone who has it.",
      },
      {
        id: "private-server",
        label: "My own small server",
        detail:
          "Make a private server just for you and MailDM. Then DM it and type /start.",
        tradeOff:
          "One extra minute to create, but nobody else sees the app in their server.",
      },
    ],
  },
  {
    id: "gmail",
    question: "Which Gmail account should MailDM read?",
    why: "MailDM asks for read-only access. It can read unread mail to build your brief. It cannot send, delete, archive, or mark mail as read.",
    defaultId: "one",
    command: "/connect gmail",
    options: [
      {
        id: "one",
        label: "One account",
        detail: "Start with your main inbox. Simple to test.",
        tradeOff: "Mail in other inboxes will not be in the brief.",
      },
      {
        id: "more",
        label: "More than one account",
        detail: "Run /connect gmail again for each account, with a label.",
        tradeOff:
          "More mail can mean a longer brief and a little more AI cost.",
      },
    ],
  },
  {
    id: "provider",
    question: "Which AI provider will write your brief?",
    why: "You bring your own API key. MailDM does not pay for your AI use — your provider bills you directly. A paid provider account with billing set up may be required. Cost depends on the model you pick and how much unread mail you have, so check the provider's pricing page before you choose.",
    defaultId: "already-have",
    command: "/set-ai-provider, then /set-model",
    options: [
      {
        id: "already-have",
        label: "One I already pay for",
        detail:
          "OpenAI, Anthropic, and NVIDIA are supported. If you already have a key with one of them, start there.",
        tradeOff: "Fastest start. You can switch provider later.",
      },
      {
        id: "openai",
        label: "OpenAI",
        detail: "Pick this if you already use OpenAI or want its models.",
        tradeOff:
          "You need an OpenAI account and billing set up to get a working key.",
      },
      {
        id: "anthropic",
        label: "Anthropic",
        detail: "Pick this if you already use Anthropic or want its models.",
        tradeOff:
          "You need an Anthropic account and billing set up to get a working key.",
      },
      {
        id: "nvidia",
        label: "NVIDIA",
        detail: "Pick this if you already use NVIDIA's API catalog.",
        tradeOff:
          "Check what your NVIDIA account includes before you rely on it daily.",
      },
    ],
  },
  {
    id: "key",
    question: "How will you add your API key safely?",
    why: "Your key is like a password for your AI account. Anyone with it can spend your money. MailDM checks the key, encrypts it, and never shows it again.",
    defaultId: "modal",
    command: "/set-ai-key",
    options: [
      {
        id: "modal",
        label: "In the private DM form",
        detail:
          "Run /set-ai-key in a direct message with MailDM. Paste the key only into the form it opens.",
        tradeOff:
          "Never paste a key in a server channel, a screenshot, or this website.",
      },
    ],
  },
  {
    id: "time",
    question: "When should your brief arrive?",
    why: "There is no default time. Nothing is delivered until you set one. Pick a time in your own timezone, when you actually read messages.",
    defaultId: "morning",
    command: "/set-time",
    options: [
      {
        id: "morning",
        label: "In the morning",
        detail: "Good if you plan your day from your inbox.",
        tradeOff: "Mail that arrives later in the day waits until tomorrow.",
      },
      {
        id: "evening",
        label: "In the evening",
        detail: "Good if you clear the day's mail after work or class.",
        tradeOff: "Urgent morning mail is only seen in the evening brief.",
      },
    ],
  },
  {
    id: "test",
    question: "How will you check it works?",
    why: "Test once before you trust the daily schedule. On a quiet day, with no important unread mail, MailDM sends exactly: “No important unread mail today”.",
    defaultId: "both",
    command: "/sample, then /summary-now, then /settings",
    options: [
      {
        id: "both",
        label: "Sample first, then a real brief",
        detail:
          "/sample shows a pretend brief. /summary-now runs the real thing on your unread mail.",
        tradeOff:
          "The real brief uses a little of your AI credit. That is the point of the test.",
      },
      {
        id: "sample-only",
        label: "Sample only for now",
        detail: "See the shape of a brief without connecting anything.",
        tradeOff:
          "You will not know if Gmail, key, and time are right until the first scheduled brief.",
      },
    ],
  },
];

export default function Setup() {
  const [index, setIndex] = useState(0);
  const [choices, setChoices] = useState<Record<string, string>>(() =>
    Object.fromEntries(steps.map(step => [step.id, step.defaultId]))
  );
  const [done, setDone] = useState(false);
  const step = steps[index];
  const chosen = (s: Step) =>
    s.options.find(option => option.id === choices[s.id]) ?? s.options[0];

  return (
    <div className="min-h-screen bg-[#f5f1e9] px-5 py-5 text-[#1e2926] sm:px-8 lg:px-12">
      <main id="main-content" className="mx-auto max-w-3xl">
        <header className="flex items-center justify-between border-b border-[#1e2926]/15 pb-5">
          <a
            className={`flex min-h-11 items-center gap-3 rounded-full ${focusRing}`}
            href="/"
          >
            <span
              aria-hidden="true"
              className="grid h-9 w-9 place-items-center rounded-full bg-[#1e2926] font-['Playfair_Display'] text-xl text-[#f7f4ed]"
            >
              M
            </span>
            <span className="text-sm font-extrabold tracking-[-0.03em]">
              MailDM
            </span>
          </a>
          <span className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046]">
            Setup guide
          </span>
        </header>

        <article className="py-12 sm:py-16">
          <p className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.18em] text-[#3a5c4c]">
            One decision at a time
          </p>
          <h1 className="mt-5 font-['Playfair_Display'] text-5xl leading-[0.95] tracking-[-0.06em] sm:text-6xl">
            Set up MailDM, slowly.
          </h1>
          <p className="mt-6 max-w-2xl text-lg leading-8 text-[#43564c]">
            Answer one small question at a time. Each step shows the trade-off
            and a sensible default. Nothing you pick here is saved or sent
            anywhere — the real setup happens in Discord.
          </p>
          <p className="mt-4 max-w-2xl rounded-2xl border border-[#8a6d2f]/40 bg-[#f3ead2] px-4 py-3 text-sm leading-6 text-[#4d3f16]">
            <strong>Private beta:</strong> only named Gmail test users can
            connect while Google testing mode lasts.
            {!discordInstallUrl &&
              " The Discord install link is not published yet, so treat this as a preview of joining."}
          </p>

          {!done ? (
            <section
              aria-labelledby="setup-question"
              className="mt-10 rounded-[1.5rem] border border-[#20312c]/10 bg-[#fdfbf6] p-6 shadow-[0_24px_70px_rgba(33,52,45,0.10)] sm:p-9"
            >
              <div className="flex items-center justify-between gap-4">
                <p
                  aria-live="polite"
                  className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046]"
                >
                  Step {index + 1} of {steps.length}
                </p>
                {step.command && (
                  <p className="font-['DM_Mono'] text-[11px] text-[#3d5046]">
                    {step.command}
                  </p>
                )}
              </div>
              <div
                aria-hidden="true"
                className="mt-3 h-2 overflow-hidden rounded-full bg-[#dce6d7]"
              >
                <div
                  className="h-full rounded-full bg-[#2f5848] transition-[width] duration-300 motion-reduce:transition-none"
                  style={{ width: `${((index + 1) / steps.length) * 100}%` }}
                />
              </div>

              <h2
                id="setup-question"
                className="mt-7 font-['Playfair_Display'] text-3xl tracking-[-0.04em] sm:text-4xl"
              >
                {step.question}
              </h2>
              <p className="mt-4 leading-7 text-[#43564c]">{step.why}</p>

              <div
                aria-label="Your options"
                className="mt-7 grid gap-3"
                role="radiogroup"
              >
                {step.options.map(option => {
                  const selected = choices[step.id] === option.id;
                  return (
                    <button
                      aria-checked={selected}
                      className={`min-h-11 rounded-2xl border p-4 text-left transition-colors ${selected ? "border-[#2f5848] bg-[#eef3ea]" : "border-[#20312c]/15 bg-white/60 hover:border-[#2f5848]/50"} ${focusRing}`}
                      key={option.id}
                      onClick={() =>
                        setChoices(current => ({
                          ...current,
                          [step.id]: option.id,
                        }))
                      }
                      role="radio"
                      type="button"
                    >
                      <span className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-[#24342e]">
                        {option.label}
                        {option.id === step.defaultId && (
                          <span className="rounded-full bg-[#dce6d7] px-2 py-0.5 font-['DM_Mono'] text-[11px] uppercase tracking-[0.1em] text-[#335144]">
                            Default
                          </span>
                        )}
                        {selected && (
                          <span className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.1em] text-[#2f5848]">
                            Chosen
                          </span>
                        )}
                      </span>
                      <span className="mt-1 block text-sm leading-6 text-[#43564c]">
                        {option.detail}
                      </span>
                      <span className="mt-1 block text-sm leading-6 text-[#43564c]">
                        <strong className="text-[#24342e]">Trade-off:</strong>{" "}
                        {option.tradeOff}
                      </span>
                    </button>
                  );
                })}
              </div>

              <div className="mt-8 flex flex-wrap items-center justify-between gap-3">
                <button
                  className={`inline-flex min-h-11 items-center rounded-full border border-[#2d4039]/30 px-5 text-sm font-semibold text-[#2b3d35] hover:bg-white/60 disabled:cursor-not-allowed disabled:opacity-40 ${focusRing}`}
                  disabled={index === 0}
                  onClick={() => setIndex(current => Math.max(0, current - 1))}
                  type="button"
                >
                  ← Back
                </button>
                <button
                  className={`inline-flex min-h-11 items-center rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] hover:bg-[#31473f] ${focusRing}`}
                  onClick={() =>
                    index === steps.length - 1
                      ? setDone(true)
                      : setIndex(current => current + 1)
                  }
                  type="button"
                >
                  {index === steps.length - 1
                    ? "See my summary →"
                    : "Next question →"}
                </button>
              </div>
            </section>
          ) : (
            <section
              aria-labelledby="setup-summary"
              className="mt-10 rounded-[1.5rem] border border-[#20312c]/10 bg-[#fdfbf6] p-6 shadow-[0_24px_70px_rgba(33,52,45,0.10)] sm:p-9"
            >
              <p
                aria-live="polite"
                className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046]"
              >
                Confirm back
              </p>
              <h2
                id="setup-summary"
                className="mt-4 font-['Playfair_Display'] text-3xl tracking-[-0.04em] sm:text-4xl"
              >
                Here is what you chose.
              </h2>
              <p className="mt-4 leading-7 text-[#43564c]">
                Read it once. If any line is wrong, go back and change it.
                Nothing is saved yet.
              </p>
              <dl className="mt-7 divide-y divide-[#20312c]/10 border-y border-[#20312c]/10">
                {steps.map(s => (
                  <div
                    className="grid gap-1 py-4 sm:grid-cols-[1fr_auto] sm:gap-6"
                    key={s.id}
                  >
                    <div>
                      <dt className="text-sm font-extrabold text-[#24342e]">
                        {s.question}
                      </dt>
                      <dd className="mt-1 text-sm leading-6 text-[#43564c]">
                        {chosen(s).label} — {chosen(s).detail}
                      </dd>
                    </div>
                    {s.command && (
                      <dd className="font-['DM_Mono'] text-[11px] leading-5 text-[#3d5046]">
                        {s.command}
                      </dd>
                    )}
                  </div>
                ))}
              </dl>

              {choices["test-user"] !== "yes" && (
                <p className="mt-6 rounded-2xl border border-[#8a6d2f]/40 bg-[#f3ead2] px-4 py-3 text-sm leading-6 text-[#4d3f16]">
                  <strong>First job:</strong> ask the operator to add your Gmail
                  address as a named test user. Without that, Google will refuse
                  the connection.
                </p>
              )}

              <h3 className="mt-8 text-lg font-extrabold tracking-[-0.03em] text-[#24342e]">
                Then, in Discord, in this order
              </h3>
              <ol className="mt-3 list-decimal space-y-2 pl-5 leading-7 text-[#43564c]">
                <li>
                  {discordInstallUrl
                    ? "Install MailDM with the button below, then open a DM with it."
                    : "Wait for the operator to publish the Discord install link, then install MailDM and open a DM with it."}
                </li>
                <li>
                  Type <code className="font-['DM_Mono'] text-sm">/start</code>,
                  then <code className="font-['DM_Mono'] text-sm">/sample</code>{" "}
                  to see a pretend brief.
                </li>
                <li>
                  Type{" "}
                  <code className="font-['DM_Mono'] text-sm">
                    /connect gmail
                  </code>{" "}
                  and approve read-only access.
                </li>
                <li>
                  Type{" "}
                  <code className="font-['DM_Mono'] text-sm">
                    /set-ai-provider
                  </code>
                  , <code className="font-['DM_Mono'] text-sm">/set-model</code>
                  , then{" "}
                  <code className="font-['DM_Mono'] text-sm">/set-ai-key</code>{" "}
                  in the DM form.
                </li>
                <li>
                  Type{" "}
                  <code className="font-['DM_Mono'] text-sm">/set-time</code>{" "}
                  and pick your time and timezone. No time set means no brief.
                </li>
                <li>
                  Type{" "}
                  <code className="font-['DM_Mono'] text-sm">/summary-now</code>{" "}
                  once, then{" "}
                  <code className="font-['DM_Mono'] text-sm">/settings</code> to
                  confirm everything.
                </li>
              </ol>

              <div className="mt-8 flex flex-wrap gap-3">
                {discordInstallUrl ? (
                  <a
                    className={`inline-flex min-h-11 items-center rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] hover:bg-[#31473f] ${focusRing}`}
                    href={discordInstallUrl}
                    rel="noreferrer"
                    target="_blank"
                  >
                    Add MailDM to Discord ↗
                  </a>
                ) : (
                  <p className="flex min-h-11 items-center rounded-full border border-[#2d4039]/30 px-5 text-sm font-semibold text-[#2b3d35]">
                    Install link not published yet
                  </p>
                )}
                <button
                  className={`inline-flex min-h-11 items-center rounded-full border border-[#2d4039]/30 px-5 text-sm font-semibold text-[#2b3d35] hover:bg-white/60 ${focusRing}`}
                  onClick={() => {
                    setDone(false);
                    setIndex(0);
                  }}
                  type="button"
                >
                  Start again
                </button>
              </div>
            </section>
          )}
        </article>

        <footer className="flex flex-wrap gap-x-2 border-t border-[#1e2926]/15 py-4 font-['DM_Mono'] text-[11px] uppercase tracking-[0.13em] text-[#3d5046]">
          {[
            ["Home", "/"],
            ["Privacy", "/privacy"],
            ["Terms", "/terms"],
            ["Status", "/status"],
          ].map(([label, href]) => (
            <a
              className={`inline-flex min-h-11 items-center rounded-full px-2 hover:text-[#1e2926] ${focusRing}`}
              href={href}
              key={href}
            >
              {label}
            </a>
          ))}
        </footer>
      </main>
    </div>
  );
}
