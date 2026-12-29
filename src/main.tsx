import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { applyTheme, readTheme } from "./theme";
import "./index.css";
import { installResizeGuard } from "./windowResize";
import { finishThemeReveal } from "./theme";
installResizeGuard(finishThemeReveal);
applyTheme(readTheme());
ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
