import { createContext, useContext } from "react";
import type { AuthState } from "../api/account";

export type AccountContextValue = {
  state: AuthState;
  /** True for the web app; the desktop app is one person's workspace. */
  web: boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
};

const fallback: AccountContextValue = {
  state: { accounts_enabled: false, login_required: false, setup_allowed: false, signed_in: false, user: null },
  web: false,
  refresh: async () => undefined,
  signOut: async () => undefined,
};

export const AccountContext = createContext<AccountContextValue>(fallback);

export function useAccount(): AccountContextValue {
  return useContext(AccountContext);
}
