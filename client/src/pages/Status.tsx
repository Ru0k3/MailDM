import { useCallback, useEffect, useState } from "react";

type MaildmStatus = {
  service: string;
  status: "ready" | "setup_required";
  checks: Record<string, boolean>;
  generatedAt: string;
};

const label: Record<string, string> = {
  discordInteractions: "Discord interactions",
  gmailOAuth: "Gmail OAuth",
  credentialEncryption: "Credential encryption",
  scheduledDelivery: "Scheduled delivery",
};

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#fdfbf6]";

type Phase = "loading" | "loaded" | "error";

export default function Status() {
  const [status, setStatus] = useState<MaildmStatus | null>(null);
  const [phase, setPhase] = useState<Phase>("loading");

  const load = useCallback(() => {
    setPhase("loading");
    fetch("/api/maildm/status", { cache: "no-store" })
      .then(response =>
        response.ok
          ? response.json()
          : Promise.reject(new Error("status unavailable"))
      )
      .then((data: MaildmStatus) => {
        setStatus(data);
        setPhase("loaded");
      })
      .catch(() => setPhase("error"));
  }, []);

  useEffect(load, [load]);

  const ready = phase === "loaded" && status?.status === "ready";
  const stateLabel =
    phase === "loading"
      ? "Checking configuration…"
      : phase === "error"
        ? "Status unavailable"
        : ready
          ? "Configuration checks pass"
          : "Setup still in progress";
  const stateDetail =
    phase === "loading"
      ? "Asking the server which pieces are configured. This says nothing yet about whether setup is complete."
      : phase === "error"
        ? "The status endpoint could not be reached, so we cannot tell you anything honest about setup right now. Try again in a moment."
        : ready
          ? "Discord, Gmail OAuth, credential encryption, and scheduled delivery are all configured. This is a configuration check only — it does not prove a brief was delivered recently."
          : "MailDM is online, but at least one integration setting below is not finished. Gmail linking may not work until it is.";

  return (
    <main
      id="main-content"
      className="grid min-h-screen place-items-center bg-[#f5f1e9] px-5 py-10 text-[#21312b]"
    >
      <section className="w-full max-w-2xl rounded-[2rem] border border-[#20312c]/10 bg-[#fdfbf6] p-7 shadow-[0_24px_70px_rgba(33,52,45,0.12)] sm:p-12">
        <a
          className={`inline-flex min-h-11 items-center gap-3 rounded-full text-sm font-extrabold tracking-[-0.03em] ${focusRing}`}
          href="/"
        >
          <span
            aria-hidden="true"
            className="grid h-8 w-8 place-items-center rounded-full bg-[#20312c] font-['Playfair_Display'] text-lg text-[#fdfbf6]"
          >
            M
          </span>{" "}
          MailDM
        </a>
        <div aria-live="polite">
          <div className="mt-10 flex items-start justify-between gap-5">
            <div>
              <p className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.16em] text-[#3a5c4c]">
                System status
              </p>
              <h1 className="mt-3 font-['Playfair_Display'] text-4xl tracking-[-0.05em] sm:text-5xl">
                {stateLabel}
              </h1>
            </div>
            <span
              aria-hidden="true"
              className={`mt-2 h-3 w-3 shrink-0 rounded-full ${phase === "loading" ? "animate-pulse bg-[#8a9a90] motion-reduce:animate-none" : ready ? "bg-[#3c7d53]" : "bg-[#a87c1f]"}`}
            />
          </div>
          <p className="mt-5 max-w-xl text-[15px] leading-7 text-[#43564c]">
            {stateDetail}
          </p>
        </div>

        {phase === "loading" && (
          <div
            aria-hidden="true"
            className="mt-10 grid overflow-hidden rounded-2xl border border-[#20312c]/10 sm:grid-cols-2"
          >
            {Object.values(label).map(name => (
              <div
                className="flex items-center justify-between border-b border-[#20312c]/10 px-5 py-4 last:border-b-0 even:sm:border-l"
                key={name}
              >
                <span className="text-sm font-semibold text-[#43564c]">
                  {name}
                </span>
                <span className="font-['DM_Mono'] text-[11px] uppercase tracking-[0.12em] text-[#3d5046]">
                  Checking…
                </span>
              </div>
            ))}
          </div>
        )}

        {phase === "loaded" && status && (
          <div className="mt-10 grid overflow-hidden rounded-2xl border border-[#20312c]/10 sm:grid-cols-2">
            {Object.entries(status.checks).map(([key, healthy]) => (
              <div
                className="flex items-center justify-between border-b border-[#20312c]/10 px-5 py-4 last:border-b-0 even:sm:border-l"
                key={key}
              >
                <span className="text-sm font-semibold">
                  {label[key] ?? key}
                </span>
                <span
                  className={`font-['DM_Mono'] text-[11px] uppercase tracking-[0.12em] ${healthy ? "text-[#2f6b45]" : "text-[#7a5a14]"}`}
                >
                  {healthy ? "Configured" : "Not yet"}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <p className="font-['DM_Mono'] text-[11px] leading-5 text-[#3d5046]">
            {phase === "loaded" && status
              ? `Last checked ${new Date(status.generatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short", timeZoneName: "short" })}`
              : phase === "error"
                ? "No result to show."
                : "Waiting for the server…"}
          </p>
          <button
            className={`inline-flex min-h-11 items-center rounded-full border border-[#2d4039]/30 px-5 text-sm font-semibold text-[#2b3d35] hover:bg-[#f4f1ea] disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`}
            disabled={phase === "loading"}
            onClick={load}
            type="button"
          >
            {phase === "loading" ? "Checking…" : "Check again"}
          </button>
        </div>
      </section>
    </main>
  );
}
