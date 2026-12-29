import { useEffect, useState, type FormEvent } from "react";
import {
  changePassword,
  createUser,
  deleteUser,
  editUser,
  listUsers,
  signOutOtherDevices,
  updateProfile,
  type ManagedUser,
} from "../api/account";
import { Button, Dialog, DropdownMenu, type DropdownItem } from "../ui";
import { LoadingStatus } from "../ui/LoadingStatus";
import { useAccount } from "./AccountContext";
import { SetupForm } from "./AuthGate";
import { useConfirm } from "../components/ReviewWorkbench";

import { t } from "../i18n";
type Open = "" | "account" | "people" | "setup";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The account button in the top bar: who is signed in, their settings, people, sign out. */
export function AccountMenu() {
  const { state, web, signOut, refresh } = useAccount();
  const [open, setOpen] = useState<Open>("");
  const user = state.user;
  if (!web || !user) return null;

  if (!state.accounts_enabled) {
    if (!state.setup_allowed) return null;
    return (
      <>
        <button type="button" className="account-trigger setup" onClick={() => setOpen("setup")} title={t("Ask everyone to sign in and give each person their own saved work")} aria-label={t("Set up sign-in")}>
          <span className="account-setup-long">{t("Set up sign-in")}</span><span className="account-setup-short" aria-hidden="true">{t("Sign-in")}</span>
        </button>
        <Dialog
          open={open === "setup"}
          onOpenChange={(o) => setOpen(o ? "setup" : "")}
          title={t("Set up sign-in")}
          description={t("Create the admin account. From then on everyone opening this Audiotheca in a browser signs in, and each person keeps their own settings and Studio projects. Your current settings move into this account.")}
        >
          <div className="account-dialog-body">
            <SetupForm submitLabel={t("Create admin account")} codeRequired={Boolean(state.setup_code_required)} onDone={() => { setOpen(""); void refresh(); }} />
          </div>
        </Dialog>
      </>
    );
  }

  if (user.kind !== "user") return null;
  const name = user.display_name || user.username;
  const items: DropdownItem[] = [
    { id: "who", label: <span><strong>{name}</strong><br /><small>{user.username} · {user.role === "admin" ? t("Admin") : t("Member")}</small></span>, disabled: true },
    { id: "account", label: "Your account…", onSelect: () => setOpen("account") },
    ...(user.role === "admin" ? [{ id: "people", label: "People and access…", onSelect: () => setOpen("people") }] : []),
    { id: "signout", label: "Sign out", tone: "danger" as const, onSelect: () => void signOut() },
  ];
  return (
    <>
      <DropdownMenu
        ariaLabel={t("Account")}
        items={items}
        trigger={
          <button type="button" className="account-trigger" aria-label={t("Account: {name}", { name })}>
            <span className="account-avatar" aria-hidden="true">{name.slice(0, 1)}</span>
            <span>{name}</span>
          </button>
        }
      />
      <Dialog open={open === "account"} onOpenChange={(o) => setOpen(o ? "account" : "")} title={t("Your account")} description={t("Signed in as {name}.", { name: user.username })}>
        <YourAccount initialName={name} onSaved={() => void refresh()} />
      </Dialog>
      <Dialog open={open === "people"} onOpenChange={(o) => setOpen(o ? "people" : "")} title={t("People and access")}
        description={t("Everyone gets their own settings and Studio projects. Members can browse, scan, preview and use the Studio; only admins can make live changes to the library or manage people.")}>
        {open === "people" && <People selfId={user.id} />}
      </Dialog>
    </>
  );
}

function YourAccount({ initialName, onSaved }: { initialName: string; onSaved: () => void }) {
  const [displayName, setDisplayName] = useState(initialName);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const run = async (work: () => Promise<string>) => {
    setError("");
    setNote("");
    try {
      setNote(await work());
    } catch (e) {
      setError(message(e));
    }
  };
  const saveName = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await updateProfile(displayName);
      onSaved();
      return t("Name saved.");
    });
  };
  const savePassword = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError(t("The two new passwords don't match."));
    void run(async () => {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      return t("Password changed. Other devices were signed out.");
    });
  };
  return (
    <div className="account-dialog-body">
      <form className="account-form account-section" onSubmit={saveName}>
        <h3>{t("Name")}</h3>
        <div className="form-row">
          <label>{t("Shown as")}<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} /></label>
          <Button type="submit">{t("Save name")}</Button>
        </div>
      </form>
      <form className="account-form account-section" onSubmit={savePassword}>
        <h3>{t("Password")}</h3>
        <label>{t("Current password")}<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
        <div className="form-row">
          <label>{t("New password")}<input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required /></label>
          <label>{t("New password again")}<input type="password" autoComplete="new-password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></label>
        </div>
        <div><Button type="submit">{t("Change password")}</Button></div>
      </form>
      <div className="account-section">
        <h3>{t("Devices")}</h3>
        <p className="account-note">{t("Signed in somewhere you no longer use? Sign out everywhere except this browser.")}</p>
        <div><Button onClick={() => void run(async () => { const r = await signOutOtherDevices(); return r.ended ? t("Other sessions signed out: {count}.", { count: r.ended }) : t("No other sessions were signed in."); })}>{t("Sign out other devices")}</Button></div>
      </div>
      {error && <p className="account-error" role="alert">{error}</p>}
      {note && <p className="account-ok" role="status">{note}</p>}
    </div>
  );
}

function People({ selfId }: { selfId: number | null }) {
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [users, setUsers] = useState<ManagedUser[] | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [resetFor, setResetFor] = useState<number | null>(null);
  const [resetPw, setResetPw] = useState("");
  const [form, setForm] = useState({ display_name: "", username: "", password: "", role: "member" as "admin" | "member" });
  const reload = () => listUsers().then(setUsers, (e) => setError(message(e)));
  useEffect(() => {
    void reload();
  }, []);
  const act = async (work: () => Promise<unknown>, done: string) => {
    setError("");
    setNote("");
    try {
      await work();
      setNote(done);
      await reload();
    } catch (e) {
      setError(message(e));
    }
  };
  const add = (e: FormEvent) => {
    e.preventDefault();
    void act(async () => {
      await createUser(form);
      setForm({ display_name: "", username: "", password: "", role: "member" });
    }, t("Added {name}. Give them their username and password; they can change the password after signing in.", { name: form.username }));
  };
  return (
    <div className="account-dialog-body">
      {confirmDialog}
      <section className="account-section">
        <h3>{t("People")}</h3>
        {!users ? <p className="account-note"><LoadingStatus>{t("Loading people…")}</LoadingStatus></p> : (
          <ul className="people-list">
            {users.map((u) => (
              <li key={u.id}>
                <span className="who">
                  <strong>{u.display_name}{u.id === selfId ? t(" (you)") : ""}</strong>
                  <small>{u.username}{u.disabled ? t(" · can't sign in") : ""}{u.last_login_at ? t(" · last signed in {date}", { date: new Date(u.last_login_at * 1000).toLocaleDateString() }) : t(" · never signed in")}</small>
                </span>
                <select aria-label={t("Role for {name}", { name: u.username })} value={u.role} onChange={(e) => void act(() => editUser(u.id, { role: e.target.value as "admin" | "member" }), e.target.value === "admin" ? t("{name} is now an admin.", { name: u.username }) : t("{name} is now a member.", { name: u.username }))}>
                  <option value="member">{t("Member")}</option>
                  <option value="admin">{t("Admin")}</option>
                </select>
                <Button size="sm" onClick={() => { setResetFor(resetFor === u.id ? null : u.id); setResetPw(""); }}>{t("Set password")}</Button>
                {u.id !== selfId && (
                  <Button size="sm" onClick={() => void act(() => editUser(u.id, { disabled: !u.disabled }), u.disabled ? t("{name} can sign in again.", { name: u.username }) : t("{name} can no longer sign in.", { name: u.username }))}>
                    {u.disabled ? t("Allow sign-in") : t("Block sign-in")}
                  </Button>
                )}
                {u.id !== selfId && (
                  <Button size="sm" variant="danger" onClick={() => {
                    confirm({ title: t("Delete {name}?", { name: u.username }), detail: t("Their saved settings and Studio projects on the server are deleted too."), action: t("Delete user"), danger: true, run: () => act(() => deleteUser(u.id), t("Deleted {name}.", { name: u.username })) });
                  }}>{t("Delete")}</Button>
                )}
                {resetFor === u.id && (
                  <form className="account-form form-row" style={{ flexBasis: "100%" }} onSubmit={(e) => {
                    e.preventDefault();
                    void act(() => editUser(u.id, { password: resetPw }), t("New password set for {name}. They were signed out everywhere.", { name: u.username })).then(() => setResetFor(null));
                  }}>
                    <label>{t("New password for {name}", { name: u.username })}<input type="password" autoFocus required minLength={8} autoComplete="new-password" value={resetPw} onChange={(e) => setResetPw(e.target.value)} /></label>
                    <Button type="submit" size="sm" variant="primary">{t("Save password")}</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <form className="account-form account-section" onSubmit={add}>
        <h3>{t("Add a person")}</h3>
        <div className="form-row">
          <label>{t("Name")}<input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
          <label>{t("Username")}<input required minLength={3} maxLength={32} autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        </div>
        <div className="form-row">
          <label>{t("Password")}<input required minLength={8} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          <label>{t("Role")}
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as "admin" | "member" })}>
              <option value="member">{t("Member")}</option>
              <option value="admin">{t("Admin")}</option>
            </select>
          </label>
        </div>
        <div><Button type="submit" variant="primary">{t("Add person")}</Button></div>
      </form>
      {error && <p className="account-error" role="alert">{error}</p>}
      {note && <p className="account-ok" role="status">{note}</p>}
    </div>
  );
}
