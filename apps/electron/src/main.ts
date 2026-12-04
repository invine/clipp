import { prepareInstalledDeliveryProbe } from "./installedDeliveryProbe.js";
import * as log from "../../../packages/core/logger.js";

prepareInstalledDeliveryProbe();
void import("./electronRuntime.js")
  .then(({ startElectronRuntime }) => startElectronRuntime())
  .then((owner) => owner.ready)
  .catch((error) => {
    if (
      error instanceof Error &&
      error.message === "electron_profile_already_owned"
    )
      return;
    (log as any).error?.("Clipp bootstrap failed", {
      error: (error as Error).message,
    });
  });
