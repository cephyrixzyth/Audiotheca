import { useEffect, useRef, useState } from "react";
import { coverUrl } from "../../api/listen";
import { listenPlayer, type PlayerState } from "./player";

export function usePlayerState(): PlayerState {
  const player = listenPlayer();
  const [state, setState] = useState(player.state);
  useEffect(() => player.subscribe(setState), [player]);
  return state;
}

export function Cover({ id, size = 300, label, round }: { id: string; size?: number; label: string; round?: boolean }) {
  const [src, setSrc] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    void coverUrl(id, size).then((url) => alive && setSrc(url)).catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [id, size]);
  const initials = label.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");
  return (
    <div className={`listen-cover${round ? " round" : ""}`} aria-hidden="true">
      {src && !failed ? <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} /> : <span>{initials || "♪"}</span>}
    </div>
  );
}


/** Closes a popover on Escape or a click outside it (clicks on the bar's own buttons toggle it instead). */
export function usePopClose(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node) && !(e.target as HTMLElement).closest(".listen-bar-right")) onClose();
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [onClose]);
  return ref;
}
