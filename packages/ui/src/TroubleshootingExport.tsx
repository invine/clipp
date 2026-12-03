import React, { useRef, useState } from "react";
import type { TroubleshootingExportResult } from "../../core/runtime/troubleshootingLogs";

const feedback = {
  saved: "Troubleshooting logs saved.",
  downloaded: "Troubleshooting log download started.",
  shared: "Android share chooser opened.",
  cancelled: "Troubleshooting log export cancelled.",
  unavailable: "Could not export troubleshooting logs. Try again.",
};

export function TroubleshootingExport({
  onExport,
}: {
  onExport(): Promise<TroubleshootingExportResult>;
}) {
  const saving = useRef(false);
  const [status, setStatus] = useState<
    TroubleshootingExportResult | "exporting" | null
  >(null);
  async function exportLogs() {
    if (saving.current) return;
    saving.current = true;
    setStatus("exporting");
    try {
      setStatus(await onExport());
    } catch {
      setStatus("unavailable");
    } finally {
      saving.current = false;
    }
  }

  return (
    <>
      <button
        type="button"
        aria-disabled={status === "exporting" || undefined}
        aria-busy={status === "exporting" || undefined}
        onClick={() => void exportLogs()}
      >
        Export troubleshooting logs
      </button>
      {status && (
        <p role={status === "unavailable" ? "alert" : "status"}>
          {status === "exporting"
            ? "Exporting troubleshooting logs…"
            : feedback[status]}
        </p>
      )}
    </>
  );
}
