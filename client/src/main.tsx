import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";

// No web login: identity is Discord-based, so the client is just the public
// pages. The Status page talks to the REST status route with plain fetch.
createRoot(document.getElementById("root")!).render(<App />);
