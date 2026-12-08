import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ClipboardWorkspace } from "../../../packages/ui/src/ClipboardWorkspace";
import { createUiSession } from "../../../packages/ui/src/uiSession";
import { useKeyboardNavigation } from "../../../packages/ui/src/useKeyboardNavigation";
import { QRScanner } from "./components/QRScanner";
import {
  ManagementExpandControl,
  ManagementNavigationView,
} from "./ManagementNavigation";
import { createExtensionBrowserUiAdapter } from "./uiRuntimeAdapter";
import type { PairingCameraIntent } from "./pairingCameraHandoff";

export function ExtensionApp({
  surface,
  pairingCameraIntent,
}: {
  surface: "popup" | "page";
  pairingCameraIntent?: PairingCameraIntent;
}) {
  const keyboardNavigation = useKeyboardNavigation();
  const [session] = useState(createUiSession);
  const adapter = useMemo(
    () => createExtensionBrowserUiAdapter(surface, session),
    [surface, session]
  );
  const state = useSyncExternalStore(
    adapter.subscribe,
    adapter.getSnapshot,
    adapter.getSnapshot
  );
  const initialNavigation = useRef(session.getSnapshot().navigationVersion);
  const intentHandled = useRef(false);
  useEffect(() => {
    if (
      !pairingCameraIntent ||
      intentHandled.current ||
      !state.identity ||
      state.initializationError ||
      state.identityRotationRecovery ||
      state.runtimeError
    )
      return;
    const identityId = state.identity.deviceId;
    const resume = () => {
      if (intentHandled.current || document.visibilityState !== "visible")
        return;
      intentHandled.current = true;
      if (
        identityId !== pairingCameraIntent.identityId ||
        session.getSnapshot().navigationVersion !== initialNavigation.current
      )
        return;
      session.update({ destination: "devices" });
      session.pairing.change(pairingCameraIntent.draft);
      session.open({
        kind: "pairing",
        origin: "pairing-start",
        cameraRequestId: crypto.randomUUID(),
      });
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    return () => document.removeEventListener("visibilitychange", resume);
  }, [
    pairingCameraIntent,
    session,
    state.identity,
    state.initializationError,
    state.identityRotationRecovery,
    state.runtimeError,
  ]);
  return (
    <div
      style={{ width: "100%", height: "100%" }}
      className={surface === "popup" ? "popup-host" : "options-host"}
      data-keyboard-navigation={keyboardNavigation}
    >
      <ManagementNavigationView consumer={adapter.navigation} />
      <ClipboardWorkspace
        adapter={adapter}
        session={session}
        headerActions={
          surface === "popup" ? (
            <ManagementExpandControl consumer={adapter.navigation} />
          ) : undefined
        }
        pairingImport={
          <QRScanner
            session={session}
            disabled={
              !state.identity ||
              !!state.runtimeError ||
              state.identityRotationRecovery
            }
            onScan={adapter.importPairing}
          />
        }
      />
    </div>
  );
}
