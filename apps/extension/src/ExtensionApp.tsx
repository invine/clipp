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
  const initialNavigation = useRef(session.getSnapshot());
  const intentHandled = useRef(false);
  useEffect(() => {
    if (!pairingCameraIntent || intentHandled.current) return;
    const intent = pairingCameraIntent;
    const discardIfNavigated = () => {
      const current = session.getSnapshot();
      const initial = initialNavigation.current;
      if (
        current.destination !== initial.destination ||
        current.tasks !== initial.tasks ||
        current.navigationVersion !== initial.navigationVersion
      )
        intentHandled.current = true;
    };
    const resume = () => {
      discardIfNavigated();
      if (intentHandled.current || document.visibilityState !== "visible")
        return;
      const current = adapter.getSnapshot();
      if (
        !current.identity ||
        current.initializationError ||
        current.identityRotationRecovery ||
        current.runtimeError
      )
        return;
      intentHandled.current = true;
      if (current.identity.deviceId !== intent.identityId) return;
      session.update({ destination: "devices" });
      session.pairing.change(intent.draft);
      session.open({
        kind: "pairing",
        origin: "pairing-start",
        cameraRequestId: crypto.randomUUID(),
      });
    };
    const unsubscribeNavigation = session.subscribe(discardIfNavigated);
    const unsubscribeRuntime = adapter.subscribe(resume);
    document.addEventListener("visibilitychange", resume);
    resume();
    return () => {
      unsubscribeNavigation();
      unsubscribeRuntime();
      document.removeEventListener("visibilitychange", resume);
    };
  }, [adapter, pairingCameraIntent, session]);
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
