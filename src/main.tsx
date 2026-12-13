import React from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { isMac } from "./platform";
import "./styles.css";

// macOS gets a translucent sidebar and traffic lights inside the window.
if (isMac) document.documentElement.dataset.platform = "mac";

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
