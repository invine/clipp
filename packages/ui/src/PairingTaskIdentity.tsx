import React from "react";
import { Icon } from "./controls";
import type { Identity } from "./types";

export function PairingTaskIdentity({ deviceName, deviceId }: Identity) {
  const collapsedId =
    deviceId.length > 15
      ? `${deviceId.slice(0, 8)}…${deviceId.slice(-6)}`
      : deviceId;

  return (
    <div className="pairing-task-identity">
      <Icon name="computer" />
      <div>
        <div className="pairing-task-device-name">
          {deviceName || "Unknown device"}
        </div>
        <details>
          <summary>Peer ID · {collapsedId}</summary>
          <div className="pairing-task-peer-id">{deviceId}</div>
        </details>
      </div>
    </div>
  );
}
