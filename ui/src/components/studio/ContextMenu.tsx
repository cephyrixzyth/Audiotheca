/**
 * Right-click menus for the Studio: one menu at a time, opened where the
 * pointer is (or under the focused element for Shift+F10 and the Menu key),
 * with separators, headings, check marks, shortcuts and submenus.
 */
import * as Menu from "@radix-ui/react-dropdown-menu";
import type { MouseEvent as ReactMouseEvent } from "react";
import "./contextMenu.css";

export type MenuItem =
  | {
      kind?: "item";
      label: string;
      onSelect?: () => void;
      /** Shown on the right, such as "Ctrl+D". */
      shortcut?: string;
      /** A toggle: shows a check mark when true. */
      checked?: boolean;
      disabled?: boolean;
      danger?: boolean;
      /** Opens a submenu instead of running an action. */
      items?: MenuItem[];
    }
  | { kind: "separator" }
  | { kind: "label"; label: string };

export type MenuState = { x: number; y: number; label: string; items: MenuItem[]; returnFocus?: HTMLElement | null };

export const SEPARATOR: MenuItem = { kind: "separator" };

/**
 * Where a menu opens for a contextmenu event. A keyboard-opened menu has no
 * pointer position, so it opens under the element instead.
 */
export function menuPoint(e: ReactMouseEvent | MouseEvent): { x: number; y: number } {
  if (e.clientX || e.clientY) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement | null)?.getBoundingClientRect?.();
  return r ? { x: r.left + 8, y: r.top + Math.min(r.height, 24) } : { x: 0, y: 0 };
}

/** Drops leading, trailing and doubled separators left behind by items that were filtered out. */
export function tidy(items: (MenuItem | false | null | undefined)[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const item of items) {
    if (!item) continue;
    if (item.kind === "separator" && (!out.length || out[out.length - 1].kind === "separator")) continue;
    out.push(item);
  }
  while (out.length && out[out.length - 1].kind === "separator") out.pop();
  return out;
}

/** The item at the same place in a rebuilt menu: the same label, and the same one of any that share it. */
function sameItem(items: MenuItem[], label: string, nth: number) {
  return items.filter((x) => x.kind !== "separator" && x.kind !== "label" && x.label === label)[nth];
}

/**
 * A menu whose items act on the project as it is when they are picked. A menu can stay open
 * while a take, a render or an automation pass changes the project, and an item built from the
 * older project would undo that. Picking one builds the menu again and runs the matching item;
 * it does nothing when that item is gone, turned off, or already switched the other way.
 */
export function liveMenu(build: () => MenuItem[]): MenuItem[] {
  const wrap = (items: MenuItem[], fresh: () => MenuItem[]): MenuItem[] => {
    const seen = new Map<string, number>();
    return items.map((item) => {
      if (item.kind === "separator" || item.kind === "label") return item;
      const nth = seen.get(item.label) ?? 0;
      seen.set(item.label, nth + 1);
      const now = () => {
        const found = sameItem(fresh(), item.label, nth);
        return found && found.kind !== "separator" && found.kind !== "label" ? found : undefined;
      };
      if (item.items) return { ...item, items: wrap(item.items, () => now()?.items ?? []) };
      return {
        ...item,
        onSelect: () => {
          const found = now();
          if (found && !found.disabled && found.checked === item.checked) found.onSelect?.();
        },
      };
    });
  };
  return wrap(build(), build);
}

function Entries({ items }: { items: MenuItem[] }) {
  return (
    <>
      {items.map((item, i) => {
        if (item.kind === "separator") return <Menu.Separator key={i} className="studio-menu-separator" />;
        if (item.kind === "label")
          return (
            <Menu.Label key={i} className="studio-menu-label">
              {item.label}
            </Menu.Label>
          );
        if (item.items) {
          return (
            <Menu.Sub key={i}>
              <Menu.SubTrigger className="studio-menu-item" disabled={item.disabled || !item.items.length}>
                <span className="studio-menu-check" aria-hidden="true" />
                <span className="studio-menu-text">{item.label}</span>
                <span className="studio-menu-more" aria-hidden="true">
                  ▸
                </span>
              </Menu.SubTrigger>
              <Menu.Portal>
                <Menu.SubContent className="studio-menu" sideOffset={2} alignOffset={-4} collisionPadding={8}>
                  <Entries items={item.items} />
                </Menu.SubContent>
              </Menu.Portal>
            </Menu.Sub>
          );
        }
        const body = (
          <>
            <span className="studio-menu-check" aria-hidden="true">
              {item.checked ? "✓" : ""}
            </span>
            <span className="studio-menu-text">{item.label}</span>
            {item.shortcut && <kbd className="studio-menu-key">{item.shortcut}</kbd>}
          </>
        );
        const cls = "studio-menu-item" + (item.danger ? " is-danger" : "");
        return item.checked !== undefined ? (
          <Menu.CheckboxItem key={i} className={cls} checked={item.checked} disabled={item.disabled} onSelect={() => item.onSelect?.()}>
            {body}
          </Menu.CheckboxItem>
        ) : (
          <Menu.Item key={i} className={cls} disabled={item.disabled} onSelect={() => item.onSelect?.()}>
            {body}
          </Menu.Item>
        );
      })}
    </>
  );
}

export function ContextMenu({ menu, close }: { menu: MenuState | null; close: () => void }) {
  if (!menu) return null;
  return (
    <Menu.Root
      // A new position is a new menu, so it opens fresh where the pointer is.
      key={menu.x + "," + menu.y + "," + menu.label}
      open
      modal
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <Menu.Trigger asChild>
        <button type="button" className="studio-menu-anchor" style={{ left: menu.x, top: menu.y }} aria-hidden="true" tabIndex={-1} />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content
          className="studio-menu"
          side="bottom"
          align="start"
          sideOffset={2}
          collisionPadding={8}
          aria-label={menu.label}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            menu.returnFocus?.focus({ preventScroll: true });
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <Entries items={menu.items} />
        </Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
