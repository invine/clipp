import React from "react";
import { Icon } from "./controls";
import type { SettingsClientState } from "../../core/runtime/settingsClient";
import type { RuntimeSettings } from "../../core/runtime/settingsAuthority";
import {
  PreferenceRefreshNotice,
  PreferenceSaveFeedback,
} from "./PreferenceSaveFeedback";
export type AppearanceSettings = SettingsClientState;
function WorkspacePreview({ dark }: { dark: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={dark ? "preview-dark" : "preview-light"}
      viewBox="0 0 160 92"
      preserveAspectRatio="xMidYMax meet"
    >
      <rect
        x="17"
        y="15"
        width="126"
        height="84"
        rx="5"
        fill="var(--preview-surface)"
        stroke="var(--preview-line)"
      />
      <path d="M22 16h25v76H18V21q0-5 4-5" fill="var(--preview-side)" />
      <circle
        cx="29"
        cy="28"
        r="4"
        fill="none"
        stroke="var(--preview-accent)"
        strokeWidth="2"
        strokeDasharray="19 7"
      />
      <path
        d="M24 40h16m-16 8h12m-12 8h16"
        stroke="var(--preview-line)"
        strokeWidth="3"
      />
      <path d="M55 29h34" stroke="var(--preview-accent)" strokeWidth="4" />
      {[38, 62].map((y) => (
        <g key={y} transform={`translate(55 ${y})`}>
          <rect
            width="79"
            height="18"
            rx="2"
            fill="none"
            stroke="var(--preview-line)"
          />
          <path
            d="M6 6h51M6 12h29"
            stroke="var(--preview-line)"
            strokeWidth="3"
          />
        </g>
      ))}
    </svg>
  );
}

export function Appearance({
  settings,
  onSave,
  onRefresh,
}: {
  settings: AppearanceSettings;
  onSave?(patch: Partial<RuntimeSettings>): void | Promise<void>;
  onRefresh?(): void | Promise<void>;
}) {
  return (
    <div className="appearance-settings">
      <div className="theme-choices" role="group" aria-label="Theme">
        {(["system", "light", "dark"] as const).map((theme) => {
          const selected = settings.snapshot?.state.theme === theme;
          return (
            <button
              key={theme}
              type="button"
              className="theme-choice"
              value={theme}
              aria-pressed={selected}
              data-session-focus={`settings:theme-${theme}`}
              disabled={
                !settings.snapshot || settings.recoveryRequired || !onSave
              }
              aria-disabled={settings.pending || undefined}
              aria-busy={settings.pending || undefined}
              onClick={() => {
                if (!settings.pending && !selected) void onSave?.({ theme });
              }}
            >
              <span
                className={`theme-preview theme-preview-${theme}`}
                aria-hidden="true"
              >
                {theme !== "dark" && <WorkspacePreview dark={false} />}
                {theme !== "light" && <WorkspacePreview dark />}
              </span>
              <span className="theme-name">
                {theme === "system"
                  ? "System"
                  : theme === "light"
                    ? "Light"
                    : "Dark"}
                <span className="theme-check">
                  {selected && <Icon name="check" />}
                </span>
              </span>
            </button>
          );
        })}
      </div>
      {!settings.snapshot && !settings.loading && (
        <p role="status">Current appearance unknown.</p>
      )}
      {settings.loading && <p role="status">Loading appearance…</p>}
      {settings.pending && settings.pendingFields?.includes("theme") && (
        <p role="status">Saving appearance…</p>
      )}
      <PreferenceRefreshNotice
        subject="Appearance"
        error={settings.refreshError}
        onRetry={onRefresh}
      />
      {settings.recoveryRequired && (
        <button
          type="button"
          disabled={settings.refreshing || !onRefresh}
          onClick={() => void onRefresh?.()}
        >
          Refresh appearance
        </button>
      )}
      <PreferenceSaveFeedback
        subject="Appearance"
        feedback={
          settings.feedback?.fields?.includes("theme")
            ? settings.feedback
            : null
        }
        refreshError={settings.refreshError}
        refreshing={settings.refreshing}
      />
    </div>
  );
}
