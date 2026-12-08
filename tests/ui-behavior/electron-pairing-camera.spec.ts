import { join } from "node:path";
import { expect, test } from "@playwright/test";

test("Electron offers Scan for an attached camera and preserves text after permission refusal", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => {
    const media = new EventTarget();
    let deviceConnected = false;
    let requests = 0;
    let permission: PermissionState = "prompt";
    Object.defineProperty(navigator, "mediaDevices", {
      value: Object.assign(media, {
        enumerateDevices: async () =>
          deviceConnected ? [{ kind: "videoinput" }] : [],
        getUserMedia: async () => {
          document.documentElement.dataset.cameraRequests = String(++requests);
          permission = "denied";
          throw new DOMException("camera denied", "NotAllowedError");
        },
      }),
    });
    Object.defineProperty(navigator, "permissions", {
      value: {
        query: async () =>
          Object.assign(new EventTarget(), { state: permission }),
      },
    });
    window.addEventListener("attach-test-camera", () => {
      deviceConnected = true;
      media.dispatchEvent(new Event("devicechange"));
    });
  });

  const evidence = process.env.CLIPP_ELECTRON_CAMERA_EVIDENCE;
  const capture = async (name: string) => {
    if (!evidence) return;
    await page.screenshot({
      path: join(evidence, name),
      animations: "disabled",
      style:
        '.ui-scenario-controls, [data-testid="pairing-code-controls"] { display: none !important; }',
    });
  };

  await page.goto("/pairing-code.html?host=electron");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const scan = pair.getByRole("button", { name: "Scan QR code" });
  const text = pair.getByRole("textbox", { name: "Pairing text" });
  await expect(text).toBeVisible();
  await expect(scan).toHaveCount(0);
  await expect(pair.getByText("Or use pairing text")).toHaveCount(0);
  await capture("electron-mounted-absent.png");

  await page.evaluate(() =>
    window.dispatchEvent(new Event("attach-test-camera"))
  );
  await expect(scan).toBeVisible();
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-camera-requests"
  );
  await capture("electron-mounted-wide.png");
  await page.setViewportSize({ width: 390, height: 731 });
  await expect(scan).toBeVisible();
  await capture("electron-mounted-compact.png");

  await text.fill("retained desktop draft");
  await scan.click();
  const recovery = page.getByRole("dialog", { name: "Camera access needed" });
  await expect(recovery.getByRole("alert")).toContainText(
    "Allow camera access for Clipp in your computer’s privacy settings"
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-camera-requests",
    "1"
  );
  await capture("electron-mounted-permission-denied.png");
  await recovery.getByRole("button", { name: "Use pairing text" }).click();
  await expect(text).toHaveValue("retained desktop draft");
  await expect(text).toBeFocused();
  await expect(page.locator("html")).toHaveAttribute(
    "data-camera-requests",
    "1"
  );
});

test("Electron window deactivation retires a pending camera and keeps the Pair task", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let resolveCamera: (() => void) | undefined;
    const media = Object.assign(new EventTarget(), {
      enumerateDevices: async () => [{ kind: "videoinput" }],
      getUserMedia: () =>
        new Promise((resolve) => {
          document.documentElement.dataset.cameraPending = "true";
          resolveCamera = () =>
            resolve({
              getTracks: () => [
                {
                  stop: () => {
                    document.documentElement.dataset.lateCameraStopped = "true";
                  },
                },
              ],
            });
        }),
    });
    Object.defineProperty(navigator, "mediaDevices", { value: media });
    window.addEventListener("resolve-test-camera", () => resolveCamera?.());
  });
  await page.goto("/pairing-code.html?host=electron");
  await page.getByRole("button", { name: "Pair this device" }).click();
  const pair = page.getByRole("dialog", { name: "Pair another device" });
  const text = pair.getByRole("textbox", { name: "Pairing text" });
  await text.fill("draft from before capture");
  await pair.getByRole("button", { name: "Scan QR code" }).click();
  await expect(page.locator("html")).toHaveAttribute(
    "data-camera-pending",
    "true"
  );

  await page.evaluate(() =>
    window.dispatchEvent(new Event("stop-test-camera"))
  );
  await expect(
    pair.getByRole("button", { name: "Scan QR code" })
  ).toBeEnabled();
  await expect(text).toHaveValue("draft from before capture");
  await page.evaluate(() =>
    window.dispatchEvent(new Event("resolve-test-camera"))
  );
  await expect(page.locator("html")).toHaveAttribute(
    "data-late-camera-stopped",
    "true"
  );
});
