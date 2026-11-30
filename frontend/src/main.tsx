import React from "react";
import { createRoot } from "react-dom/client";
import "./i18n";
import "./styles.css";
import "./mapping-theme.css";
import "./store-navigation.css";
import "./workspace-theme.css";
import App from "./SessionGate";
createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
