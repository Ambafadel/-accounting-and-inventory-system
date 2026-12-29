import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./index.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Register the offline-shell service worker (production builds only; the dev
// server has no stable asset URLs to cache).
const isProd = !!(import.meta as { env?: { PROD?: boolean } }).env?.PROD;
if (isProd && typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* offline caching is an enhancement, never a hard dependency */
    });
  });
}
