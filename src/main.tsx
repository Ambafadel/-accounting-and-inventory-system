import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { initPwa } from "./lib/pwa";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// PWA glue: install prompt (beforeinstallprompt), service-worker registration
// with an update banner, and offline-ready state. Registration only happens in
// production builds (the dev server has no stable asset URLs to cache).
initPwa();
