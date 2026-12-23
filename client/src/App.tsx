import { useEffect, useState } from "react";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import GmailReadiness from "./pages/GmailReadiness";
import Home from "./pages/Home";
import NotFound from "./pages/NotFound";
import OAuthResult from "./pages/OAuthResult";
import Privacy from "./pages/Privacy";
import Setup from "./pages/Setup";
import Status from "./pages/Status";
import Terms from "./pages/Terms";

const titles: Record<string, string> = {
  "/": "MailDM — Your unread mail, distilled",
  "/setup": "Setup guide — MailDM",
  "/status": "Status — MailDM",
  "/gmail-readiness": "Gmail readiness — MailDM",
  "/privacy": "Privacy — MailDM",
  "/terms": "Terms — MailDM",
  "/oauth/success": "Gmail connected — MailDM",
  "/oauth/error": "Connection did not complete — MailDM",
};

function Router() {
  const [location, setLocation] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = () => setLocation(window.location.pathname);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    document.title = titles[location] ?? "Page not found — MailDM";
  }, [location]);

  switch (location) {
    case "/":
      return <Home />;
    case "/setup":
      return <Setup />;
    case "/oauth/success":
      return <OAuthResult outcome="success" />;
    case "/oauth/error":
      return <OAuthResult outcome="error" />;
    case "/status":
      return <Status />;
    case "/gmail-readiness":
      return <GmailReadiness />;
    case "/privacy":
      return <Privacy />;
    case "/terms":
      return <Terms />;
    default:
      return <NotFound />;
  }
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <a
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:inline-flex focus:min-h-11 focus:items-center focus:rounded-full focus:bg-[#1f302b] focus:px-5 focus:text-sm focus:font-bold focus:text-[#fbf7ee]"
          href="#main-content"
        >
          Skip to content
        </a>
        <Router />
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
