import React from "react";
import type { PairingSubmissionReceipt } from "../../core/pairing/results";
import type { Device, PairingOutcomeSnapshot } from "./types";
import { PairingTaskDialog } from "./PairingTaskDialog";
import { PairingTaskIdentity } from "./PairingTaskIdentity";

type PairingOutcomeView = {
  title: string;
  lead: string;
  action: "Back to Devices" | "Back to pairing" | "Done";
};

function outcomeView({
  submission,
  pairingState,
  member,
  remoteName,
  localDeviceName,
}: {
  submission: PairingSubmissionReceipt;
  pairingState?: PairingOutcomeSnapshot;
  member?: Device;
  remoteName?: string;
  localDeviceName: string;
}): PairingOutcomeView {
  const device = remoteName || "The other device";
  if (member)
    return {
      title: "Device paired",
      lead: `${device} is now in your trusted devices.`,
      action: "Done",
    };

  // Publication and the submission reply can arrive in either order.
  const current =
    pairingState && pairingState.revision >= submission.revision
      ? pairingState
      : undefined;
  const outcome = current?.outcomes.find(
    (entry) => entry.targetPeerId === submission.targetPeerId
  );
  if (outcome?.response === "rejected")
    return {
      title: "Request declined",
      lead: `${device} declined your pairing request. You can start again with a fresh code.`,
      action: "Back to pairing",
    };
  if (outcome?.response === "accepted")
    return {
      title: "Finishing pairing",
      lead: outcome.recovering
        ? `${device} accepted. Clipp is retrying local membership storage automatically.`
        : `${device} accepted. Clipp is checking local membership.`,
      action: "Back to Devices",
    };
  if (
    current &&
    !current.waiting.some(
      (entry) => entry.targetPeerId === submission.targetPeerId
    )
  )
    return outcome?.waitingEnded
      ? {
          title: "No response observed",
          lead: "Waiting ended without an observed response. Check the other device before sending another request.",
          action: "Back to pairing",
        }
      : {
          title: "Pairing status unavailable",
          lead: "Check Devices for current pairing status, or return to pairing with a fresh code.",
          action: "Back to Devices",
        };
  return {
    title: "Waiting for approval",
    lead: `Open Devices on ${remoteName || "the other device"} and approve the request from ${localDeviceName}. You can close this window while you wait.`,
    action: "Back to Devices",
  };
}

export function PairingOutcomeTask({
  submission,
  pairingState,
  member,
  knownDevice,
  localDeviceName,
  origin,
  focusVersion,
  onDevices,
  onDismiss,
  onStartAgain,
  onDone,
}: {
  submission: PairingSubmissionReceipt;
  pairingState?: PairingOutcomeSnapshot;
  member?: Device;
  knownDevice?: Device;
  localDeviceName?: string;
  origin: string;
  focusVersion?: number;
  onDevices(): void;
  onDismiss(): void;
  onStartAgain(): void;
  onDone(): void;
}) {
  const name =
    knownDevice?.localAlias ||
    knownDevice?.displayName ||
    knownDevice?.deviceName ||
    submission.deviceNameHint;
  const { title, lead, action } = outcomeView({
    submission,
    pairingState,
    member,
    remoteName: name,
    localDeviceName: localDeviceName || "this device",
  });
  function handleAction() {
    if (action === "Done") onDone();
    else if (action === "Back to pairing") onStartAgain();
    else onDevices();
  }
  return (
    <PairingTaskDialog
      title={title}
      lead={<span role="status">{lead}</span>}
      returnLabel="Close Pairing"
      originKey={origin}
      focusVersion={focusVersion}
      onDismiss={onDismiss}
    >
      {(action !== "Back to pairing" || !name) && (
        <PairingTaskIdentity
          deviceId={submission.targetPeerId}
          deviceName={name ?? submission.targetPeerId}
        />
      )}
      <div className="pairing-outcome-actions">
        <button
          type="button"
          className={
            action === "Done"
              ? "primary-button"
              : "text-button pairing-outcome-secondary"
          }
          onClick={handleAction}
        >
          {action}
        </button>
        {action === "Back to Devices" && (
          <button type="button" className="text-button" onClick={onStartAgain}>
            Back to pairing
          </button>
        )}
      </div>
    </PairingTaskDialog>
  );
}
