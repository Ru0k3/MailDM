export default function Terms() {
  return (
    <div className="min-h-screen bg-[#f5f1e9] px-5 py-5 text-[#1e2926] sm:px-8 lg:px-12">
      <main id="main-content" className="mx-auto max-w-3xl">
        <header className="flex items-center justify-between border-b border-[#1e2926]/15 pb-5">
          <a
            className="flex min-h-11 items-center gap-3 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2"
            href="/"
          >
            <span className="grid h-9 w-9 place-items-center rounded-full bg-[#1e2926] font-['Playfair_Display'] text-xl text-[#f7f4ed]">
              M
            </span>
            <span className="text-sm font-extrabold tracking-[-0.03em]">
              MailDM
            </span>
          </a>
          <span className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3d5046]">
            Terms
          </span>
        </header>
        <article className="py-16 sm:py-20">
          <p className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.18em] text-[#3a5c4c]">
            Private briefing tool
          </p>
          <h1 className="mt-5 font-['Playfair_Display'] text-5xl leading-[0.95] tracking-[-0.06em] sm:text-6xl">
            Simple terms for a careful tool.
          </h1>
          <div className="mt-12 space-y-8 text-[#43564c]">
            <section>
              <h2 className="text-xl font-extrabold tracking-[-0.035em] text-[#1e2926]">
                Your choice and control
              </h2>
              <p className="mt-3 leading-7">
                You choose whether to connect Gmail, which AI provider/model to
                use, and when MailDM delivers a brief. You may disconnect an
                account or use `/delete-my-data` in a Discord direct message at
                any time.
              </p>
            </section>
            <section>
              <h2 className="text-xl font-extrabold tracking-[-0.035em] text-[#1e2926]">
                Read-only service
              </h2>
              <p className="mt-3 leading-7">
                MailDM is not an email client. It does not compose, send,
                modify, archive, label, or mark Gmail messages as read. Briefs
                are informational and should be checked against the original
                message before you act.
              </p>
            </section>
            <section>
              <h2 className="text-xl font-extrabold tracking-[-0.035em] text-[#1e2926]">
                Your AI provider key
              </h2>
              <p className="mt-3 leading-7">
                You are responsible for the provider account and API key you
                configure. AI responses may be incomplete or inaccurate. MailDM
                validates a key before storing it, encrypts it at rest, and
                never displays it again.
              </p>
            </section>
            <section>
              <h2 className="text-xl font-extrabold tracking-[-0.035em] text-[#1e2926]">
                Testing status
              </h2>
              <p className="mt-3 leading-7">
                The Gmail integration begins in named-user testing mode. Do not
                invite people to connect Gmail until the operator has completed
                the appropriate Google OAuth verification and published
                production contact details.
              </p>
            </section>
          </div>
        </article>
        <footer className="flex flex-wrap gap-x-2 border-t border-[#1e2926]/15 py-4 font-['DM_Mono'] text-[11px] uppercase tracking-[0.13em] text-[#3d5046]">
          <a
            className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-[#1e2926] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2"
            href="/"
          >
            Home
          </a>
          <a
            className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-[#1e2926] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2"
            href="/privacy"
          >
            Privacy
          </a>
          <a
            className="inline-flex min-h-11 items-center rounded-full px-2 hover:text-[#1e2926] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2"
            href="/status"
          >
            Status
          </a>
        </footer>
      </main>
    </div>
  );
}
