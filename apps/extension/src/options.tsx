import "./acceptanceClipboardStartup";
import React from "react";
import ReactDOM from "react-dom/client";
import "./styles/tailwind-built.css";
import "../../../packages/ui/src/styles.css";
import "../../../packages/ui/src/host.css";
import "./options-host.css";
import "./management-host.css";
import { ExtensionApp } from "./ExtensionApp";
import { claimPairingCameraIntent } from "./pairingCameraHandoff";

void claimPairingCameraIntent()
  .catch(() => undefined)
  .then((pairingCameraIntent) => {
    ReactDOM.createRoot(document.getElementById("root")!).render(
      <ExtensionApp surface="page" pairingCameraIntent={pairingCameraIntent} />
    );
  });
