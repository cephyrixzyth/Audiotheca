import type { CSSProperties } from "react";
import { useTheme } from "../contexts/ThemeContext";
import {
  findGearSkin,
  GEAR_CATALOG,
  GEAR_PIECE_LABELS,
  GEAR_PIECES,
  gearCssVars,
  type GearPiece,
  type GearSkins,
} from "../themes/gear";

import { t } from "../i18n";
const PREVIEW_PARTS: Record<GearPiece, string[]> = {
  console: ["b", "i", "em", "b", "i", "em", "b", "i"],
  deck: ["i", "b"],
  mixer: ["i", "i", "i"],
  keys: ["i", "b", "i", "b", "i", "i", "b", "i", "b", "i", "b", "i"],
  pads: ["i", "i", "i", "i"],
  rack: ["em", "i", "i", "i"],
  meter: Array.from({ length: 6 }, () => "i"),
  browser: ["em", "b", "i", "i"],
};

const METER_HEIGHTS = ["40%", "62%", "78%", "90%", "70%", "48%"];

/** A small CSS drawing of a piece in the given skin (plain look when no skin). */
export function GearPreview({ piece, skin }: { piece: GearPiece; skin?: string }) {
  // With no skin, clear the page's skin variables so the preview falls back to the plain look.
  const vars = skin ? gearCssVars({ [piece]: skin } as GearSkins)
    : Object.fromEntries(Object.keys(GEAR_CATALOG[piece][0].vars).map((key) => [`--g-${piece}-${key}`, "initial"]));
  const style = vars as CSSProperties;
  return (
    <span className="gear-preview" data-piece={piece} style={style} aria-hidden="true">
      {PREVIEW_PARTS[piece].map((Tag, i) =>
        Tag === "i" ? <i key={i} style={piece === "meter" ? { height: METER_HEIGHTS[i] } : undefined} />
          : Tag === "b" ? <b key={i} /> : <em key={i} />,
      )}
    </span>
  );
}

/** Rig artwork for a theme card: console, deck and rack side by side. */
export function RigArt({ gear }: { gear: GearSkins }) {
  return (
    <span className="rig-art" aria-hidden="true">
      <GearPreview piece="console" skin={gear.console} />
      <GearPreview piece="deck" skin={gear.deck} />
      <GearPreview piece="rack" skin={gear.rack} />
    </span>
  );
}

/** Appearance > Gear: pick a skin per piece, or follow the theme. */
export function GearPanel() {
  const { activeTheme, gearOverrides, setGearChoice } = useTheme();
  return (
    <section className="gear-panel" aria-labelledby="gear-panel-title">
      <header>
        <h4 id="gear-panel-title">{t("Gear")}</h4>
        <p className="count-muted">
          {t("Skin the console, decks, keys, racks and instrument browser after classic studio and stage gear. The 3D rooms use the same skins. Rig themes set all of them; pick per piece here to mix and match.")}
        </p>
      </header>
      {GEAR_PIECES.map((piece) => {
        const choice = gearOverrides[piece] ?? "theme";
        const themeSkin = findGearSkin(piece, activeTheme.gear?.[piece]);
        const { label, hint } = GEAR_PIECE_LABELS[piece];
        const option = (key: string, name: string, title: string, skin: string | undefined) => (
          <button key={key} type="button" className="gear-option" aria-pressed={choice === key} title={title}
            onClick={() => setGearChoice(piece, key)}>
            <GearPreview piece={piece} skin={skin} />
            <span>{name}</span>
          </button>
        );
        return (
          <fieldset key={piece} className="gear-piece">
            <legend>{label} <small>{hint}</small></legend>
            <div className="gear-options" role="group" aria-label={label + " skin"}>
              {option("theme", themeSkin ? `Theme: ${themeSkin.name}` : "Follow theme",
                "Use whatever the active theme sets for this piece", themeSkin?.id)}
              {option("plain", "Plain", "The standard look in theme colors", undefined)}
              {GEAR_CATALOG[piece].map((skin) => option(skin.id, skin.name, skin.description, skin.id))}
            </div>
          </fieldset>
        );
      })}
    </section>
  );
}
