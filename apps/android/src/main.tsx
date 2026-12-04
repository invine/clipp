import React from "react";
import ReactDOM from "react-dom/client";
import { AndroidApp } from "./AndroidApp";
import { createAndroidRuntime } from "./client";
import { startAndroidTroubleshootingLogs } from "./troubleshootingLogs";

const owner = createAndroidRuntime(startAndroidTroubleshootingLogs());
ReactDOM.createRoot(document.getElementById("root")!).render(
  <AndroidApp runtime={owner} />
);
