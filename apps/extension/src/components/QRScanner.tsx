import React, { useRef, useSyncExternalStore } from "react";
import type { UiSession } from "../../../../packages/ui/src/uiSession";
import jsQR from "jsqr";

export type QRScannerProps = {
  onScan(payload: string): Promise<void>;
  disabled?: boolean;
  session: UiSession;
};

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () =>
      reject(
        new Error(
          "Unable to read this file. Choose it again or paste pairing text."
        )
      );
    reader.onabort = () =>
      reject(new Error("File read cancelled. Choose a file again."));
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new Error("Unable to read this file."));
    reader.readAsDataURL(file);
  });
}

export const QRScanner = ({
  onScan,
  session,
  disabled = false,
}: QRScannerProps) => {
  const {
    pairingImport: { pending },
  } = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot
  );
  const imageInput = useRef<HTMLInputElement>(null);
  async function run(action: () => Promise<string>) {
    if (!disabled) await session.importPairing(action, onScan);
  }
  async function decodeFile(file: File): Promise<string> {
    const url = await readDataUrl(file);
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () =>
        reject(
          new Error(
            "Unable to load this image. Choose another file or paste pairing text."
          )
        );
      image.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context)
      throw new Error(
        "Image decoding unavailable. Paste pairing text instead."
      );
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height);
    const qr = jsQR(pixels.data, image.width, image.height);
    if (!qr?.data)
      throw new Error(
        "No QR code found. Choose another image or paste pairing text."
      );
    return qr.data;
  }
  return (
    <>
      <input
        ref={imageInput}
        type="file"
        accept="image/*"
        aria-label="Import QR image"
        hidden
        disabled={disabled || pending}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void run(() => decodeFile(file));
        }}
      />
      <button
        type="button"
        className="pairing-receive-secondary text-button"
        disabled={disabled || pending}
        onClick={() => imageInput.current?.click()}
      >
        Import QR image
      </button>
      <button
        type="button"
        className="pairing-receive-secondary text-button"
        disabled={disabled || pending}
        onClick={() =>
          void run(async () => {
            try {
              const text = await navigator.clipboard.readText();
              if (!text.trim())
                throw new Error(
                  "Clipboard is empty. Paste pairing text instead."
                );
              return text;
            } catch (failure) {
              throw new Error(
                failure instanceof Error &&
                  failure.message.startsWith("Clipboard is empty")
                  ? failure.message
                  : "Unable to read clipboard. Grant permission or paste pairing text."
              );
            }
          })
        }
      >
        Read clipboard
      </button>
    </>
  );
};
