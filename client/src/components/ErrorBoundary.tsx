import { AlertTriangle, RotateCcw } from "lucide-react";
import { Component, ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error) {
    // Details stay in the developer console. They are never shown to visitors:
    // a stack trace leaks file paths and helps nobody using the site.
    console.error(error);
  }

  render() {
    if (this.state.hasError) {
      const focusRing =
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1f302b] focus-visible:ring-offset-2 focus-visible:ring-offset-[#f5f1e9]";
      return (
        <main
          id="main-content"
          className="grid min-h-screen place-items-center bg-[#f5f1e9] px-5 py-10 text-[#21312b]"
        >
          <div className="w-full max-w-lg rounded-[2rem] border border-[#20312c]/10 bg-[#fdfbf6] p-8 text-center shadow-[0_24px_70px_rgba(33,52,45,0.12)] sm:p-12">
            <div
              aria-hidden="true"
              className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-[#f5e1dc] text-[#9d3d2f]"
            >
              <AlertTriangle size={27} strokeWidth={2.2} />
            </div>
            <h1 className="mt-7 font-['Playfair_Display'] text-4xl tracking-[-0.05em]">
              Something broke on this page.
            </h1>
            <p className="mx-auto mt-4 max-w-md text-[15px] leading-7 text-[#43564c]">
              Sorry about that. Your Gmail connection and Discord setup are not
              affected by a website error. Reload the page, or go back home and
              try again.
            </p>
            <div className="mt-8 flex flex-wrap justify-center gap-3">
              <button
                className={`inline-flex min-h-11 items-center gap-2 rounded-full bg-[#1f302b] px-6 text-sm font-bold text-[#fbf7ee] hover:bg-[#31473f] ${focusRing}`}
                onClick={() => window.location.reload()}
                type="button"
              >
                <RotateCcw aria-hidden="true" size={16} /> Reload page
              </button>
              <a
                className={`inline-flex min-h-11 items-center rounded-full border border-[#2d4039]/30 px-6 text-sm font-semibold text-[#2b3d35] hover:bg-[#f4f1ea] ${focusRing}`}
                href="/"
              >
                Go home
              </a>
            </div>
          </div>
        </main>
      );
    }

    return this.props.children;
  }
}

export default ErrorBoundary;
