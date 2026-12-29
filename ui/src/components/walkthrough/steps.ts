import { msg } from "../../i18n";
import type { TabId } from "../../types";

export type WalkthroughRole = "admin" | "member";

export interface WalkthroughStep {
  id: string;
  title: string;
  body: string;
  /** Tab to open before the step is shown. */
  tab?: TabId;
  /** CSS selector of the element to highlight; the card is centred when it is missing or off screen. */
  target?: string;
}

export interface WalkthroughContext {
  role: WalkthroughRole;
  /** Sign-in is turned on, so the top bar has an account menu. */
  accounts: boolean;
  /** Sign-in is off but this person may turn it on ("Set up sign-in" in the top bar). */
  canSetUpSignIn: boolean;
  /** The desktop app; it is one person's workspace with no accounts. */
  desktop: boolean;
}

/** Saved per person: prefs sync copies every "audiotheca…" key to the signed-in account. */
export const WALKTHROUGH_STORAGE_KEY = "audiotheca.walkthrough";
/** Bump to offer the walkthrough again after it changes a lot. */
export const WALKTHROUGH_VERSION = 1;
export const OPEN_WALKTHROUGH_EVENT = "audiotheca:open-walkthrough";

export type WalkthroughOutcome = "finished" | "skipped";

export function readWalkthroughRecord(): { version: number; outcome: WalkthroughOutcome } | null {
  try {
    const raw = localStorage.getItem(WALKTHROUGH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { version?: unknown; outcome?: unknown };
    if (typeof parsed.version !== "number") return null;
    return { version: parsed.version, outcome: parsed.outcome === "finished" ? "finished" : "skipped" };
  } catch {
    return null;
  }
}

export function storeWalkthroughOutcome(outcome: WalkthroughOutcome) {
  try {
    localStorage.setItem(WALKTHROUGH_STORAGE_KEY, JSON.stringify({ version: WALKTHROUGH_VERSION, outcome }));
  } catch {
    /* private mode: it is offered again next time */
  }
}

/** Offer the walkthrough on first load until the person finishes or skips this version of it. */
export function shouldOfferWalkthrough(automated = typeof navigator !== "undefined" && navigator.webdriver): boolean {
  // Browser tests drive the app with a webdriver flag set; they open the walkthrough themselves when they need it.
  if (automated) return false;
  const record = readWalkthroughRecord();
  return !record || record.version < WALKTHROUGH_VERSION;
}

export function openWalkthrough() {
  window.dispatchEvent(new CustomEvent(OPEN_WALKTHROUGH_EVENT));
}

/** The steps for one person, in order. Admin steps add setup, live changes and people. */
export function walkthroughSteps(ctx: WalkthroughContext): WalkthroughStep[] {
  const admin = ctx.role === "admin";
  const steps: WalkthroughStep[] = [
    {
      id: "welcome",
      title: msg("Welcome to Audiotheca"),
      body: admin
        ? msg("This short tour shows where everything is and the parts only an admin looks after: library folders, live changes, tools and people. It takes about two minutes.")
        : msg("This short tour shows where everything is: finding sounds, scanning, reviewing results and the Studio. It takes about two minutes."),
    },
    {
      id: "navigation",
      title: msg("The main sections"),
      body: msg("Everything lives in these sections. Hide the labels with Ctrl+\\ for icons only, or Ctrl+Shift+\\ to hide the bar for more room."),
      target: ".workspace-rail .directory-list",
    },
    {
      id: "dashboard",
      title: msg("Dashboard"),
      body: msg("Your library at a glance. Pick a saved scan in the Run list and its counts, trends and pinned views show up here."),
      tab: "dashboard",
      target: ".workspace-masthead",
    },
    {
      id: "library",
      title: msg("Library"),
      body: msg("Search, filter and audition your sounds. Tag them, find similar ones and send them straight to the Studio."),
      tab: "library",
      target: "#workspace-content",
    },
    {
      id: "scan",
      title: msg("Scan"),
      body: admin
        ? msg("Choose a processing flow and start a scan. Scans are dry runs by default, so nothing on disk moves until you approve a live run.")
        : msg("Choose a processing flow and start a scan. Scans are dry runs: they report what they find without moving anything on disk."),
      tab: "scan",
      target: "#workspace-content",
    },
    {
      id: "review",
      title: msg("Review queues"),
      body: msg("Each queue covers one kind of decision: items the scan could not place, duplicates, planned moves, archives, renames and more. Work through them one at a time."),
      tab: "investigation",
      target: ".workspace-sections",
    },
    {
      id: "studio",
      title: msg("Studio"),
      body: msg("Mix and edit in a full workstation, play sets in DJ mode, or step into a 3D room. Studio projects are saved for you alone."),
      tab: "studio",
      target: ".studio-mode-nav",
    },
    {
      id: "search",
      title: msg("Search commands"),
      body: msg("Press Ctrl+K (Cmd+K on a Mac) to jump to any page or run any action by name."),
      target: ".workspace-search",
    },
    {
      id: "theme",
      title: msg("Make it yours"),
      body: msg("Switch the theme and room artwork here. Your choice is remembered for your account."),
      target: ".theme-switcher",
    },
  ];

  if (ctx.accounts) {
    steps.push({
      id: "account",
      title: msg("Your account"),
      body: admin
        ? msg("Change your name and password here, sign out other devices, and open People and access to add people and set their roles.")
        : msg("Change your name and password here or sign out. Your settings and Studio projects belong to your account."),
      target: ".account-trigger",
    });
  }

  if (!admin) {
    steps.push({
      id: "member-limits",
      title: msg("What you can do"),
      body: msg("As a member you can browse, scan, preview and use the Studio. Live changes to the library and managing people are done by an admin, so ask one when a review is ready to apply."),
    });
  }

  if (admin) {
    steps.push(
      {
        id: "library-roots",
        title: msg("Library folders"),
        body: msg("These are the folders Audiotheca may scan. Scans and live moves never reach outside them, so add each library folder here first."),
        target: ".mounted-library",
      },
      {
        id: "live-changes",
        title: msg("Live changes"),
        body: msg("When the review queues look right, come back to Scan, turn on Staging day mode and start a live run to apply the moves, renames and duplicate staging. Only admins can make live changes."),
        tab: "scan",
        target: "#workspace-content",
      },
      {
        id: "system",
        title: msg("System"),
        body: msg("Look after the install here: Environment checks the tools, Automation holds schedules and notifications shared by everyone, and Security checks installers for malware."),
        tab: "environment",
        target: ".workspace-sections",
      },
    );
    if (!ctx.accounts && ctx.canSetUpSignIn && !ctx.desktop) {
      steps.push({
        id: "set-up-sign-in",
        title: msg("Share it safely"),
        body: msg("Before others use this Audiotheca, set up sign-in. Everyone then signs in, keeps their own settings and projects, and only admins can change the library."),
        target: ".account-trigger.setup",
      });
    }
  }

  steps.push({
    id: "done",
    title: msg("You're all set"),
    body: msg("The Help section has step-by-step guides for every part of the app. You can take this tour again any time from Help or with Ctrl+K."),
    tab: "help",
    target: ".manual-index",
  });
  return steps;
}
