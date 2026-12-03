import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ManagedRelaySettings } from "../../packages/ui/src/ManagedRelaySettings";
import type { RelayState } from "../../packages/core/network/managedRelays";

const configuration = {
  key: "managed",
  name: "Clipp relay",
  kind: "managed" as const,
  discoveryUrl: "https://relay.example.test",
};

function render(
  status?: RelayState["status"],
  taskPresentation = false,
  retry?: Pick<RelayState, "reason" | "retryAt">
) {
  const state: RelayState = {
    key: configuration.key,
    name: configuration.name,
    kind: "managed",
    status: status ?? "connecting",
    ...retry,
  };
  return renderToStaticMarkup(
    React.createElement(ManagedRelaySettings, {
      configurations: [configuration],
      states: status ? [state] : [],
      taskPresentation,
      onMutate: async () => {
        throw new Error("unused by this presentation test");
      },
      onLogin: async () => ({ status: "authenticated" as const }),
      onManageAccount: async () => ({ status: "portal-opened" as const }),
    })
  );
}

it("shows Log in only while Clipp authentication is required", () => {
  expect(render("login_needed")).toContain(">Log in</button>");
  expect(render("ready")).not.toContain(">Log in</button>");
  expect(render("degraded")).not.toContain(">Log in</button>");
  expect(render("retrying")).not.toContain(">Log in</button>");
});

it.each([false, true])(
  "waits for relay state before offering login (task: %s)",
  (taskPresentation) => {
    const loading = render(undefined, taskPresentation);
    expect(loading).toContain("Checking relay connection");
    expect(loading).not.toContain(">Log in</button>");
    expect(render("login_needed", taskPresentation)).toContain(
      ">Log in</button>"
    );
  }
);

it("shows reconnection while the existing session is waiting to renew", () => {
  const markup = render("ready", true, {
    reason: "credential_storage_unavailable",
    retryAt: 1_000,
  });
  expect(markup).toContain("Reconnecting");
  expect(markup).toContain("Waiting for credential storage");
  expect(markup).not.toContain(">Log in</button>");
});
