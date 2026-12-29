import { useEffect, useState } from "react";
import { useAccount } from "../account/AccountContext";
import { fetchLanguageSettings, saveDefaultLanguage } from "../api/account";
import {
  readLanguagePref, serverDefaultLanguage, setLanguagePref, setServerDefaultLanguage, t, useLanguage,
} from "../i18n";
import { LANGUAGES, languageInfo, normalizeLanguage, type LanguageCode } from "../i18n/languages";

/** "Español (México) — Spanish (Mexico)": the native name first, so people find their own language in any UI language. */
export function languageLabel(code: LanguageCode): string {
  const info = languageInfo(code);
  return info.native === info.english ? info.native : `${info.native} — ${info.english}`;
}

const FOLLOW = "";

/**
 * Language settings: everyone picks their own (saved with their account), and an
 * admin picks the default for people who haven't, which the sign-in page uses too.
 */
export function LanguagePanel() {
  useLanguage();
  const { state } = useAccount();
  const admin = state.user?.role === "admin";
  const [own, setOwn] = useState<LanguageCode | null>(readLanguagePref);
  const [serverDefault, setServerDefault] = useState<LanguageCode>(serverDefaultLanguage);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    fetchLanguageSettings()
      .then((settings) => {
        if (!live) return;
        const code = normalizeLanguage(settings.default_language);
        if (code) {
          setServerDefault(code);
          void setServerDefaultLanguage(code);
        }
      })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);

  const chooseOwn = (value: string) => {
    const code = normalizeLanguage(value);
    setOwn(code);
    setError("");
    setNote("");
    void setLanguagePref(code);
  };

  const chooseDefault = (value: string) => {
    const code = normalizeLanguage(value);
    if (!code) return;
    setError("");
    setNote("");
    saveDefaultLanguage(code)
      .then((saved) => {
        const next = normalizeLanguage(saved.default_language) ?? code;
        setServerDefault(next);
        void setServerDefaultLanguage(next);
        setNote(t("Default language saved."));
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };

  return (
    <div className="look-panel language-panel">
      <div className="look-row">
        <label className="look-field">
          <span>{t("Your language")}</span>
          <select className="field-input" value={own ?? FOLLOW} onChange={(event) => chooseOwn(event.target.value)}>
            <option value={FOLLOW}>{t("Default for everyone ({language})", { language: languageInfo(serverDefault).native })}</option>
            {LANGUAGES.map((language) => <option key={language.code} value={language.code} lang={language.code}>{languageLabel(language.code)}</option>)}
          </select>
          <small className="look-hint">{t("Saved with your account, so it follows you to other browsers.")}</small>
        </label>
        {admin && (
          <label className="look-field">
            <span>{t("Default for everyone")}</span>
            <select className="field-input" value={serverDefault} onChange={(event) => chooseDefault(event.target.value)}>
              {LANGUAGES.map((language) => <option key={language.code} value={language.code} lang={language.code}>{languageLabel(language.code)}</option>)}
            </select>
            <small className="look-hint">{t("Used by the sign-in page and by everyone who hasn't picked their own language. Only admins can change it.")}</small>
          </label>
        )}
      </div>
      <p className="look-hint">{t("Names, file paths, tags and other things you type are never translated. Some pages are still being translated and show English for now.")}</p>
      {error && <p className="account-error" role="alert">{error}</p>}
      {note && <p className="account-ok" role="status">{note}</p>}
    </div>
  );
}
