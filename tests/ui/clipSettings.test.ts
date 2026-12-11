import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ClipSettings } from "../../packages/ui/src/ClipSettings";
import { Appearance } from "../../packages/ui/src/Appearance";
import { createSettingsClient } from "../../packages/core/runtime/settingsClient";
import type { RuntimeSettings } from "../../packages/core/runtime/settingsAuthority";

it.each([
  ["Appearance", { theme: "dark" }],
  ["Keep unpinned history", { localRetentionMs: 0 }],
  ["Clip Sharing Lifetime", { sharingLifetimeMs: 3600000 }],
] satisfies Array<[string, Partial<RuntimeSettings>]>)(
  "%s stays focus eligible while saving without accepting another write",
  async (label, patch) => {
    const initial = {
      sessionId: "settings",
      revision: 1,
      state: {
        theme: "system" as const,
        autoSync: true,
        logLevel: "info" as const,
        localRetentionMs: 30 * 86400000,
        sharingLifetimeMs: 86400000,
      },
    };
    let finish!: (value: unknown) => void;
    const writes: Array<Partial<RuntimeSettings> | undefined> = [];
    const client = createSettingsClient({
      send: async (message) => {
        if (message.type === "getSettings")
          return { ok: true, snapshot: initial };
        writes.push(message.settings);
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
      subscribe: () => () => {},
    });
    const render = () => {
      const settings = {
        ...client.getState(),
      };
      return renderToStaticMarkup(
        label === "Appearance"
          ? React.createElement(Appearance, {
              settings,
              onSave: async (next) => {
                await client.save(next);
              },
              onRefresh: () => client.refresh(),
            })
          : React.createElement(ClipSettings, {
              settings,
              onSave: async (next) => {
                await client.save(next);
              },
              onRefresh: () => client.refresh(),
            })
      );
    };
    await client.start();
    const saving = client.save(patch);
    // Rendered consumer semantics only; real native focus is qualified separately.
    const busy = render();
    const select = busy.match(
      label === "Appearance"
        ? /<button[^>]*data-session-focus="settings:theme-dark"[^>]*>/
        : new RegExp(`<select[^>]*aria-label="${label}"[^>]*>`)
    )?.[0];
    expect(select).toBeDefined();
    expect(select).not.toContain(' disabled=""');
    expect(select).toContain('aria-disabled="true"');
    expect(select).toContain('aria-busy="true"');
    expect(busy).toContain(
      label === "Appearance" ? "Saving appearance…" : "Saving Clip settings…"
    );
    expect(await client.save(patch)).toMatchObject({
      status: "unconfirmed",
    });
    expect(writes).toEqual([patch]);
    expect(client.getState().snapshot).toEqual(initial);
    finish({
      status: "applied",
      snapshot: {
        ...initial,
        revision: 2,
        state: { ...initial.state, ...patch },
      },
    });
    await saving;
    const saved = render();
    expect(saved).not.toContain('aria-disabled="true"');
    expect(saved).not.toContain('aria-busy="true"');
    expect(saved).toContain("saved.");
    expect(client.getState().snapshot?.state).toEqual({
      ...initial.state,
      ...patch,
    });
    client.stop();
  }
);

it("represents applied nonpreset values and immediate zero semantics without replacing them with a preset", async () => {
  const client = createSettingsClient({
    send: async () => ({
      ok: true,
      snapshot: {
        sessionId: "settings",
        revision: 1,
        state: {
          theme: "system",
          autoSync: true,
          logLevel: "info",
          localRetentionMs: 1250.5,
          sharingLifetimeMs: 5001,
        },
      },
    }),
    subscribe: () => () => {},
  });
  await client.start();
  const html = renderToStaticMarkup(
    React.createElement(ClipSettings, {
      settings: {
        ...client.getState(),
      },
    })
  );
  expect(html).toContain('value="1250.5" selected=""');
  expect(html).toContain("Custom (1250.5 ms)");
  expect(html).toContain('value="5001" selected=""');
  expect(html).toContain("Remove unpinned history immediately");
  expect(html).toContain("does not delete local history");
  client.stop();
});

it("does not present a guessed applied preference while the runtime is unavailable", () => {
  const client = createSettingsClient({
    send: async () => {
      throw new Error("bridge_unavailable");
    },
    subscribe: () => () => {},
  });
  const html = renderToStaticMarkup(
    React.createElement(ClipSettings, {
      settings: {
        ...client.getState(),
      },
    })
  );
  expect(html.match(/disabled=""/g)).toHaveLength(2);
  expect(html.match(/Unknown/g)).toHaveLength(2);
});

it("keeps retention and lifetime save feedback with their own displayed control", async () => {
  const initial = {
    sessionId: "settings",
    revision: 1,
    state: {
      theme: "system" as const,
      autoSync: true,
      logLevel: "info" as const,
      localRetentionMs: 2592000000,
      sharingLifetimeMs: 86400000,
    },
  };
  let finish!: (value: unknown) => void;
  const client = createSettingsClient({
    send: async (message) =>
      message.type === "getSettings"
        ? { ok: true, snapshot: initial }
        : new Promise((resolve) => {
            finish = resolve;
          }),
    subscribe: () => () => {},
  });
  await client.start();
  const pending = client.save({ sharingLifetimeMs: 3600000 });
  const settings = {
    ...client.getState(),
    save: client.save,
    refresh: client.refresh,
  };
  const retention = renderToStaticMarkup(
    React.createElement(ClipSettings, { settings, section: "retention" })
  );
  const lifetime = renderToStaticMarkup(
    React.createElement(ClipSettings, { settings, section: "lifetime" })
  );
  expect(retention).not.toContain("Saving Clip settings…");
  expect(lifetime).toContain("Saving Clip settings…");
  finish({ status: "rejected", snapshot: initial, error: "lifetime failed" });
  await pending;
  const failed = {
    ...client.getState(),
    save: client.save,
    refresh: client.refresh,
  };
  expect(
    renderToStaticMarkup(
      React.createElement(ClipSettings, {
        settings: failed,
        section: "retention",
      })
    )
  ).not.toContain("lifetime failed");
  expect(
    renderToStaticMarkup(
      React.createElement(ClipSettings, {
        settings: failed,
        section: "lifetime",
      })
    )
  ).toContain("lifetime failed");
  client.stop();
});
