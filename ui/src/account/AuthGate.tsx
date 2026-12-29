import { Fragment, useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { fetchAuthState, setUpFirstAdmin, signIn, signOut as apiSignOut, type AuthState } from "../api/account";
import { LOGIN_REQUIRED_EVENT } from "../api/http";
import { isTauri } from "../platform";
import { bootstrapTheme } from "../themes/themeEngine";
import { applyLabelMode } from "../utils/labelMode";
import { applyLookPrefs } from "../utils/lookPrefs";
import { LoadingStatus } from "../ui/LoadingStatus";
import { applyLanguage, setServerDefaultLanguage, useLanguage, useT } from "../i18n";
import { Button } from "../ui";
import { AccountContext } from "./AccountContext";
import { forgetAccountOnSignOut, hydrateAccount } from "./prefsSync";
import "./account.css";

const DESKTOP_STATE: AuthState = {
  accounts_enabled: false,
  login_required: false,
  setup_allowed: false,
  signed_in: false,
  user: { kind: "local", id: null, username: "", display_name: "This computer", role: "admin", owner: true },
};

/** Used when the service cannot be reached at all: the app opens with its offline parts. */
const OFFLINE_STATE: AuthState = {
  accounts_enabled: false,
  login_required: false,
  setup_allowed: false,
  signed_in: false,
  user: null,
};

type Phase = "loading" | "signin" | "ready" | "error";

/**
 * Decides whether the app can open: on the web, once accounts are set up, people
 * sign in first and their own settings are loaded before anything renders.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const web = !isTauri();
  const [state, setState] = useState<AuthState>(DESKTOP_STATE);
  const [phase, setPhase] = useState<Phase>(web ? "loading" : "ready");
  const [error, setError] = useState("");
  const t = useT();
  const language = useLanguage();

  const load = useCallback(async () => {
    if (!web) {
      await applyLanguage();
      return;
    }
    try {
      const next = await fetchAuthState();
      setState(next);
      if (next.login_required && !next.signed_in) {
        await setServerDefaultLanguage(next.default_language);
        setPhase("signin");
        return;
      }
      if (next.user) await hydrateAccount(next.user);
      // After hydrating, so the person's own saved language is the one shown.
      await setServerDefaultLanguage(next.default_language);
      bootstrapTheme();
      applyLabelMode();
      applyLookPrefs();
      setPhase("ready");
    } catch (e) {
      // No answer at all (service down, offline): open the app anyway, the way it
      // was before accounts existed. Nothing private is reachable without the
      // service, the offline help still works, and the first request that needs
      // a sign-in brings the sign-in screen back through LOGIN_REQUIRED_EVENT.
      if (e instanceof TypeError) {
        setState(OFFLINE_STATE);
        void applyLanguage();
        bootstrapTheme();
        setPhase("ready");
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
      setPhase("error");
    }
  }, [web]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!web) return;
    const expired = () => void load();
    window.addEventListener(LOGIN_REQUIRED_EVENT, expired);
    return () => window.removeEventListener(LOGIN_REQUIRED_EVENT, expired);
  }, [web, load]);

  const signOut = useCallback(async () => {
    await forgetAccountOnSignOut();
    await apiSignOut();
    // Start clean so nothing of the previous person stays in memory.
    window.location.reload();
  }, []);

  if (phase === "loading") {
    return (
      <main className="signin-page">
        <LoadingStatus>{t("Opening Audiotheca…")}</LoadingStatus>
      </main>
    );
  }
  if (phase === "error") {
    return (
      <main className="signin-page">
        <div className="signin-card">
          <Brand />
          <p role="alert">{t("Could not reach the Audiotheca service.")} {error}</p>
          <Button onClick={() => { setPhase("loading"); void load(); }}>{t("Try again")}</Button>
        </div>
      </main>
    );
  }
  if (phase === "signin") return <SignInScreen state={state} onSignedIn={() => { setPhase("loading"); void load(); }} />;
  return (
    <AccountContext.Provider value={{ state, web, refresh: load, signOut }}>
      {/* A new language redraws the whole app, so every page picks up the new words. */}
      <Fragment key={language}>{children}</Fragment>
    </AccountContext.Provider>
  );
}

function Brand() {
  return (
    <div className="signin-brand">
      <img src={import.meta.env.BASE_URL + "logo.png"} alt="" />
      <h1>Audiotheca</h1>
    </div>
  );
}

function SignInScreen({ state, onSignedIn }: { state: AuthState; onSignedIn: () => void }) {
  const setup = state.setup_allowed && !state.accounts_enabled;
  const t = useT();
  return (
    <main className="signin-page">
      <div className="signin-card">
        <Brand />
        {setup ? (
          <>
            <h2>{t("Create the admin account")}</h2>
            <p>{t("This Audiotheca asks everyone to sign in. Make the first account now; it can add other people and change the library.")}</p>
            <SetupForm onDone={onSignedIn} codeRequired={Boolean(state.setup_code_required)} />
          </>
        ) : (
          <>
            <h2>{t("Sign in")}</h2>
            <p>{t("Sign in to open your library, settings and Studio projects.")}</p>
            <SignInForm onDone={onSignedIn} />
          </>
        )}
      </div>
    </main>
  );
}

function SignInForm({ onDone }: { onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = useT();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await signIn(username, password);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }
  return (
    <form className="account-form" onSubmit={submit}>
      <label>
        {t("Username")}
        <input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
      </label>
      <label>
        {t("Password")}
        <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
      </label>
      {error && <p className="account-error" role="alert">{error}</p>}
      <Button type="submit" variant="primary" block disabled={busy}>{busy ? t("Signing in…") : t("Sign in")}</Button>
      <p className="account-note">{t("Forgot your password? Ask an admin of this Audiotheca to set a new one.")}</p>
    </form>
  );
}

export function SetupForm({
  onDone,
  submitLabel,
  codeRequired = false,
}: {
  onDone: () => void;
  submitLabel?: string;
  codeRequired?: boolean;
}) {
  const [setupCode, setSetupCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = useT();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError(t("The two passwords don't match."));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await setUpFirstAdmin(username, password, displayName, setupCode);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }
  return (
    <form className="account-form" onSubmit={submit}>
      {codeRequired && (
        <label>
          {t("Setup code")}
          <input
            autoFocus
            autoComplete="one-time-code"
            spellCheck={false}
            value={setupCode}
            onChange={(e) => setSetupCode(e.target.value)}
            placeholder="ABCDE-FGHJK"
            required
          />
          <small className="account-hint">
            {t("Only someone who can read the server log can make the first admin. Find the code with")}{" "}
            <code>docker logs audiotheca 2&gt;&amp;1 | grep -i "setup code"</code> {t("(or the container's Logs view in Unraid).")}
          </small>
        </label>
      )}
      <label>
        {t("Your name")}
        <input autoFocus={!codeRequired} autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={t("Shown in the app")} />
      </label>
      <label>
        {t("Username")}
        <input autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} maxLength={32} />
      </label>
      <label>
        {t("Password")}
        <input type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} />
      </label>
      <label>
        {t("Password again")}
        <input type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required minLength={8} />
      </label>
      {error && <p className="account-error" role="alert">{error}</p>}
      <Button type="submit" variant="primary" block disabled={busy}>{busy ? t("Creating…") : submitLabel ?? t("Create account and sign in")}</Button>
    </form>
  );
}
