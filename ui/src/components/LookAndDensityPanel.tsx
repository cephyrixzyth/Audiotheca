import { useEffect, useState } from "react";
import { useTheme } from "../contexts/ThemeContext";
import { applyTheme } from "../themes/themeEngine";
import {
  ACCENT_MIN_CONTRAST, DENSITIES, LOOK_EVENT, MOTIONS, TEXT_SIZES, applyCustomAccent, readAccent, readDensity, readMotion,
  readTextSize, resolvedAccent, setCustomAccent, setDensity, setMotion, setTextSize, type AccentFit,
} from "../utils/lookPrefs";
import { NAV_MODE_EVENT, readNavMode, requestNavMode, type NavMode } from "../utils/navMode";
import { LabelModePanel } from "./LabelModePanel";
import { Button } from "../ui";

const MENU_SIZES: { id: NavMode; name: string; hint: string }[] = [
  { id: "expanded", name: "Full", hint: "Icons with their names." },
  { id: "icons", name: "Icons only", hint: "A narrow menu; names show as tooltips." },
  { id: "hidden", name: "Hidden", hint: "No menu until Ctrl+Shift+\\ brings it back." },
];

function useLookState() {
  const read = () => ({ textSize: readTextSize(), density: readDensity(), motion: readMotion(), accent: readAccent(), nav: readNavMode() });
  const [state, setState] = useState(read);
  useEffect(() => {
    const sync = () => setState(read());
    // The menu frame stores its mode after handling the request, so read it on the next frame.
    const syncNav = () => requestAnimationFrame(sync);
    window.addEventListener(LOOK_EVENT, sync);
    window.addEventListener(NAV_MODE_EVENT, syncNav);
    return () => {
      window.removeEventListener(LOOK_EVENT, sync);
      window.removeEventListener(NAV_MODE_EVENT, syncNav);
    };
  }, []);
  return state;
}

function Choice<T extends string>({ name, legend, options, value, onChange }: {
  name: string;
  legend: string;
  options: readonly { id: T; name: string; hint?: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="look-choice">
      <legend>{legend}</legend>
      <div className="look-choice-options">
        {options.map((option) => (
          <label key={option.id} className="label-mode-option">
            <input type="radio" name={name} value={option.id} checked={value === option.id} onChange={() => onChange(option.id)} />
            <span>
              <strong>{option.name}</strong>
              {option.hint && <small>{option.hint}</small>}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function fitMessage(fit: AccentFit | null): string {
  if (!fit) return "The theme's own accent is in use.";
  if (fit.adjusted) {
    return fit.ratio >= ACCENT_MIN_CONTRAST
      ? `That color was hard to read on this theme, so it was lightened or darkened to ${fit.color}.`
      : `That color stays hard to read on this theme (contrast ${fit.ratio.toFixed(1)}:1). Try another, or Reset.`;
  }
  return `Reads clearly on this theme (contrast ${fit.ratio.toFixed(1)}:1).`;
}

export function LookAndDensityPanel() {
  const { themes, activeTheme, setActiveTheme } = useTheme();
  const look = useLookState();
  const [fit, setFit] = useState<AccentFit | null>(() => (readAccent() ? applyCustomAccent() : null));

  // A new theme brings its own surfaces, so the custom accent is checked again.
  useEffect(() => {
    setFit(readAccent() ? applyCustomAccent() : null);
  }, [activeTheme]);

  const chooseAccent = (color: string | null) => {
    setCustomAccent(color);
    applyTheme(activeTheme);
    setFit(color ? applyCustomAccent() : null);
  };

  return (
    <div className="look-panel">
      <div className="look-row">
        <label className="look-field">
          <span>Theme</span>
          <select className="field-input" value={activeTheme.id} onChange={(event) => setActiveTheme(event.target.value)}>
            {themes.map((theme) => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
          </select>
        </label>
        <div className="look-field">
          <label htmlFor="look-accent">Accent color</label>
          <div className="look-accent">
            <input id="look-accent" type="color" value={fit?.color ?? resolvedAccent()}
              onChange={(event) => chooseAccent(event.target.value)} />
            <Button variant="ghost" size="sm" disabled={!look.accent} onClick={() => chooseAccent(null)}>
              Reset accent
            </Button>
          </div>
          <small role="status" className="look-hint">{fitMessage(look.accent ? fit : null)}</small>
        </div>
      </div>
      <Choice name="look-text-size" legend="Text size" options={TEXT_SIZES} value={look.textSize} onChange={setTextSize} />
      <Choice name="look-density" legend="Density" options={DENSITIES} value={look.density} onChange={setDensity} />
      <Choice name="look-motion" legend="Motion" options={MOTIONS} value={look.motion} onChange={setMotion} />
      <Choice name="look-menu" legend="Menu size" options={MENU_SIZES} value={look.nav} onChange={(mode) => requestNavMode(mode)} />
      <div className="look-choice">
        <p className="look-legend">Labels</p>
        <LabelModePanel />
      </div>
    </div>
  );
}
