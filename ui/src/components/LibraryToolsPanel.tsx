import { useState } from "react";
import { useAccount } from "../account/AccountContext";
import { Tabs } from "../ui";
import { CueView, MidiView, PacksView, PresetsView } from "./libraryTools/FileViews";
import { ListeningView, OffsiteView, UpdatesView } from "./libraryTools/ServiceViews";
import { AnalysisView, LookupView, RenameView, UcsView } from "./libraryTools/TaggingViews";
import "./LibraryHealthPanel.css";
import "./LibraryToolsPanel.css";

import { t } from "../i18n";
export function LibraryToolsPanel() {
  const [view, setView] = useState("lookup");
  const { state } = useAccount();
  const admin = !state.accounts_enabled || state.user?.role === "admin";
  return (
    <div className="review-workspace library-health library-tools">
      <Tabs
        value={view}
        onValueChange={setView}
        aria-label={t("Library tool views")}
        items={[
          { value: "lookup", label: "Album lookup" },
          { value: "analysis", label: "Tempo and key" },
          { value: "rename", label: "Rename from tags" },
          { value: "cue", label: "CUE sheets" },
          { value: "ucs", label: "UCS editor" },
          { value: "packs", label: "Sample packs" },
          { value: "midi", label: "MIDI files" },
          { value: "presets", label: "Presets" },
          { value: "listening", label: "Listening" },
          { value: "updates", label: "Plugin updates" },
          ...(admin ? [{ value: "offsite", label: "Offsite copies" }] : []),
        ]}
      />
      {view === "lookup" && <LookupView />}
      {view === "analysis" && <AnalysisView />}
      {view === "rename" && <RenameView />}
      {view === "cue" && <CueView />}
      {view === "ucs" && <UcsView />}
      {view === "packs" && <PacksView />}
      {view === "midi" && <MidiView />}
      {view === "presets" && <PresetsView />}
      {view === "listening" && <ListeningView />}
      {view === "updates" && <UpdatesView />}
      {view === "offsite" && admin && <OffsiteView />}
    </div>
  );
}
