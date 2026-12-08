import React from "react";
import { PairingTaskIdentity } from "./PairingTaskIdentity";
import type { PairingCodeTaskState } from "./pairingCodeTask";
import type { Identity } from "./types";

export function PairingCodeContent({
  identity,
  state,
  onRetry,
  onCopy,
}: {
  identity: Identity;
  state: PairingCodeTaskState;
  onRetry(): void;
  onCopy(): void;
}) {
  if (state.generation === "pending")
    return <p role="status">Creating QR code...</p>;
  if (state.generation === "error")
    return (
      <>
        <p role="alert" className="pairing-code-error">
          Unable to create a pairing QR code. Try again.
        </p>
        <button type="button" className="primary-button" onClick={onRetry}>
          Retry QR generation
        </button>
      </>
    );
  if (state.generation !== "ready" || !state.code) return null;
  return (
    <>
      {state.code.image && (
        <img
          src={state.code.image}
          alt="Pairing QR"
          className="pairing-code-image"
        />
      )}
      <PairingTaskIdentity {...identity} />
      <button
        type="button"
        className="primary-button pairing-code-copy"
        disabled={state.copy === "pending"}
        onClick={onCopy}
      >
        {state.copy === "pending"
          ? "Copying..."
          : state.copy === "unconfirmed"
            ? "Copy again"
            : state.copy === "rejected"
              ? "Retry Copy"
              : "Copy pairing text"}
      </button>
      {state.copy === "copied" && (
        <p role="status">
          Pairing text copied. Paste it on your other device to start Pairing.
        </p>
      )}
      {state.copy === "rejected" && (
        <>
          <p role="alert" className="pairing-code-error">
            Could not copy pairing text. Retry Copy or select the text below.
          </p>
          <label className="pairing-code-select">
            Pairing text
            <textarea
              rows={3}
              readOnly
              value={state.code.text}
              onFocus={(event) => event.currentTarget.select()}
            />
          </label>
        </>
      )}
      {state.copy === "unconfirmed" && (
        <p role="alert">
          Pairing text may have been copied, but the write could not be
          confirmed. Check your clipboard before choosing Copy again.
        </p>
      )}
    </>
  );
}
