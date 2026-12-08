import React from "react";
import ReactDOM from "react-dom/client";
import { AndroidApp } from "./AndroidApp";
import { createAndroidAppRuntime } from "./servicePeerRenderer";
import { startAndroidTroubleshootingLogs } from "./troubleshootingLogs";

void createAndroidAppRuntime(startAndroidTroubleshootingLogs()).then(
  (runtime) => {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <AndroidApp runtime={runtime} />
    );
  }
);
