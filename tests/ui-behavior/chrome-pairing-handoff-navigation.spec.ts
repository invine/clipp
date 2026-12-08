import { expect, test, type Page } from "@playwright/test";

async function openHandoff(page: Page, waitFor: "identity" | "visibility") {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript((waitingFor) => {
    const identity = {
      deviceId: "handoff-fixture",
      deviceName: "Handoff fixture",
    };
    let ready = waitingFor !== "identity";
    let visible = waitingFor !== "visibility";
    let revision = 0;
    let acquisitions = 0;
    const state = () => ({
      identity: ready ? identity : null,
      pairingState: {
        sessionId: "handoff-fixture",
        revision,
        waiting: [],
        errors: [],
        outcomes: [],
      },
      pending: [],
      devices: [],
      peers: [],
    });
    const listeners = new Set<(message: unknown) => void>();
    Object.defineProperty(document, "visibilityState", {
      get: () => (visible ? "visible" : "hidden"),
    });
    const media = new EventTarget();
    Object.assign(media, {
      enumerateDevices: async () => [{ kind: "videoinput" }],
      getUserMedia: async () => {
        document.documentElement.dataset.cameraAcquisitions = String(
          ++acquisitions
        );
        return await new Promise(() => {});
      },
    });
    Object.defineProperty(navigator, "mediaDevices", { value: media });
    Object.defineProperty(window, "chrome", {
      value: {
        runtime: {
          onMessage: {
            addListener: (listener: (message: unknown) => void) =>
              listeners.add(listener),
            removeListener: (listener: (message: unknown) => void) =>
              listeners.delete(listener),
          },
          connect: () => ({
            postMessage() {},
            disconnect() {},
            onMessage: { addListener() {}, removeListener() {} },
            onDisconnect: { addListener() {}, removeListener() {} },
          }),
          sendMessage(
            message: { type: string },
            callback?: (reply: unknown) => void
          ) {
            const reply =
              message.type === "getRuntimeState"
                ? { state: state() }
                : message.type === "getRuntimeAuthority"
                  ? { sessionId: "handoff-fixture" }
                  : message.type === "getInitializationError"
                    ? { error: null }
                    : message.type === "getClipHistory"
                      ? {
                          ok: true,
                          snapshot: {
                            sessionId: "handoff-fixture",
                            revision,
                            clips: [],
                            pinnedIds: [],
                          },
                        }
                      : { ok: true, records: [] };
            if (callback) queueMicrotask(() => callback(reply));
            else return Promise.resolve(reply);
          },
        },
      },
    });
    window.addEventListener("release-camera-handoff", () => {
      ready = true;
      visible = true;
      revision++;
      for (const listener of listeners)
        listener({ type: "runtimeState", state: state() });
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }, waitFor);
  await page.goto("/pairing-code.html?extension-handoff");
}

for (const delayed of ["identity", "visibility"] as const) {
  test(`Chrome retires the incoming handoff after navigation while awaiting ${delayed}`, async ({
    page,
  }) => {
    await openHandoff(page, delayed);
    const navigation = page.getByRole("navigation", {
      name: "Clipp destinations",
    });
    await navigation
      .getByRole("button", { name: "Settings", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Settings", exact: true })
    ).toBeVisible();
    await navigation
      .getByRole("button", { name: "History", exact: true })
      .click();
    await page.evaluate(() =>
      window.dispatchEvent(new Event("release-camera-handoff"))
    );
    await navigation
      .getByRole("button", { name: "Devices", exact: true })
      .click({ timeout: 3000 });
    await expect(
      page.getByRole("heading", { name: "Handoff fixture" })
    ).toBeVisible();
    await expect(
      page.getByRole("dialog", { name: "Pair another device" })
    ).toHaveCount(0);
    await expect(page.locator("html")).not.toHaveAttribute(
      "data-camera-acquisitions"
    );
  });
}

test("Chrome opens the transferred scan once the owning page becomes visible", async ({
  page,
}) => {
  await openHandoff(page, "visibility");
  await expect(
    page.getByRole("navigation", { name: "Clipp destinations" })
  ).toBeVisible();
  await page.evaluate(() =>
    window.dispatchEvent(new Event("release-camera-handoff"))
  );
  const scanner = page.getByRole("dialog", { name: "Scan pairing QR code" });
  await expect(scanner).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute(
    "data-camera-acquisitions",
    "1"
  );
  await scanner.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Pairing text" })).toHaveValue(
    "popup handoff text"
  );
});
