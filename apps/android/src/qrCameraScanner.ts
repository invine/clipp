import {
  createPairingScannerOverlay as createOverlay,
  scanPairingQrWithCamera as scan,
} from "../../../packages/ui/src/qrCameraScanner";

const overlayId = "clipp-android-qr-scanner";

export function createPairingScannerOverlay() {
  return createOverlay(overlayId);
}

export function scanPairingQrWithCamera({
  signal,
}: { signal?: AbortSignal } = {}) {
  return scan({
    signal,
    overlayId,
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });
}
