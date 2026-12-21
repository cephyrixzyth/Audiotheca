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
        <button type="button" className="account-trigger setup" onClick={() => setOpen("setup")} title="Ask everyone to sign in and give each person their own saved work" aria-label="Set up sign-in">
          <span className="account-setup-long">Set up sign-in</span><span className="account-setup-short" aria-hidden="true">Sign-in</span>
        </button>
        <Dialog
          open={open === "setup"}
          onOpenChange={(o) => setOpen(o ? "setup" : "")}
          title="Set up sign-in"
          description="Create the admin account. From then on everyone opening this Audiotheca in a browser signs in, and each person keeps their own settings and Studio projects. Your current settings move into this account."
        >
          <div className="account-dialog-body">
            <SetupForm submitLabel="Create admin account" codeRequired={Boolean(state.setup_code_required)} onDone={() => { setOpen(""); void refresh(); }} />
          </div>
        </Dialog>
      </>
    );
  }

  if (user.kind !== "user") return null;
  const name = user.display_name || user.username;
  const items: DropdownItem[] = [
    { id: "who", label: <span><strong>{name}</strong><br /><small>{user.username} · {user.role === "admin" ? "Admin" : "Member"}</small></span>, disabled: true },
    { id: "account", label: "Your account…", onSelect: () => setOpen("account") },
    ...(user.role === "admin" ? [{ id: "people", label: "People and access…", onSelect: () => setOpen("people") }] : []),
    { id: "signout", label: "Sign out", tone: "danger" as const, onSelect: () => void signOut() },
  ];
  return (
    <>
      <DropdownMenu
        ariaLabel="Account"
        items={items}
        trigger={
          <button type="button" className="account-trigger" aria-label={"Account: " + name}>
            <span className="account-avatar" aria-hidden="true">{name.slice(0, 1)}</span>
            <span>{name}</span>
          </button>
        }
      />
      <Dialog open={open === "account"} onOpenChange={(o) => setOpen(o ? "account" : "")} title="Your account" description={`Signed in as ${user.username}.`}>
        <YourAccount initialName={name} onSaved={() => void refresh()} />
      </Dialog>
      <Dialog open={open === "people"} onOpenChange={(o) => setOpen(o ? "people" : "")} title="People and access"
        description="Everyone gets their own settings and Studio projects. Members can browse, scan, preview and use the Studio; only admins can make live changes to the library or manage people.">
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
      return "Name saved.";
    });
  };
  const savePassword = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) return setError("The two new passwords don't match.");
    void run(async () => {
      await changePassword(current, next);
      setCurrent("");
      setNext("");
      setConfirm("");
      return "Password changed. Other devices were signed out.";
    });
  };
  return (
    <div className="account-dialog-body">
      <form className="account-form account-section" onSubmit={saveName}>
        <h3>Name</h3>
        <div className="form-row">
          <label>Shown as<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={64} /></label>
          <Button type="submit">Save name</Button>
        </div>
      </form>
      <form className="account-form account-section" onSubmit={savePassword}>
        <h3>Password</h3>
        <label>Current password<input type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required /></label>
        <div className="form-row">
          <label>New password<input type="password" autoComplete="new-password" minLength={8} value={next} onChange={(e) => setNext(e.target.value)} required /></label>
          <label>New password again<input type="password" autoComplete="new-password" minLength={8} value={confirm} onChange={(e) => setConfirm(e.target.value)} required /></label>
        </div>
        <div><Button type="submit">Change password</Button></div>
      </form>
      <div className="account-section">
        <h3>Devices</h3>
        <p className="account-note">Signed in somewhere you no longer use? Sign out everywhere except this browser.</p>
        <div><Button onClick={() => void run(async () => { const r = await signOutOtherDevices(); return r.ended ? `Signed out ${r.ended} other session${r.ended === 1 ? "" : "s"}.` : "No other sessions were signed in."; })}>Sign out other devices</Button></div>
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
    }, `Added ${form.username}. Give them their username and password; they can change the password after signing in.`);
  };
  return (
    <div className="account-dialog-body">
      {confirmDialog}
      <section className="account-section">
        <h3>People</h3>
        {!users ? <p className="account-note"><LoadingStatus>Loading people…</LoadingStatus></p> : (
          <ul className="people-list">
            {users.map((u) => (
              <li key={u.id}>
                <span className="who">
                  <strong>{u.display_name}{u.id === selfId ? " (you)" : ""}</strong>
                  <small>{u.username}{u.disabled ? " · can't sign in" : ""}{u.last_login_at ? " · last signed in " + new Date(u.last_login_at * 1000).toLocaleDateString() : " · never signed in"}</small>
                </span>
                <select aria-label={"Role for " + u.username} value={u.role} onChange={(e) => void act(() => editUser(u.id, { role: e.target.value as "admin" | "member" }), `${u.username} is now ${e.target.value === "admin" ? "an admin" : "a member"}.`)}>
                  <option value="member">Member</option>
                  <option value="admin">Admin</option>
                </select>
                <Button size="sm" onClick={() => { setResetFor(resetFor === u.id ? null : u.id); setResetPw(""); }}>Set password</Button>
                {u.id !== selfId && (
                  <Button size="sm" onClick={() => void act(() => editUser(u.id, { disabled: !u.disabled }), u.disabled ? `${u.username} can sign in again.` : `${u.username} can no longer sign in.`)}>
                    {u.disabled ? "Allow sign-in" : "Block sign-in"}
                  </Button>
                )}
                {u.id !== selfId && (
                  <Button size="sm" variant="danger" onClick={() => {
                    confirm({ title: `Delete ${u.username}?`, detail: "Their saved settings and Studio projects on the server are deleted too.", action: "Delete user", danger: true, run: () => act(() => deleteUser(u.id), `Deleted ${u.username}.`) });
                  }}>Delete</Button>
                )}
                {resetFor === u.id && (
                  <form className="account-form form-row" style={{ flexBasis: "100%" }} onSubmit={(e) => {
                    e.preventDefault();
                    void act(() => editUser(u.id, { password: resetPw }), `New password set for ${u.username}. They were signed out everywhere.`).then(() => setResetFor(null));
                  }}>
                    <label>New password for {u.username}<input type="password" autoFocus required minLength={8} autoComplete="new-password" value={resetPw} onChange={(e) => setResetPw(e.target.value)} /></label>
                    <Button type="submit" size="sm" variant="primary">Save password</Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <form className="account-form account-section" onSubmit={add}>
        <h3>Add a person</h3>
        <div className="form-row">
          <label>Name<input value={form.display_name} onChange={(e) => setForm({ ...form, display_name: e.target.value })} /></label>
          <label>Username<input required minLength={3} maxLength={32} autoComplete="off" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value })} /></label>
        </div>
        <div className="form-row">
          <label>Password<input required minLength={8} type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></label>
          <label>Role
            <select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as "admin" | "member" })}>
              <option value="member">Member</option>
              <option value="admin">Admin</option>
            </select>
          </label>
        </div>
        <div><Button type="submit" variant="primary">Add person</Button></div>
      </form>
      {error && <p className="account-error" role="alert">{error}</p>}
      {note && <p className="account-ok" role="status">{note}</p>}
    </div>
  );
}
