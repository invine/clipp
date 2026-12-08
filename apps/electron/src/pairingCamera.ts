import type {
  CameraPermissionState,
  PairingCameraAvailabilitySource,
  PairingCameraPermission,
  PairingScanOptions,
  PairingScanResult,
} from "../../../packages/ui/src/pairingScan";
import { scanPairingQrWithCamera } from "../../../packages/ui/src/qrCameraScanner";

async function browserPermission() {
  return navigator.permissions
    ?.query({ name: "camera" })
    .catch(() => undefined);
}

function subscribeToPermissionChange(listener: () => void) {
  let live = true;
  let permission: PermissionStatus | undefined;
  const refresh = () => {
    if (document.visibilityState !== "hidden") listener();
  };

  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  void browserPermission().then((status) => {
    if (!live) return;
    permission = status;
    permission?.addEventListener("change", refresh);
  });

  return () => {
    live = false;
    permission?.removeEventListener("change", refresh);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

export function createElectronPairingCamera(
  readSystemPermission: () => Promise<CameraPermissionState>,
  subscribeHostStop: (abort: () => void) => () => void
) {
  const permission: PairingCameraPermission = {
    settingsHint:
      "Allow camera access for Clipp in your computer’s privacy settings, or use pairing text.",
    async read() {
      const system = await readSystemPermission().catch(
        () => "unknown" as const
      );
      if (system === "denied") return system;
      const browser = (await browserPermission())?.state;
      if (browser === "denied") return browser;
      return system === "granted" || browser === "granted"
        ? "granted"
        : "unknown";
    },
    subscribeReturn: subscribeToPermissionChange,
  };

  const availability: PairingCameraAvailabilitySource = {
    async read() {
      const media = navigator.mediaDevices;
      if (!media?.getUserMedia || !media.enumerateDevices) return "unsupported";
      if (document.visibilityState === "hidden") return "unknown";
      try {
        const devices = await media.enumerateDevices();
        if (devices.some((device) => device.kind === "videoinput"))
          return "available";
        return (await permission.read()) === "denied" ? "unknown" : "absent";
      } catch {
        return "unknown";
      }
    },
    subscribeChange(listener) {
      const media = navigator.mediaDevices;
      const stop = subscribeToPermissionChange(listener);
      media?.addEventListener("devicechange", listener);
      return () => {
        stop();
        media?.removeEventListener("devicechange", listener);
      };
    },
  };

  return {
    availability,
    permission,
    async scan({ signal }: PairingScanOptions): Promise<PairingScanResult> {
      if (signal.aborted) return { status: "cancelled" };
      const capture = new AbortController();
      const abort = () => capture.abort();
      const unsubscribe = subscribeHostStop(abort);
      signal.addEventListener("abort", abort, { once: true });
      try {
        return await scanPairingQrWithCamera({ signal: capture.signal });
      } finally {
        signal.removeEventListener("abort", abort);
        unsubscribe();
      }
    },
  };
}
