import { createTroubleshootingLogStore } from "../../../packages/core/runtime/troubleshootingLogs";
import {
  createRelaySignInIncidents,
  composeRelaySignInReport,
} from "../../../packages/core/network/relaySignInIncidents";

test("exports the first sign-in cause and later authenticated outcome after reopening the store", async () => {
  let saved: unknown;
  let now = Date.parse("2026-12-03T12:00:00Z");
  const persistence = {
    read: async () => saved,
    write: async (value: unknown) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  };
  const url = "https://private-relay.example/v1/relay";
  const configuration = {
    kind: "managed" as const,
    key: "private-config",
    name: "Private relay",
    discoveryUrl: url,
  };
  const attempt = "7568f2dd-c987-422a-b501-9358f9aca4f0";
  const first = createRelaySignInIncidents(persistence, () => now);
  first.setConfigurations([configuration]);
  first.record(url, attempt, { phase: "trigger", trigger: "renewal_timer" });
  first.record(url, attempt, { phase: "credential_read", state: "ready" });
  first.record(url, attempt, {
    phase: "refresh_failed",
    reason: "relay_refused_refresh",
  });
  first.record(url, attempt, {
    phase: "sign_in_required",
    reason: "relay_refused_refresh",
  });
  first.record(url, undefined, { phase: "sign_in_action_rendered" });
  await first.exportSection();

  now += 90_000;
  const reopened = createRelaySignInIncidents(persistence, () => now);
  reopened.setConfigurations([configuration]);
  reopened.record(url, attempt, { phase: "exchange_succeeded" });
  reopened.record(url, attempt, {
    phase: "credential_write",
    state: "ready",
    outcome: "saved",
  });
  reopened.record(url, attempt, { phase: "authenticated" });

  const section = await reopened.exportSection();
  expect(section).toMatch(
    /renewal timer[\s\S]+Credential read: ready[\s\S]+Relay refused refresh[\s\S]+Sign-in required[\s\S]+Sign-in action rendered[\s\S]+Exchange succeeded[\s\S]+Durable credential write: ready, saved[\s\S]+Authenticated relay session/
  );
  expect(section).toContain("2026-12-03T12:00:00.000Z");
  expect(section).toContain("2026-12-03T12:01:30.000Z");
  expect(section).not.toMatch(/private-relay|private-config|Private relay/);
  expect(JSON.stringify(saved)).not.toMatch(
    /private-relay|private-config|Private relay/
  );
});

test("keeps three incidents per current relay independently of other diagnostics and ages them out", async () => {
  let saved: unknown;
  let now = Date.parse("2026-12-01T12:00:00Z");
  const primary = {
    kind: "managed" as const,
    key: "a",
    name: "A",
    discoveryUrl: "https://a.example/v1/relay",
  };
  const secondary = {
    kind: "managed" as const,
    key: "b",
    name: "B",
    discoveryUrl: "https://b.example/v1/relay",
  };
  const persistence = {
    read: async () => saved,
    write: async (value: unknown) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  };
  const first = createRelaySignInIncidents(persistence, () => now);
  first.setConfigurations([primary, secondary]);
  first.record(primary.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "credential_missing",
  });
  first.record(primary.discoveryUrl, undefined, { phase: "authenticated" });
  first.record(secondary.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "credential_lost",
  });
  for (const reason of [
    "invalid_credentials",
    "refresh_outcome_unknown",
    "relay_refused_refresh",
  ]) {
    now += 1000;
    first.record(primary.discoveryUrl, undefined, {
      phase: "sign_in_required",
      reason,
    });
    first.record(primary.discoveryUrl, undefined, { phase: "authenticated" });
  }
  await first.flush();
  const reopened = createRelaySignInIncidents(persistence, () => now);
  reopened.setConfigurations([primary, secondary]);
  const section = await reopened.exportSection();
  expect(section.match(/Sign-in required/g)).toHaveLength(4);
  expect(section).toContain("Local credential lost");
  expect(section).toContain("Legacy refresh outcome unknown");
  expect(section).not.toContain("No local credential");

  reopened.setConfigurations([
    { ...primary, discoveryUrl: "https://updated.example/v1/relay" },
    secondary,
  ]);
  expect(await reopened.exportSection()).not.toContain(
    "Legacy refresh outcome unknown"
  );
  now = Date.parse("2026-12-31T12:00:00Z");
  expect(await reopened.exportSection()).toContain(
    "No retained sign-in incidents."
  );
  expect(JSON.stringify(saved)).not.toContain("credential_lost");
});

test("an open incident keeps its first prompt, rendered action and final outcome during retry churn", async () => {
  let saved: unknown;
  const config = {
    kind: "managed" as const,
    key: "a",
    name: "A",
    discoveryUrl: "https://a.example/v1/relay",
  };
  const incidents = createRelaySignInIncidents({
    read: async () => saved,
    write: async (value) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  });
  incidents.setConfigurations([config]);
  incidents.record(config.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "clipboard-no-raw-values",
    extra: "opaque-id-canary",
  });
  incidents.record(config.discoveryUrl, undefined, {
    phase: "sign_in_action_rendered",
  });
  await incidents.flush();

  for (let index = 0; index < 300; index++) {
    incidents.record(config.discoveryUrl, undefined, {
      phase: "retry_scheduled",
      reason: "offline",
    });
    incidents.record(config.discoveryUrl, undefined, {
      phase: "sign_in_required",
      reason: "relay_refused_refresh",
    });
  }
  incidents.record(config.discoveryUrl, undefined, { phase: "authenticated" });
  const report = await incidents.exportSection();
  expect(report.match(/Retry scheduled/g)).toHaveLength(24);
  expect(report.match(/Sign-in required/g)).toHaveLength(1);
  expect(report).toMatch(
    /Sign-in required: Cause unavailable[\s\S]+Sign-in action rendered[\s\S]+Authenticated relay session/
  );
  expect(JSON.stringify(saved)).not.toMatch(
    /clipboard-no-raw-values|opaque-id-canary|a\.example/
  );
});

test("keeps a sign-in incident after the general log ages out", async () => {
  const storage = () => {
    let saved: unknown;
    return {
      read: async () => saved,
      write: async (value: unknown) => {
        saved = JSON.parse(JSON.stringify(value));
      },
    };
  };
  let now = Date.parse("2026-12-03T12:00:00Z");
  const relay = {
    kind: "managed" as const,
    key: "a",
    name: "A",
    discoveryUrl: "https://a.example/v1/relay",
  };
  const incidents = createRelaySignInIncidents(storage(), () => now);
  const general = createTroubleshootingLogStore({
    runtime: "electron",
    version: "1.0.6",
    sources: ["main"],
    persistence: storage(),
    now: () => now,
  });
  incidents.setConfigurations([relay]);
  incidents.record(relay.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "relay_refused_refresh",
  });
  general.append("main", [
    { at: now, level: "info", event: "Local Clip stored" },
  ]);
  await Promise.all([general.flush(), incidents.flush()]);
  now += 8 * 24 * 60 * 60 * 1000;
  const { text: report } = await composeRelaySignInReport(
    await general.exportReport(),
    incidents
  );
  expect(report).not.toContain("Local Clip stored");
  expect(report).toContain("Expired events: 1");
  expect(report).toContain("Sign-in required: Relay refused refresh");
});

test("prunes incidents when the restored configuration list is authoritatively empty", async () => {
  let saved: unknown;
  const persistence = {
    read: async () => saved,
    write: async (value: unknown) => {
      saved = JSON.parse(JSON.stringify(value));
    },
  };
  const relay = {
    kind: "managed" as const,
    key: "a",
    name: "A",
    discoveryUrl: "https://removed.invalid/v1/relay",
  };
  const before = createRelaySignInIncidents(persistence);
  before.setConfigurations([relay]);
  before.record(relay.discoveryUrl, undefined, {
    phase: "sign_in_required",
    reason: "credential_lost",
  });
  await before.exportSection();
  expect(JSON.stringify(saved)).toContain("credential_lost");

  const after = createRelaySignInIncidents(persistence);
  after.setConfigurations([]);
  expect(await after.exportSection()).toContain(
    "No retained sign-in incidents."
  );
  expect(JSON.stringify(saved)).not.toContain("credential_lost");
});

test("expires the disk record while the app stays open without another export or sign-in", async () => {
  jest.useFakeTimers();
  try {
    let now = Date.parse("2026-12-03T12:00:00Z");
    let saved: unknown;
    let confirmPruned!: () => void;
    const pruned = new Promise<void>((resolve) => {
      confirmPruned = resolve;
    });
    const store = createRelaySignInIncidents(
      {
        read: async () => saved,
        write: async (value) => {
          saved = JSON.parse(JSON.stringify(value));
          if (!JSON.stringify(saved).includes("credential_lost"))
            confirmPruned();
        },
      },
      () => now
    );
    const relay = {
      kind: "managed" as const,
      key: "a",
      name: "A",
      discoveryUrl: "https://a.invalid/v1/relay",
    };
    store.setConfigurations([relay]);
    store.record(relay.discoveryUrl, undefined, {
      phase: "sign_in_required",
      reason: "credential_lost",
    });
    await store.exportSection();
    expect(JSON.stringify(saved)).toContain("credential_lost");

    const days = 24 * 60 * 60 * 1000;
    now += 24 * days;
    await jest.advanceTimersByTimeAsync(24 * days);
    expect(JSON.stringify(saved)).toContain("credential_lost");
    now += 6 * days;
    await jest.advanceTimersByTimeAsync(6 * days);
    await pruned;
    expect(JSON.stringify(saved)).not.toContain("credential_lost");
  } finally {
    jest.useRealTimers();
  }
});
