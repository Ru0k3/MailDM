import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Home } from "lucide-react";

export default function NotFound() {
  return (
    <main
      id="main-content"
      className="grid min-h-screen place-items-center bg-[#f5f1e9] px-5 py-10 text-[#21312b]"
    >
      <Card className="w-full max-w-lg rounded-[2rem] border-[#20312c]/10 bg-[#fdfbf6] shadow-[0_24px_70px_rgba(33,52,45,0.12)]">
        <CardContent className="px-8 py-12 text-center sm:px-12">
          <p
            aria-hidden="true"
            className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#20312c] font-['Playfair_Display'] text-2xl text-[#f7f4ed]"
          >
            M
          </p>
          <p className="mt-7 font-['DM_Mono'] text-[11px] uppercase tracking-[0.18em] text-[#3a5c4c]">
            404 · No brief here
          </p>
          <h1 className="mt-3 font-['Playfair_Display'] text-4xl tracking-[-0.05em] sm:text-5xl">
            This page is not in the inbox.
          </h1>
          <p className="mx-auto mt-4 max-w-md text-[15px] leading-7 text-[#43564c]">
            The page you asked for does not exist. It may have moved, or the
            link may have a typo.
          </p>
          <Button
            asChild
            className="mt-8 min-h-11 rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] hover:bg-[#31473f] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2"
          >
            <a href="/">
              <Home aria-hidden="true" className="mr-2 h-4 w-4" />
              Go home
            </a>
          </Button>
        </CardContent>
      </Card>
    </main>
  );
}
