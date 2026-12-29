import { useTheme } from "../contexts/ThemeContext";
import { themeArtwork } from "../themes/presets";
import { WorkspaceIcon } from "../ui/WorkspaceIcon";
import { DropdownMenu } from "../ui";
import { GearPreview } from "./GearPanel";

import { t } from "../i18n";
export function ThemeSwitcher() {
  const { activeId, activeTheme, themes, setActiveTheme } = useTheme();

  return (
    <div className="theme-switcher">
      <DropdownMenu
        align="end"
        ariaLabel={t("Theme presets")}
        trigger={
          <button
            type="button"
            className="theme-switcher-trigger"
            title={t("Workspace appearance")}
            aria-label={t("Select UI theme")}
          >
            <WorkspaceIcon name="palette" size={15} />
            <span className="theme-switcher-label">{activeTheme.name}</span>
            <span className="theme-switcher-chevron" aria-hidden>
              ▾
            </span>
          </button>
        }
        items={themes.map((theme) => ({
          id: theme.id,
          active: theme.id === activeId,
          title: theme.description,
          label: (
            <span className="theme-switcher-option-name">
              {theme.gear ? <span className="theme-menu-thumb rig-menu-thumb"><GearPreview piece="deck" skin={theme.gear.deck} /></span>
                : <img className="theme-menu-thumb" src={import.meta.env.BASE_URL + "rooms/" + themeArtwork(theme) + ".webp"} alt="" />}
              <i className="theme-dot" style={{ background: theme.tokens.accent, borderColor: theme.tokens.bg }} aria-hidden="true" />
              {theme.name}
              {!theme.builtIn ? <span className="theme-switcher-custom"> ★</span> : null}
            </span>
          ),
          onSelect: () => setActiveTheme(theme.id),
        }))}
      />
    </div>
  );
}
