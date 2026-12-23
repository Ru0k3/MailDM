import { Check, ShieldAlert } from "lucide-react";

const focusRing =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#fdfbf6]";

export default function OAuthResult({
  outcome,
}: {
  outcome: "success" | "error";
}) {
  const success = outcome === "success";

  return (
    <main
      id="main-content"
      className="grid min-h-screen place-items-center bg-[#f5f1e9] px-5 py-10 text-[#21312b]"
    >
      <div className="w-full max-w-lg rounded-[2rem] border border-[#20312c]/10 bg-[#fdfbf6] p-8 shadow-[0_24px_70px_rgba(33,52,45,0.12)] sm:p-12">
        <div
          aria-hidden="true"
          className={`grid h-14 w-14 place-items-center rounded-full ${success ? "bg-[#dce9df] text-[#2d674c]" : "bg-[#f5e1dc] text-[#9d3d2f]"}`}
        >
          {success ? (
            <Check size={28} strokeWidth={2.2} />
          ) : (
            <ShieldAlert size={27} strokeWidth={2.2} />
          )}
        </div>
        <p className="mt-8 font-['DM_Mono'] text-[11px] uppercase tracking-[0.17em] text-[#3a5c4c]">
          MailDM · secure connection
        </p>
        <h1 className="mt-3 font-['Playfair_Display'] text-4xl tracking-[-0.05em] sm:text-5xl">
          {success ? "Gmail is connected." : "The connection did not complete."}
        </h1>

        {success ? (
          <>
            <p className="mt-5 max-w-md text-[15px] leading-7 text-[#43564c]">
              That is step one done — you are not finished yet. No brief will
              arrive until the rest is set up in Discord.
            </p>
            <h2 className="mt-7 text-base font-extrabold tracking-[-0.02em]">
              Next, in a direct message with MailDM
            </h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-[15px] leading-7 text-[#43564c]">
              <li>
                Type <code className="font-['DM_Mono'] text-sm">/accounts</code>{" "}
                and check the right Gmail account is listed.
              </li>
              <li>
                Type{" "}
                <code className="font-['DM_Mono'] text-sm">
                  /set-ai-provider
                </code>{" "}
                and pick OpenAI, Anthropic, or NVIDIA.
              </li>
              <li>
                Type{" "}
                <code className="font-['DM_Mono'] text-sm">/set-model</code>,
                then{" "}
                <code className="font-['DM_Mono'] text-sm">/set-ai-key</code>{" "}
                and paste your key only into the private form. Your provider
                bills you for usage.
              </li>
              <li>
                Type <code className="font-['DM_Mono'] text-sm">/set-time</code>{" "}
                and choose your delivery time. There is no default time.
              </li>
              <li>
                Type{" "}
                <code className="font-['DM_Mono'] text-sm">/summary-now</code>{" "}
                once to test, then{" "}
                <code className="font-['DM_Mono'] text-sm">/settings</code> to
                confirm.
              </li>
            </ol>
            <div className="mt-7 rounded-xl border border-[#20312c]/10 bg-[#f4f1ea] px-4 py-3 font-['DM_Mono'] text-[11px] leading-5 text-[#3d5046]">
              Gmail access is read-only. MailDM cannot send, delete, archive,
              label, or mark your messages as read. On a quiet day it sends
              exactly: “No important unread mail today”.
            </div>
          </>
        ) : (
          <>
            <p className="mt-5 max-w-md text-[15px] leading-7 text-[#43564c]">
              No Gmail access was saved, and nothing about your inbox changed.
              The most likely causes are below — check them in order.
            </p>
            <h2 className="mt-7 text-base font-extrabold tracking-[-0.02em]">
              Likely causes
            </h2>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-[15px] leading-7 text-[#43564c]">
              <li>
                <strong className="text-[#24342e]">
                  You are not a named test user yet.
                </strong>{" "}
                Gmail access is in Google testing mode, so only Gmail addresses
                the operator added can connect. If Google said access is
                blocked, this is probably why. Ask the operator to add your
                address.
              </li>
              <li>
                <strong className="text-[#24342e]">
                  The link expired or was already used.
                </strong>{" "}
                Connection links last 15 minutes and work once, for your
                protection.
              </li>
              <li>
                <strong className="text-[#24342e]">
                  You picked the wrong Google account.
                </strong>{" "}
                The account you sign in with must be the named test user.
              </li>
              <li>
                <strong className="text-[#24342e]">
                  Consent was cancelled or denied
                </strong>{" "}
                on the Google screen.
              </li>
            </ul>
            <h2 className="mt-7 text-base font-extrabold tracking-[-0.02em]">
              To try again
            </h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-[15px] leading-7 text-[#43564c]">
              <li>Open a direct message with MailDM in Discord.</li>
              <li>
                Type{" "}
                <code className="font-['DM_Mono'] text-sm">/connect gmail</code>{" "}
                to get a fresh link.
              </li>
              <li>
                Open it soon, and sign in with the named test-user account.
              </li>
            </ol>
            <p className="mt-5 text-[15px] leading-7 text-[#43564c]">
              Still stuck? Message the operator in Discord and say which step
              failed. Never send anyone your Gmail password or API key.
            </p>
          </>
        )}

        <a
          className={`mt-8 inline-flex min-h-11 items-center gap-2 rounded-full px-2 text-sm font-bold text-[#2f5848] underline decoration-[#7fa38f] underline-offset-4 hover:text-[#183f30] ${focusRing}`}
          href={success ? "/" : "/setup"}
        >
          {success ? "Return to MailDM" : "Read the setup guide"}{" "}
          <span aria-hidden="true">→</span>
        </a>
      </div>
    </main>
  );
}
