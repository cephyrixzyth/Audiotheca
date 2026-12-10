import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";

const SWEEP = 270;

/**
 * A rotary control drawn over a native range input, so keyboard, screen readers and form
 * automation keep working. Drag up or down to turn it (hold Shift for fine moves), scroll over
 * it, or double-click to return it to its resting value.
 */
export function DjKnob({ label, ariaLabel, min, max, step, value, rest = min, disabled, display, tone, onChange, children }: {
  label: string;
  ariaLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  /** The value double-click returns to; also where the lit arc starts. */
  rest?: number;
  disabled?: boolean;
  display: ReactNode;
  tone?: "kill" | "active";
  onChange: (value: number) => void;
  children?: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const drag = useRef<{ y: number; value: number } | null>(null);
  const latest = useRef({ value, onChange, disabled, min, max, step });
  latest.current = { value, onChange, disabled, min, max, step };
  const span = max - min || 1;
  const fraction = (Math.min(max, Math.max(min, value)) - min) / span;
  const origin = (Math.min(max, Math.max(min, rest)) - min) / span;

  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const wheel = (event: WheelEvent) => {
      const { disabled, value, min, max, step } = latest.current;
      if (disabled || event.deltaY === 0) return;
      event.preventDefault();
      const ticks = event.deltaY < 0 ? 1 : -1;
      latest.current.onChange(snap(value + ticks * Math.max(step, (max - min) / 50), min, max, step));
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);

  return (
    <div className="dj-knob" data-tone={tone} data-disabled={disabled || undefined}
      style={{
        "--knob-turn": `${fraction * SWEEP - SWEEP / 2}deg`,
        "--knob-from": `${Math.min(fraction, origin) * SWEEP}deg`,
        "--knob-to": `${Math.max(fraction, origin) * SWEEP}deg`,
      } as CSSProperties}>
      <div className="dj-knob-dial">
        <i className="dj-knob-cap" aria-hidden="true" />
        <input ref={input} type="range" aria-label={ariaLabel} min={min} max={max} step={step} value={value} disabled={disabled}
          onChange={(event) => onChange(Number(event.target.value))}
          onDoubleClick={() => { if (!disabled) onChange(rest); }}
          onPointerDown={(event) => {
            if (disabled || event.button !== 0) return;
            // Turn by dragging vertically instead of jumping to the click position.
            event.preventDefault();
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { y: event.clientY, value };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (!start) return;
            const travel = (start.y - event.clientY) / (event.shiftKey ? 600 : 160);
            onChange(snap(start.value + travel * span, min, max, step));
          }}
          onPointerUp={() => { drag.current = null; }}
          onLostPointerCapture={() => { drag.current = null; }} />
      </div>
      <span className="dj-knob-label">{label}</span>
      <output className="dj-knob-value">{display}</output>
      {children}
    </div>
  );
}

function snap(value: number, min: number, max: number, step: number) {
  const stepped = Math.round((value - min) / step) * step + min;
  return Math.min(max, Math.max(min, Number(stepped.toFixed(6))));
}
