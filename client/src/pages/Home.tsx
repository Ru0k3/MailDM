import { discordInstallUrl } from "./discordInstall";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f5f1e9]";

export default function Home() {
  return (
    <div className="min-h-screen overflow-hidden bg-[#f5f1e9] text-[#1e2926]">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 -z-0 opacity-[0.38] [background-image:linear-gradient(rgba(52,69,62,0.07)_1px,transparent_1px),linear-gradient(90deg,rgba(52,69,62,0.07)_1px,transparent_1px)] [background-size:52px_52px]"
      />
      <main
        id="main-content"
        className="relative z-10 mx-auto max-w-[1440px] px-5 pb-8 pt-5 sm:px-8 lg:px-12"
      >
        <header className="flex items-center justify-between border-b border-[#1e2926]/15 pb-5">
          <a
            aria-label="MailDM home"
            className={`group flex min-h-11 items-center gap-3 rounded-full ${focusRing}`}
            href="/"
          >
            <span
              aria-hidden="true"
              className="grid h-9 w-9 place-items-center rounded-full bg-[#1e2926] font-['Playfair_Display'] text-xl text-[#f7f4ed] transition-transform duration-200 group-hover:scale-105 motion-reduce:transition-none motion-reduce:group-hover:scale-100"
            >
              M
            </span>
            <span className="text-sm font-extrabold tracking-[-0.03em]">
              MailDM
            </span>
          </a>
          <a
            className={`flex min-h-11 items-center gap-2 rounded-full px-2 font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046] transition-colors hover:text-[#1e2926] ${focusRing}`}
            href="/status"
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-[#4c7a5f]"
            />{" "}
            Private beta · read only
          </a>
        </header>

        <section className="grid items-center gap-12 py-12 lg:min-h-[610px] lg:grid-cols-[1.08fr_0.92fr] lg:gap-20 lg:py-20">
          <div className="max-w-2xl">
            <p className="mb-6 flex items-center gap-2 font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046]">
              <span aria-hidden="true" className="h-px w-8 bg-[#3d5046]" /> A
              quieter way to start
            </p>
            <h1 className="max-w-[760px] font-['Playfair_Display'] text-[clamp(2.9rem,8vw,7.2rem)] leading-[0.91] tracking-[-0.065em] text-[#1d2925]">
              Your unread mail,
              <br />
              <em className="font-normal text-[#4a6f5e]">distilled.</em>
            </h1>
            <p className="mt-8 max-w-lg text-base leading-7 text-[#43564c] sm:text-lg">
              MailDM gathers only your unread Gmail messages, finds the signal,
              and delivers a considered daily brief straight to Discord.
              Everything is managed in Discord — there is no web dashboard.
            </p>
            <p className="mt-5 max-w-lg rounded-2xl border border-[#8a6d2f]/40 bg-[#f3ead2] px-4 py-3 text-sm leading-6 text-[#4d3f16]">
              <strong>Private beta.</strong> Gmail access is still in Google
              testing mode, so only named test users can connect right now, and
              Gmail access expires every 7 days, so testers reconnect weekly. If
              the operator has not added your Gmail address as a test user,
              Google will refuse the connection.
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row sm:items-center">
              {discordInstallUrl ? (
                <a
                  className={`inline-flex h-12 items-center justify-center gap-3 rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] transition duration-200 hover:-translate-y-0.5 hover:bg-[#31473f] motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${focusRing}`}
                  href={discordInstallUrl}
                  rel="noreferrer"
                  target="_blank"
                >
                  Add MailDM to Discord <span aria-hidden="true">↗</span>
                </a>
              ) : (
                <a
                  className={`inline-flex h-12 items-center justify-center gap-3 rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] transition duration-200 hover:-translate-y-0.5 hover:bg-[#31473f] motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${focusRing}`}
                  href="/setup"
                >
                  Check if you can join <span aria-hidden="true">→</span>
                </a>
              )}
              <a
                className={`inline-flex h-12 items-center justify-center rounded-full border border-[#2d4039]/30 px-6 text-sm font-semibold text-[#2b3d35] transition-colors hover:border-[#2d4039]/60 hover:bg-white/50 ${focusRing}`}
                href="/setup"
              >
                Setup guide, one step at a time
              </a>
            </div>
            {!discordInstallUrl && (
              <p className="mt-4 max-w-lg text-sm leading-6 text-[#43564c]">
                The Discord install link is not published yet, so there is
                nothing to click through to today. The setup guide shows exactly
                what you will need once it is.
              </p>
            )}
            <p className="mt-5 font-['DM_Mono'] text-[11px] leading-5 text-[#3d5046]">
              Read-only Gmail access · Your AI key stays yours · No inbox
              changes
            </p>
          </div>

          <div className="relative mx-auto w-full max-w-[520px] lg:mx-0 lg:justify-self-end">
            <div
              aria-hidden="true"
              className="absolute -left-5 top-[13%] hidden h-28 w-28 rounded-full border border-[#92ae9d]/60 lg:block"
            />
            <div
              aria-hidden="true"
              className="absolute -right-5 bottom-[9%] h-28 w-28 rounded-[2rem] bg-[#dce6d7] sm:h-36 sm:w-36"
            />
            <div className="relative rounded-[2rem] border border-white/80 bg-[#fdfbf6]/85 p-3 shadow-[0_24px_70px_rgba(33,52,45,0.12)] backdrop-blur-sm sm:p-4">
              <div className="rounded-[1.45rem] bg-[#20312c] p-5 text-[#f6f1e7] sm:p-6">
                <div className="flex items-center justify-between border-b border-white/15 pb-4">
                  <div>
                    <p className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.18em] text-[#c3d4c9]">
                      MailDM · daily brief
                    </p>
                    <p className="mt-1 text-sm font-bold">
                      Good morning, Alex.
                    </p>
                  </div>
                  <span
                    aria-hidden="true"
                    className="grid h-8 w-8 place-items-center rounded-full border border-white/15 font-['Playfair_Display'] text-sm"
                  >
                    M
                  </span>
                </div>
                <div className="py-5">
                  <p className="text-lg font-bold tracking-[-0.03em]">
                    3 things worth your attention
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[#c3d4c9]">
                    A sample view only. Your data stays private. On a quiet day
                    you get exactly this instead: “No important unread mail
                    today”.
                  </p>
                </div>
                <div className="space-y-3">
                  {[
                    [
                      "01",
                      "Time-sensitive",
                      "A deadline is approaching in your work inbox.",
                    ],
                    [
                      "02",
                      "Needs a reply",
                      "A conversation is waiting for your decision.",
                    ],
                    [
                      "03",
                      "Worth reading",
                      "One update has useful context for today.",
                    ],
                  ].map(([number, title, detail]) => (
                    <div
                      className="flex gap-3 rounded-2xl border border-white/10 bg-white/[0.055] p-3.5"
                      key={number}
                    >
                      <span
                        aria-hidden="true"
                        className="font-['DM_Mono'] text-[11px] text-[#b9d2c2]"
                      >
                        {number}
                      </span>
                      <div>
                        <p className="text-xs font-bold">{title}</p>
                        <p className="mt-1 text-[11px] leading-4 text-[#c3d4c9]">
                          {detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-5 flex items-center justify-between border-t border-white/15 pt-4 font-['DM_Mono'] text-[11px] uppercase tracking-[0.12em] text-[#c3d4c9]">
                  <span>At a time you choose</span>
                  <span>Delivered by DM</span>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section
          className="grid gap-px overflow-hidden rounded-[1.5rem] border border-[#1d2925]/15 bg-[#1d2925]/15 md:grid-cols-3"
          id="how-it-works"
        >
          {[
            [
              "01",
              "Connect Gmail",
              "Named test users approve strictly read-only access with /connect gmail. MailDM cannot send, delete, or mark mail as read.",
            ],
            [
              "02",
              "Bring your own AI key",
              "Choose OpenAI, Anthropic, or NVIDIA, then add your own API key. Your provider bills you directly for usage — a paid provider account with billing set up may be required, and cost depends on the model and how much unread mail you have.",
            ],
            [
              "03",
              "Pick your time",
              "There is no default time. Nothing is delivered until you run /set-time and choose a time in your own timezone.",
            ],
          ].map(([number, title, detail]) => (
            <article className="bg-[#f7f4ed] p-7 sm:p-8" key={number}>
              <p
                aria-hidden="true"
                className="font-['DM_Mono'] text-[11px] tracking-[0.18em] text-[#3a5c4c]"
              >
                {number}
              </p>
              <h2 className="mt-10 text-lg font-extrabold tracking-[-0.035em] text-[#24342e]">
                {title}
              </h2>
              <p className="mt-2 max-w-[320px] text-sm leading-6 text-[#43564c]">
                {detail}
              </p>
            </article>
          ))}
        </section>

        <section
          className="mt-5 grid gap-5 rounded-[1.5rem] bg-[#dce6d7] px-7 py-8 sm:px-10 lg:grid-cols-[1fr_auto] lg:items-center"
          id="start"
        >
          <div>
            <p className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#335144]">
              Ready when you are
            </p>
            <h2 className="mt-3 font-['Playfair_Display'] text-3xl tracking-[-0.045em] text-[#273a33] sm:text-4xl">
              {discordInstallUrl ? (
                <>
                  Add MailDM, then type{" "}
                  <span className="rounded-lg bg-[#f5f1e9] px-2 py-1 font-['DM_Mono'] text-lg">
                    /start
                  </span>{" "}
                  in Discord.
                </>
              ) : (
                "First, check the setup guide."
              )}
            </h2>
            <p className="mt-3 max-w-xl text-sm leading-6 text-[#335144]">
              {discordInstallUrl
                ? "After installing, open a direct message with MailDM and run /start. It will guide account linking, AI setup, and your delivery time privately."
                : "The install link is not published yet. The guide walks through each decision — test-user access, provider, key, and time — so you know what joining will involve."}
            </p>
          </div>
          <a
            className={`inline-flex h-12 items-center justify-center rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] transition-colors hover:bg-[#31473f] ${focusRing}`}
            href={discordInstallUrl ?? "/setup"}
            {...(discordInstallUrl
              ? { rel: "noreferrer", target: "_blank" }
              : {})}
          >
            {discordInstallUrl
              ? "Add MailDM to Discord ↗"
              : "Open the setup guide →"}
          </a>
        </section>

        <footer className="flex flex-col gap-1 px-1 py-6 font-['DM_Mono'] text-[11px] uppercase tracking-[0.12em] text-[#3d5046] sm:flex-row sm:items-center sm:justify-between">
          <span className="flex min-h-11 items-center">
            MailDM · Gmail first
          </span>
          <nav aria-label="Footer" className="flex flex-wrap gap-x-2">
            {[
              ["Privacy", "/privacy"],
              ["Terms", "/terms"],
              ["Gmail readiness", "/gmail-readiness"],
              ["Setup", "/setup"],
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
          </nav>
        </footer>
      </main>
    </div>
  );
}
