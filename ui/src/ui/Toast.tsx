import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "./Button";
import styles from "./Toast.module.css";

import { t } from "../i18n";
export interface ToastOptions {
  message: string;
  tone?: "info" | "success" | "error";
  /** Shown as an Undo button; the toast closes after it runs. */
  undo?: () => void | Promise<void>;
  /** Milliseconds before the toast closes on its own (default 6000, 10000 with undo). */
  duration?: number;
}

interface ToastEntry extends ToastOptions { id: number }

const ToastContext = createContext<((options: ToastOptions) => void) | null>(null);

/** Shows short confirmations after saves and decisions, with an optional Undo. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastEntry[]>([]);
  const next = useRef(1);
  const dismiss = useCallback((id: number) => setToasts(list => list.filter(t => t.id !== id)), []);
  const show = useCallback((options: ToastOptions) => {
    const id = next.current++;
    setToasts(list => [...list.slice(-2), { ...options, id }]);
  }, []);
  return <ToastContext.Provider value={show}>
    {children}
    <div className={styles.region} role="status" aria-live="polite" aria-label={t("Notifications")}>
      {toasts.map(t => <ToastItem key={t.id} toast={t} dismiss={dismiss} />)}
    </div>
  </ToastContext.Provider>;
}

function ToastItem({ toast, dismiss }: { toast: ToastEntry; dismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const duration = toast.duration ?? (toast.undo ? 10_000 : 6_000);
  useEffect(() => {
    if (paused) return;
    const timer = window.setTimeout(() => dismiss(toast.id), duration);
    return () => window.clearTimeout(timer);
  }, [paused, duration, dismiss, toast.id]);
  return <div className={`${styles.toast} ${styles[toast.tone ?? "info"]}`}
    onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)}
    onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
    <span className={styles.message}>{toast.message}</span>
    {toast.undo && <Button size="sm" variant="secondary" onClick={() => { void Promise.resolve(toast.undo?.()).finally(() => dismiss(toast.id)); }}>{t("Undo")}</Button>}
    <Button size="sm" variant="ghost" aria-label={t("Dismiss notification")} onClick={() => dismiss(toast.id)}>×</Button>
  </div>;
}

/** Returns a function that shows a toast; a no-op outside the provider (tests, isolated panels). */
export function useToast(): (options: ToastOptions) => void {
  const show = useContext(ToastContext);
  return useMemo(() => show ?? (() => undefined), [show]);
}
