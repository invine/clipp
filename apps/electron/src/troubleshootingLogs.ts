import { app, BrowserWindow, dialog, ipcMain } from "electron";
import { mkdir, open, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import * as log from "../../../packages/core/logger.js";
import {
  createTroubleshootingLogStore,
  TROUBLESHOOTING_LOG_MAX_BYTES,
  type TroubleshootingExportResult,
} from "../../../packages/core/runtime/troubleshootingLogs.js";

export function startElectronTroubleshootingLogs(
  appendIncidentSection = async (report: string) => report
) {
  const file = join(app.getPath("userData"), "troubleshooting-v1.json");
  const temporary = file + ".tmp";
  const logs = createTroubleshootingLogStore({
    runtime: "electron",
    version: app.getVersion(),
    sources: ["main", "renderer"],
    persistence: {
      async read() {
        await rm(temporary, { force: true });
        try {
          const handle = await open(file, "r");
          try {
            const { size } = await handle.stat();
            if (size > TROUBLESHOOTING_LOG_MAX_BYTES)
              throw new Error("troubleshooting_file_too_large");
            return JSON.parse(await handle.readFile("utf8"));
          } finally {
            await handle.close();
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
          throw error;
        }
      },
      async write(snapshot) {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        try {
          const handle = await open(temporary, "w", 0o600);
          try {
            await handle.writeFile(JSON.stringify(snapshot), "utf8");
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rename(temporary, file);
        } finally {
          await rm(temporary, { force: true }).catch(() => undefined);
        }
      },
    },
  });
  log.setTroubleshootingLogSink((event) => logs.append("main", [event]));
  let exportInProgress = false;
  const owningWindow = (event: Electron.IpcMainInvokeEvent) =>
    event.senderFrame === event.sender.mainFrame
      ? BrowserWindow.fromWebContents(event.sender)
      : null;

  ipcMain.handle(
    "clipp:troubleshooting-events",
    async (event, entries: unknown, lost: unknown) => {
      if (!owningWindow(event)) return false;
      logs.append("renderer", entries, typeof lost === "number" ? lost : 0);
      await logs.flush();
      return true;
    }
  );
  ipcMain.handle(
    "clipp:export-troubleshooting-logs",
    async (
      event,
      rendererAvailable: unknown
    ): Promise<TroubleshootingExportResult> => {
      const window = owningWindow(event);
      if (!window || exportInProgress) return "unavailable";
      exportInProgress = true;
      try {
        const destination = await dialog.showSaveDialog(window, {
          title: "Export troubleshooting logs",
          defaultPath: "clipp-troubleshooting.txt",
          filters: [{ name: "Text file", extensions: ["txt"] }],
        });
        if (destination.canceled || !destination.filePath) {
          log.info("Troubleshooting export cancelled");
          return "cancelled";
        }
        log.flushTroubleshootingNetworkObservations();
        const report = await logs.exportReport(
          rendererAvailable === false ? ["renderer"] : []
        );
        await writeFile(
          destination.filePath,
          await appendIncidentSection(report),
          {
            encoding: "utf8",
            mode: 0o600,
          }
        );
        log.info("Troubleshooting export saved");
        return "saved";
      } catch (error) {
        log.warn("Troubleshooting export failed", error);
        return "unavailable";
      } finally {
        exportInProgress = false;
      }
    }
  );
  return logs;
}
