import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { t } from "../i18n";
/**
 * Opens a panel in its own browser window. The panel stays the same React tree, so it stays live;
 * the window copies the page's styles and theme attributes and follows later changes. Closing
 * the window, or the main page, returns the panel to its place.
 */
export function usePanelWindow(id: string, title: string) {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const [blocked, setBlocked] = useState(false);
  const popup = useRef<Window | null>(null);

  const close = useCallback(() => {
    popup.current?.close();
    popup.current = null;
    setTarget(null);
  }, []);

  const open = useCallback(() => {
    if (popup.current && !popup.current.closed) {
      popup.current.focus();
      return;
    }
    const win = window.open("", `audiotheca-panel-${id}`, "popup,width=760,height=560");
    if (!win) {
      setBlocked(true);
      return;
    }
    setBlocked(false);
    popup.current = win;
    const doc = win.document;
    doc.title = `${title} · Audiotheca`;
    const copyHead = () => {
      doc.head.querySelectorAll("[data-copied-style]").forEach((node) => node.remove());
      document.head.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
        const copy = node.cloneNode(true) as HTMLElement;
        if (copy instanceof HTMLLinkElement) copy.href = (node as HTMLLinkElement).href;
        copy.dataset.copiedStyle = "";
        doc.head.append(copy);
      });
    };
    const copyRoot = () => {
      const from = document.documentElement;
      const to = doc.documentElement;
      for (const name of Array.from(to.getAttributeNames())) if (!from.hasAttribute(name)) to.removeAttribute(name);
      for (const name of from.getAttributeNames()) to.setAttribute(name, from.getAttribute(name) ?? "");
    };
    copyHead();
    copyRoot();
    doc.body.className = "panel-window";
    doc.body.replaceChildren();
    const root = doc.createElement("main");
    root.className = "panel-window-root";
    doc.body.append(root);
    const rootWatch = new MutationObserver(copyRoot);
    rootWatch.observe(document.documentElement, { attributes: true });
    const headWatch = new MutationObserver(copyHead);
    headWatch.observe(document.head, { childList: true, subtree: true, characterData: true });
    win.addEventListener("pagehide", () => {
      rootWatch.disconnect();
      headWatch.disconnect();
      popup.current = null;
      setTarget(null);
    });
    setTarget(root);
  }, [id, title]);

  useEffect(() => {
    const closeAll = () => popup.current?.close();
    window.addEventListener("pagehide", closeAll);
    return () => {
      window.removeEventListener("pagehide", closeAll);
      closeAll();
    };
  }, []);

  return { open, close, isOpen: target != null, target, blocked, dismissBlocked: () => setBlocked(false) };
}

export type PanelWindow = ReturnType<typeof usePanelWindow>;

/** Renders the panel body here, or in its own window with a note left in its place. */
export function PanelWindowSlot({ window: panelWindow, title, children }: { window: PanelWindow; title: string; children: ReactNode }) {
  if (panelWindow.target) {
    return (
      <>
        <p className="panel-window-note" role="status">
          {t("{title} is open in its own window.", { title })}{" "}
          <button type="button" className="panel-window-return" onClick={panelWindow.close}>{t("Bring it back")}</button>
        </p>
        {createPortal(<div className="panel-window-body"><h1 className="panel-window-title">{title}</h1>{children}</div>, panelWindow.target)}
      </>
    );
  }
  return (
    <>
      {panelWindow.blocked && (
        <p className="panel-window-note" role="alert">
          {t("The browser blocked a new window, so {title} stays here. Allow pop-ups for Audiotheca to open panels in their own window.", { title })}{" "}
          <button type="button" className="panel-window-return" onClick={panelWindow.dismissBlocked}>{t("Dismiss")}</button>
        </p>
      )}
      {children}
    </>
  );
}
