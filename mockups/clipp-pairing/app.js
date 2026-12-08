import jsQR from "jsqr";
import { NARROW_CONTENT_WIDTH } from "../../packages/ui/src/workspaceLayout";

export const local = {
  deviceName: "MacBook Air",
  deviceId: "12D3KooWCBjgSaJHuuSfjKZiTpbtHqnJVXPVwPCoqUN6kyXZLyQS",
};
export const remote = {
  deviceName: "Pixel 8",
  deviceId: "12D3KooWLRfAxRzXTLToMoQAiaGbXc6YLpSEZ5e4PGgZ2yDcRcbQ",
};
const payload = (device) => "clipp-preview:pairing-sample:" + device.deviceId;
const abbreviated = (id) => id.slice(0, 8) + "…" + id.slice(-6);
const escapes = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const escape = (s) => s.replace(/[&<>]/g, (ch) => escapes[ch]);
const button = (action, label, secondary = false) =>
  '<button type="button" class="' +
  (secondary ? "pair-secondary" : "pair-primary") +
  '" data-action="' +
  action +
  '">' +
  label +
  "</button>";
const icons = {
  link: '<path d="m10 14 4-4m-4-2 2-2a4.2 4.2 0 0 1 6 6l-3 3m-1 1-2 2a4.2 4.2 0 0 1-6-6l3-3"/>',
  phone:
    '<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
  laptop:
    '<rect x="3" y="3.5" width="18" height="13" rx="1.5"/><path d="M2 20h20"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 6v6l3 2"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
};
const icon = (key) =>
  '<svg class="pair-icon" viewBox="0 0 24 24" aria-hidden="true">' +
  icons[key] +
  "</svg>";
const heading = (title, lead) =>
  '<h2 id="pair-heading" tabindex="-1">' +
  title +
  '</h2><p class="pair-lead">' +
  lead +
  "</p>";
const identity = (device, glyph) =>
  '<div class="pair-identity">' +
  icon(glyph) +
  "<div><strong>" +
  device.deviceName +
  "</strong><details><summary>Peer ID · " +
  abbreviated(device.deviceId) +
  "</summary><p>" +
  device.deviceId +
  "</p></details></div></div>";

export function installPreview(runtime) {
  const dialog = document.querySelector(".pair-preview");
  const body = document.querySelector("#pair-content");
  const narrow = matchMedia("(max-width: " + NARROW_CONTENT_WIDTH + "px)");
  const fitDialog = () =>
    dialog.classList.toggle("pair-compact", narrow.matches);
  fitDialog();
  narrow.addEventListener("change", fitDialog);
  let platform = "Electron";
  let hasCamera = true; // The default preview device is a camera-equipped MacBook Air.
  let draft = "";
  let view,
    opener,
    generation = 0;
  let outgoing = "form";
  let large = false;

  function note(message, error = false) {
    const slot = body.querySelector(".pair-feedback");
    if (!slot) return;
    slot.setAttribute("role", error ? "alert" : "status");
    slot.textContent = message;
  }
  const feedback = '<p class="pair-feedback" role="status"></p>';
  function options() {
    let fields = "";
    if (view === "form") {
      fields =
        '<label>Runtime <select aria-label="Preview runtime">' +
        ["Electron", "Android", "Chrome"]
          .map(
            (p) =>
              "<option" +
              (platform === p ? " selected" : "") +
              ">" +
              p +
              "</option>"
          )
          .join("") +
        '</select></label><label><input type="checkbox" id="preview-camera"' +
        (hasCamera ? " checked" : "") +
        "> Device has a camera</label>" +
        button("fill", "Use sample pairing text", true) +
        (platform === "Chrome"
          ? '<a href="qr-1.png" download="pixel-pairing.png">Download sample QR image</a>'
          : "");
    } else if (view === "qr") {
      fields =
        (runtime.hasRequest()
          ? "<span>Sample request added. Close this screen to see it under Trust requests.</span>"
          : button("incoming", "Simulate incoming request", true)) +
        button("large", large ? "Show QR again" : "Try oversized code", true);
    } else if (view === "waiting") {
      fields =
        button("accept", "Simulate acceptance", true) +
        button("reject", "Simulate rejection", true) +
        button("saving", "Simulate storage retry", true);
    } else if (view === "saving") {
      fields = button("accept", "Confirm local save", true);
    } else if (view === "scan") {
      fields =
        button("scan-ok", "Scan sample code", true) +
        button("denied", "Simulate camera denial", true);
    }
    if ((view === "form" || view === "qr") && window.self === window.top) {
      fields +=
        '<a href="compact.html#' +
        (view === "qr" ? "qr" : "pair") +
        '">Open small-screen preview</a>';
    }
    return fields
      ? '<details class="pair-options"' +
          (view === "scan" ? " open" : "") +
          "><summary>Preview controls</summary><div>" +
          fields +
          "</div></details>"
      : "";
  }
  function form() {
    const prompt = hasCamera
      ? "On the other device, open Devices and select the QR icon. Scan its code here or paste its pairing text."
      : "On the other device, open Devices, select the QR icon, and copy its pairing text.";
    const methods = [];
    if (hasCamera) methods.push(button("scan", "Scan QR code"));
    if (platform === "Chrome") {
      methods.push(
        button("image", "Import QR image", true),
        button("read", "Read clipboard", true)
      );
    }
    return (
      heading("Pair another device", prompt) +
      (methods.length
        ? '<div class="pair-actions">' +
          methods.join("") +
          '</div><p class="pair-or">Or use pairing text</p>'
        : "") +
      (platform === "Chrome"
        ? '<input hidden type="file" accept="image/*" id="pair-image">'
        : "") +
      '<form id="pair-submit"><label for="pair-text">Pairing text</label><textarea id="pair-text" placeholder="Paste pairing text from the other device" rows="3">' +
      escape(draft) +
      "</textarea>" +
      feedback +
      '<div class="pair-actions"><button class="pair-primary" type="submit">Send pairing request</button>' +
      (draft ? button("discard", "Discard text", true) : "") +
      "</div></form>"
    );
  }
  function content() {
    switch (view) {
      case "form":
        return form();
      case "qr":
        return (
          heading(
            large ? "Share pairing text" : "Your pairing code",
            large
              ? "This target is too large for a QR code. Copy the text and paste it into Pair on the other device."
              : "On the other device, open Devices → Pair. Scan this code or use a copy of the pairing text."
          ) +
          (large
            ? ""
            : '<figure class="pair-code"><img src="qr-0.png" alt="Sample pairing QR for MacBook Air"></figure>') +
          identity(local, "laptop") +
          '<div class="pair-actions">' +
          button("copy", "Copy pairing text") +
          "</div>" +
          feedback
        );
      case "scan":
        return (
          heading(
            "Scan a pairing code",
            "Aim the camera at the QR shown in Clipp on the other device."
          ) +
          '<figure class="pair-code"><img src="qr-1.png" alt="Simulated camera view of the sample Pixel QR"></figure>' +
          button("form", "Use pairing text", true)
        );
      case "denied":
        return (
          heading(
            "Camera access needed",
            "Allow camera access for Clipp on this device, or paste the pairing text from the other device."
          ) +
          '<div class="pair-actions">' +
          button("form", "Use pairing text") +
          button("scan", "Try scanner again", true) +
          "</div>"
        );
      case "waiting":
        return (
          heading(
            "Waiting for approval",
            "Open Devices on Pixel 8 and approve the request from MacBook Air. You can close this window while you wait."
          ) +
          identity(remote, "phone") +
          button("close", "Back to Devices", true)
        );
      case "saving":
        return (
          heading(
            "Finishing pairing",
            "Pixel 8 accepted. Clipp is retrying local membership storage automatically."
          ) +
          identity(remote, "phone") +
          button("close", "Back to Devices", true)
        );
      case "paired":
        return (
          heading("Device paired", "Pixel 8 is now in your trusted devices.") +
          identity(remote, "phone") +
          button("close", "Done")
        );
      case "rejected":
        return (
          heading(
            "Request declined",
            "Pixel 8 declined your pairing request. You can start again with a fresh code."
          ) + button("retry", "Back to pairing", true)
        );
    }
  }
  function show(next) {
    generation++;
    view = next;
    body.innerHTML = content() + options();
    if (!dialog.open) dialog.showModal();
    body.querySelector("#pair-heading").focus({ preventScroll: true });
    dialog.scrollTop = 0;
  }
  function start(which, trigger) {
    opener =
      trigger ||
      document.querySelector(
        '[data-session-focus="' +
          (which === "qr" ? "pairing-qr" : "pairing-start") +
          '"]'
      );
    if (outgoing === "paired" && !runtime.isMember()) outgoing = "form";
    show(which === "qr" ? "qr" : outgoing);
  }
  function close() {
    if (view === "paired" || view === "rejected") outgoing = "form";
    generation++;
    dialog.close();
    opener?.focus();
    if (location.hash)
      history.replaceState(null, "", location.pathname + location.search);
  }
  function submit(text) {
    if (text.trim() !== payload(remote)) {
      note(
        text.trim() === payload(local)
          ? "That code belongs to this device. Use the code from the other device."
          : "The code doesn’t match the sample device. Use the sample pairing text in Preview controls to try this flow.",
        true
      );
      return;
    }
    if (runtime.isMember()) {
      outgoing = "paired";
      show(outgoing);
      return;
    }
    draft = "";
    runtime.waiting();
    outgoing = "waiting";
    show(outgoing);
  }
  document.addEventListener(
    "click",
    (event) => {
      const trigger = event.target.closest(
        ".device-header-actions [data-session-focus]"
      );
      if (
        !trigger ||
        !["pairing-start", "pairing-qr"].includes(trigger.dataset.sessionFocus)
      )
        return;
      event.stopPropagation();
      event.preventDefault();
      start(
        trigger.dataset.sessionFocus === "pairing-qr" ? "qr" : "pair",
        trigger
      );
    },
    true
  );
  dialog.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  dialog.addEventListener("input", (e) => {
    if (e.target.id === "pair-text") {
      draft = e.target.value;
      const actions = dialog.querySelector("#pair-submit .pair-actions");
      const discard = actions.querySelector('[data-action="discard"]');
      if (draft && !discard)
        actions.insertAdjacentHTML(
          "beforeend",
          button("discard", "Discard text", true)
        );
      if (!draft && discard) discard.remove();
      note("");
    }
  });
  dialog.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(draft);
  });
  dialog.addEventListener("change", async (e) => {
    if (e.target.tagName === "SELECT" || e.target.id === "preview-camera") {
      const cameraChanged = e.target.id === "preview-camera";
      if (cameraChanged) hasCamera = e.target.checked;
      else platform = e.target.value;
      show("form");
      body.querySelector(".pair-options").open = true;
      body.querySelector(cameraChanged ? "#preview-camera" : "select").focus();
      return;
    }
    if (e.target.id !== "pair-image" || !e.target.files[0]) return;
    const current = generation;
    let image;
    try {
      image = await createImageBitmap(e.target.files[0]);
      if (current !== generation) return;
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(pixels.data, pixels.width, pixels.height);
      if (code) submit(code.data);
      else
        note(
          "No pairing QR found. Try another image or use pairing text.",
          true
        );
    } catch {
      if (current === generation)
        note(
          "Could not read that image. Try another image or use pairing text.",
          true
        );
    } finally {
      image?.close();
      e.target.value = "";
    }
  });
  dialog.addEventListener("click", async (e) => {
    const clicked = e.target.closest("[data-action]");
    if (!clicked) return;
    const action = clicked.dataset.action;
    const current = generation;
    switch (action) {
      case "close":
        close();
        break;
      case "discard":
        draft = "";
        show("form");
        body.querySelector("textarea").focus();
        break;
      case "fill":
        draft = payload(remote);
        show("form");
        body.querySelector("textarea").focus();
        break;
      case "large":
        large = !large;
        show("qr");
        break;
      case "scan":
      case "form":
      case "denied":
        show(action);
        break;
      case "image":
        body.querySelector("#pair-image").click();
        break;
      case "scan-ok":
        submit(payload(remote));
        break;
      case "retry":
        outgoing = "form";
        show(outgoing);
        break;
      case "incoming":
        runtime.incoming();
        clicked.replaceWith(
          document.createTextNode(
            "Sample request added. Close this screen to see it under Trust requests."
          )
        );
        dialog.querySelector('[data-action="close"]').focus();
        break;
      case "accept":
      case "reject":
        runtime.received(action === "accept");
        outgoing = action === "accept" ? "paired" : "rejected";
        show(outgoing);
        break;
      case "saving":
        outgoing = "saving";
        show(outgoing);
        break;
      case "copy":
        try {
          await navigator.clipboard.writeText(payload(local));
          if (current === generation) note("Pairing text copied.");
        } catch {
          if (current === generation)
            note(
              "Clipboard unavailable. Select and copy the pairing text below.",
              true
            );
          if (current === generation && !body.querySelector(".pair-manual")) {
            const t = document.createElement("textarea");
            t.className = "pair-manual";
            t.readOnly = true;
            t.setAttribute("aria-label", "Pairing text to copy");
            t.value = payload(local);
            body.querySelector(".pair-feedback").after(t);
            t.focus();
            t.select();
          }
        }
        break;
      case "read":
        try {
          const value = await navigator.clipboard.readText();
          if (current === generation) submit(value);
        } catch {
          if (current === generation)
            note(
              "Clipboard unavailable. Paste the pairing text into the field.",
              true
            );
        }
        break;
    }
  });
  function openLinkedTask() {
    const hash = location.hash.slice(1);
    if (hash === "pair" || hash === "qr") start(hash);
    else if (dialog.open) close();
  }
  window.addEventListener("hashchange", openLinkedTask);
  // Wait for React to mount the original toolbar before capturing the focus target.
  if (["#pair", "#qr"].includes(location.hash)) {
    const observer = new MutationObserver(() => {
      if (document.querySelector(".device-header-actions")) {
        observer.disconnect();
        openLinkedTask();
      }
    });
    observer.observe(document.querySelector("#root"), {
      childList: true,
      subtree: true,
    });
  }
}
