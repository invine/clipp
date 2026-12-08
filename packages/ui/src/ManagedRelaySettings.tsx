import React, { useState, useEffect, useId, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { TaskDialog } from "./TaskDialog";
import { Icon } from "./controls";
import { RelayEmptyState } from "./RelayEmptyState";
import { createUiSession, type UiSession } from "./uiSession";
import { relayMutationMessage } from "./relayEditSession";
import type {
  RelayMutation,
  RelayMutationResult,
} from "../../core/network/relayMutations";
import type { RelayActionResult } from "../../core/network/relayActions";
import type {
  RelayConfiguration,
  RelayState,
} from "../../core/network/managedRelays.js";

export type ManagedRelaySettingsProps = {
  configurations: RelayConfiguration[];
  states: RelayState[];
  session?: UiSession;
  taskPresentation?: boolean;
  onRefresh?(): Promise<RelayConfiguration[]>;
  onMutate(mutation: RelayMutation): Promise<RelayMutationResult>;
  onSignInActionRendered?(key: string, endpoint: string): void;
  onLogin?(key: string): Promise<RelayActionResult>;
  onManageAccount?(key: string): Promise<RelayActionResult>;
  onRetry?(key: string): Promise<RelayActionResult>;
};

const statusText: Record<RelayState["status"], string> = {
  connecting: "Connecting",
  login_needed: "Login needed",
  ready: "Ready",
  degraded: "Degraded: Rendezvous unavailable",
  refused: "Relay limit reached",
  retrying: "Reconnecting",
  conflict: "Peer ID conflict",
};

const credentialStatusText = new Map([
  ["credential_missing", "No saved sign-in"],
  ["credential_lost", "Saved sign-in is unreadable"],
  ["credential_storage_unavailable", "Waiting for credential storage"],
  ["dns_lookup_failed", "Waiting for relay network access"],
  ["offline", "Waiting for network access"],
  ["refresh_not_sent", "Waiting for relay network access"],
  ["refresh_outcome_unknown", "Sign-in could not be renewed"],
  ["relay_refused_refresh", "Relay declined renewal"],
]);

export function ManagedRelaySettings({
  configurations,
  states,
  session: providedSession,
  taskPresentation = false,
  onRefresh,
  onMutate,
  onLogin,
  onSignInActionRendered,
  onManageAccount,
  onRetry,
}: ManagedRelaySettingsProps) {
  const [session] = useState(() => providedSession ?? createUiSession());
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const draft = useSyncExternalStore(
    session.relay.subscribe,
    session.relay.getSnapshot,
    session.relay.getSnapshot
  );
  const context = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot
  );
  const activeTask = context.tasks[context.tasks.length - 1];
  const editing = draft?.active ? draft.key : null;
  const {
    kind = "managed",
    name = "",
    endpoint = "",
    peerId = "",
  } = draft?.raw ?? {};
  const adding =
    taskPresentation &&
    (editing === "new" ||
      activeTask?.origin === "relay:add" ||
      activeTask?.origin === "relay:empty-add");
  const descriptionId = useId();
  const endpointHintId = useId();
  const busy = Boolean(draft?.pending);
  useEffect(() => {
    session.relay.reconcile(configurations);
  }, [session, configurations]);
  useEffect(() => {
    const tasks = session.getSnapshot().tasks;
    const task = tasks[tasks.length - 1];
    if (
      draft &&
      task?.kind === "relay" &&
      task.entity === "new" &&
      draft.key !== "new"
    )
      session.update({
        tasks: [
          ...session.getSnapshot().tasks.slice(0, -1),
          { ...task, entity: draft.key },
        ],
      });
  }, [session, draft?.key]);
  useEffect(() => {
    if (!onLogin || !onSignInActionRendered) return;
    for (const config of configurations) {
      if (
        config.kind === "managed" &&
        (taskPresentation || openMenu === config.key) &&
        states.some(
          (state) => state.key === config.key && state.status === "login_needed"
        )
      )
        onSignInActionRendered(config.key, config.discoveryUrl);
    }
  }, [
    configurations,
    states,
    taskPresentation,
    openMenu,
    onLogin,
    onSignInActionRendered,
  ]);
  const edit = (config: RelayConfiguration) => {
    session.open({
      kind: "relay",
      entity: config.key,
      origin: `relay:${config.key}`,
    });
    session.relay.begin(config);
  };
  const save = async () => {
    const key = draft?.key;
    await session.relay.save(onMutate, adding ? "add" : undefined);
    if (!session.relay.getSnapshot()) session.complete("relay", key);
  };
  const remove = async (key: string) => {
    await session.relayAction(key, async () => {
      let result: RelayMutationResult;
      try {
        result = await onMutate({ type: "remove", key });
      } catch {
        return {
          status: "unconfirmed",
          error:
            "Remove could not be confirmed. Check the current relay list before retrying.",
        };
      }
      const feedback = { ...session.getSnapshot().relayMutationFeedback };
      if (result.status === "applied") delete feedback[key];
      else feedback[key] = relayMutationMessage(result);
      session.update({ relayMutationFeedback: feedback });
      return result.status === "applied"
        ? { status: "removed-local" }
        : { status: "unconfirmed", error: relayMutationMessage(result) };
    });
  };
  const dismiss = () => {
    session.relay.dismiss();
    session.back();
  };
  function discard() {
    session.relay.discard();
    session.back();
  }
  function renderEditor() {
    const Editor = adding ? "form" : "div";
    return (
      <Editor
        className={
          adding
            ? "relay-add-form"
            : "relay-card relay-card-editing managed-relay-editor"
        }
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
        onKeyDown={(event) => {
          if (!taskPresentation && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            dismiss();
          }
        }}
      >
        {!taskPresentation && <h3>Relay editor</h3>}
        {!taskPresentation && (
          <>
            <button type="button" onClick={dismiss}>
              Close relay editor
            </button>
          </>
        )}
        <label>
          {adding ? (
            <span>
              Name <small>(optional)</small>
            </span>
          ) : (
            "Name"
          )}
          <input
            placeholder={adding ? "e.g. Office relay" : undefined}
            data-session-focus="relay:name"
            value={name}
            onChange={(event) =>
              session.relay.change("name", event.target.value)
            }
          />
        </label>
        <label>
          Type{" "}
          <select
            data-session-focus="relay:kind"
            value={kind}
            onChange={(event) => {
              session.relay.change("kind", event.target.value);
              session.relay.change("endpoint", "");
            }}
          >
            <option value="managed">Authenticated discovery</option>
            <option value="explicit">Unauthenticated Peer ID</option>
          </select>
        </label>
        {kind === "explicit" && (
          <label>
            Peer ID
            <input
              spellCheck={false}
              autoCapitalize="none"
              data-session-focus="relay:peer-id"
              value={peerId}
              onChange={(event) =>
                session.relay.change("peerId", event.target.value)
              }
            />
          </label>
        )}
        <label>
          {kind === "managed"
            ? "HTTPS discovery URL"
            : "Complete multiaddrs, one per line"}
          {adding && kind === "managed" ? (
            <input
              data-session-focus="relay:endpoint"
              type="text"
              inputMode="url"
              spellCheck={false}
              autoCapitalize="none"
              placeholder="https://relay.example.com/v1/relay"
              aria-describedby={endpointHintId}
              value={endpoint}
              onChange={(event) =>
                session.relay.change("endpoint", event.target.value)
              }
            />
          ) : (
            <textarea
              data-session-focus="relay:endpoint"
              spellCheck={false}
              autoCapitalize="none"
              aria-describedby={adding ? endpointHintId : undefined}
              value={endpoint}
              onChange={(event) =>
                session.relay.change("endpoint", event.target.value)
              }
            />
          )}
        </label>
        {adding && (
          <p id={endpointHintId} className="relay-endpoint-hint">
            {kind === "managed"
              ? "Use the /v1/relay URL from your relay operator."
              : "Each address must end with /p2p/ followed by the Peer ID above."}
          </p>
        )}
        {adding && renderFeedback()}
        <div className="managed-relay-editor-actions">
          <button
            className="primary-button compact-button"
            type={adding ? "submit" : "button"}
            onClick={adding ? undefined : () => void save()}
            disabled={
              busy ||
              draft?.unavailable ||
              draft?.recoveryRequired ||
              (editing ? context.relayActions[editing]?.pending : false)
            }
          >
            Save
          </button>
          {(adding || !taskPresentation) && (
            <button
              className="text-button"
              type="button"
              onClick={discard}
              disabled={busy}
            >
              {adding ? "Discard draft" : "Cancel"}
            </button>
          )}
        </div>
      </Editor>
    );
  }
  function renderFeedback() {
    return (
      <>
        {draft?.recoveryRequired && onRefresh && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void session.relay.refresh(onRefresh)}
          >
            Refresh relay configuration
          </button>
        )}
        {draft?.error && (
          <div className="relay-error" role="alert">
            {draft.error}
          </div>
        )}
        {Object.entries(context.relayMutationFeedback).map(([key, message]) => (
          <p role="status" key={key}>
            {message}
          </p>
        ))}
      </>
    );
  }
  return (
    <div className="relay-settings" aria-label="Relay settings">
      {!taskPresentation && <div className="nav-section-label">Relays</div>}
      {configurations.length === 0 &&
        (taskPresentation ? (
          <RelayEmptyState
            onAdd={() => session.openRelayAdd("relay:empty-add")}
          />
        ) : (
          <div className="relay-empty">No relays configured.</div>
        ))}
      {configurations.map((config) => {
        const state = states.find((item) => item.key === config.key);
        const credentialStatus = credentialStatusText.get(state?.reason ?? "");
        const status =
          state?.status === "ready" && state.retryAt && credentialStatus
            ? "retrying"
            : state?.status;
        return (
          <div className="managed-relay-item" key={config.key}>
            <div className="relay-identity">
              <div className="peer-name">
                {config.name ||
                  (config.kind === "managed"
                    ? config.discoveryUrl
                    : config.peerId)}
              </div>
              <span
                className="relay-address"
                title={
                  config.kind === "managed"
                    ? config.discoveryUrl
                    : config.peerId
                }
              >
                {config.kind === "managed"
                  ? config.discoveryUrl
                  : config.peerId}
              </span>
            </div>
            <span className="relay-kind">
              {config.kind === "managed"
                ? "Authenticated discovery"
                : "Unauthenticated Peer ID"}
            </span>
            <div
              className={`relay-status relay-status-${status ?? "unknown"}`}
              role="status"
              title={state?.warning || undefined}
            >
              <span className="relay-status-dot" aria-hidden="true" />
              {status ? statusText[status] : "Checking relay connection"}
              {state?.reason ? `: ${credentialStatus ?? state.reason}` : ""}
            </div>
            <div className="relay-row-actions">
              {taskPresentation &&
                config.kind === "managed" &&
                onLogin &&
                state?.status === "login_needed" && (
                  <button
                    className="text-button relay-quick-login"
                    type="button"
                    onClick={() =>
                      void session.relayAction(config.key, () =>
                        onLogin(config.key)
                      )
                    }
                    disabled={
                      context.relayActions[config.key]?.pending ||
                      (draft?.key === config.key && draft.pending)
                    }
                  >
                    Log in
                  </button>
                )}
              <details
                className="device-action-menu relay-action-menu"
                onToggle={(event) => {
                  const menu = event.currentTarget;
                  if (menu.open)
                    document
                      .querySelectorAll<HTMLDetailsElement>(
                        ".device-action-menu[open]"
                      )
                      .forEach((other) => {
                        if (other !== menu) other.open = false;
                      });
                  setOpenMenu((current) =>
                    menu.open
                      ? config.key
                      : current === config.key
                        ? null
                        : current
                  );
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Escape") return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.currentTarget.open = false;
                  event.currentTarget.querySelector("summary")?.focus();
                }}
              >
                <summary
                  role="button"
                  aria-expanded={openMenu === config.key}
                  aria-label={`${config.name || (config.kind === "managed" ? config.discoveryUrl : config.peerId)} actions`}
                  data-session-focus={`relay:${config.key}`}
                >
                  <Icon name="more" />
                </summary>
                <div
                  className="device-action-popover"
                  onClick={(event) => {
                    if (
                      (event.target as HTMLElement).closest(
                        "button:not(:disabled)"
                      )
                    )
                      event.currentTarget.closest("details")!.open = false;
                  }}
                >
                  {config.kind === "managed" &&
                    onLogin &&
                    state?.status === "login_needed" && (
                      <button
                        type="button"
                        onClick={() =>
                          void session.relayAction(config.key, () =>
                            onLogin(config.key)
                          )
                        }
                        disabled={
                          context.relayActions[config.key]?.pending ||
                          (draft?.key === config.key && draft.pending)
                        }
                      >
                        Log in
                      </button>
                    )}
                  {config.kind === "managed" && onManageAccount && (
                    <button
                      type="button"
                      onClick={() =>
                        void session.relayAction(config.key, () =>
                          onManageAccount(config.key)
                        )
                      }
                      disabled={
                        context.relayActions[config.key]?.pending ||
                        (draft?.key === config.key && draft.pending)
                      }
                    >
                      Manage account
                    </button>
                  )}
                  {onRetry &&
                    (state?.status === "retrying" ||
                      state?.status === "degraded" ||
                      state?.status === "refused") && (
                      <button
                        type="button"
                        onClick={() =>
                          void session.relayAction(config.key, () =>
                            onRetry(config.key)
                          )
                        }
                        disabled={
                          context.relayActions[config.key]?.pending ||
                          (draft?.key === config.key && draft.pending)
                        }
                      >
                        Retry
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => edit(config)}
                    disabled={
                      context.relayActions[config.key]?.pending ||
                      (draft?.key === config.key && draft.pending)
                    }
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void remove(config.key)}
                    disabled={
                      context.relayActions[config.key]?.pending ||
                      (draft?.key === config.key && draft.pending)
                    }
                  >
                    Remove
                  </button>
                </div>
              </details>
            </div>
          </div>
        );
      })}
      {editing &&
        (taskPresentation
          ? createPortal(
              <TaskDialog
                title={adding ? "Add relay" : "Relay configuration"}
                className={adding ? "relay-add-dialog" : undefined}
                headerBrand={
                  adding ? (
                    <span className="task-dialog-brand">Clipp</span>
                  ) : undefined
                }
                headerDismiss={adding}
                descriptionId={adding ? descriptionId : undefined}
                showCancel={!adding}
                pending={busy}
                initialFocusKey="relay:name"
                originKey={activeTask?.origin}
                returnLabel="Close relay editor"
                onDismiss={dismiss}
                cancelLabel={
                  adding ? "Close relay editor" : "Cancel relay edit"
                }
                onCancel={discard}
              >
                {adding && (
                  <p id={descriptionId} className="relay-add-lead">
                    Connect devices when a direct connection is unavailable.
                  </p>
                )}
                {renderEditor()}
                {!adding && renderFeedback()}
              </TaskDialog>,
              document.body
            )
          : renderEditor())}
      {(!taskPresentation || !editing) && renderFeedback()}
      {!editing && !taskPresentation && (
        <button
          type="button"
          data-session-focus="relay:add"
          onClick={() => session.openRelayAdd()}
        >
          Add relay
        </button>
      )}
    </div>
  );
}
