import type {
  PairingCameraAvailabilitySource,
  PairingCameraPermission,
  PairingScanOptions,
  PairingScanResult,
} from "../../../packages/ui/src/pairingScan";
import { scanPairingQrWithCamera } from "../../../packages/ui/src/qrCameraScanner";
import {
  browserPairingCameraHandoff,
  type PairingCameraIntent,
} from "./pairingCameraHandoff";

export type ExtensionPairingCamera = {
  availability: PairingCameraAvailabilitySource;
  permission: PairingCameraPermission;
  scan(
    options: PairingScanOptions,
    intent: PairingCameraIntent
  ): Promise<PairingScanResult>;
};

function queryPermission() {
  return navigator.permissions?.query({ name: "camera" as PermissionName });
}

function subscribeCameraChanges(listener: () => void) {
  let watching = true;
  let permission: PermissionStatus | undefined;
  const media = navigator.mediaDevices;
  const onChange = () => {
    if (document.visibilityState === "visible") listener();
  };
  media?.addEventListener("devicechange", onChange);
  window.addEventListener("focus", onChange);
  document.addEventListener("visibilitychange", onChange);
  void queryPermission()
    ?.then((status) => {
      if (!watching) return;
      permission = status;
      status.addEventListener("change", onChange);
      onChange();
    })
    .catch(() => {});
  return () => {
    watching = false;
    permission?.removeEventListener("change", onChange);
    media?.removeEventListener("devicechange", onChange);
    window.removeEventListener("focus", onChange);
    document.removeEventListener("visibilitychange", onChange);
  };
}

export function createExtensionPairingCamera(
  surface: "popup" | "page"
): ExtensionPairingCamera {
  return {
    availability: {
      async read() {
        const media = navigator.mediaDevices;
        if (!media?.getUserMedia) return "unsupported";
        if (!media.enumerateDevices || document.visibilityState !== "visible")
          return "unknown";
        const devices = await media.enumerateDevices();
        if (devices.some((device) => device.kind === "videoinput"))
          return "available";
        // A browser permission block can hide devices from enumeration.
        const permission = await queryPermission()?.catch(() => undefined);
        return permission && permission.state !== "denied"
          ? "absent"
          : "unknown";
      },
      subscribeChange: subscribeCameraChanges,
    },
    permission: {
      settingsHint:
        "Check Clipp’s camera permission in Chrome’s site settings, then try again or use pairing text.",
      async read() {
        const state = (await queryPermission())?.state;
        return state === "granted" || state === "denied" ? state : "unknown";
      },
      subscribeReturn: subscribeCameraChanges,
    },
    async scan({ signal }, intent): Promise<PairingScanResult> {
      if (signal.aborted || document.visibilityState !== "visible")
        return { status: "cancelled" };
      if (surface === "popup") {
        const result = await browserPairingCameraHandoff().open(intent, signal);
        if (result === "busy")
          return { status: "failed", error: "camera_busy" };
        if (result === "opened") window.close();
        return { status: "cancelled" };
      }
      // The toolbar popup can lose its document to Chrome's permission prompt.
      // Only a visible management page owns capture, with one scanner across tabs.
      return await navigator.locks.request(
        "clippPairingCameraCapture",
        { ifAvailable: true },
        async (lock) =>
          lock
            ? scanPairingQrWithCamera({ signal })
            : {
                status: "failed" as const,
                error: "camera_busy" as const,
              }
      );
    },
  };
}
