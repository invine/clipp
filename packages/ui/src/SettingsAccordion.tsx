import React, { useId } from "react";
import { Icon } from "./controls";

const sections = [
  { key: "general", label: "General", icon: "filters" },
  { key: "appearance", label: "Appearance", icon: "moon" },
  { key: "clips", label: "Clipboard History", icon: "clipboard" },
  { key: "connections", label: "Connections", icon: "network" },
  { key: "advanced", label: "Advanced", icon: "settings" },
] as const;

export type SettingsSection = (typeof sections)[number]["key"];

export function SettingsAccordion({
  expanded,
  onToggle,
  panels,
}: {
  expanded: SettingsSection | null;
  onToggle(section: SettingsSection | null): void;
  panels: Record<SettingsSection, React.ReactNode>;
}) {
  const prefix = useId();
  return (
    <div className="settings-sections">
      {sections.map(({ key, label, icon }) => {
        const open = expanded === key;
        const id = prefix + key;
        return (
          <div className="settings-fold" key={key}>
            <h3>
              <button
                type="button"
                id={id + "-heading"}
                aria-expanded={open}
                aria-controls={id}
                data-session-focus={`settings:${key}`}
                onClick={() => onToggle(open ? null : key)}
              >
                <Icon name={icon} />
                {label}
                <Icon className="fold-chevron" name="chevron" />
              </button>
            </h3>
            <section
              id={id}
              data-settings-panel={key}
              aria-labelledby={id + "-heading"}
              hidden={!open}
            >
              {panels[key]}
            </section>
          </div>
        );
      })}
    </div>
  );
}
