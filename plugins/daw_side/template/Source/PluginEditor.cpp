#include "PluginEditor.h"

namespace {
const juce::Colour background{0xff16181d}, panel{0xff1f232b}, accent{0xff3ddc97}, text{0xffe6e8ec}, dim{0xff9aa3b2}, warn{0xffffb454};

juce::String sizeText(juce::int64 bytes) {
  if (bytes < 0) return {};
  if (bytes < 1024 * 1024) return juce::String(bytes / 1024.0, 1) + " KB";
  return juce::String(bytes / (1024.0 * 1024.0), 1) + " MB";
}
}  // namespace

AudiothecaSidecarEditor::AudiothecaSidecarEditor(AudiothecaSidecarProcessor& p)
    : juce::AudioProcessorEditor(&p), processor(p) {
  setResizable(true, true);
  setResizeLimits(420, 320, 1400, 1200);
  setSize(560, 460);

  for (auto* label : {&serverLabel, &tokenLabel, &mapLabel, &mapArrow, &tempoLabel, &status}) {
    label->setColour(juce::Label::textColourId, dim);
    addAndMakeVisible(label);
  }
  serverField.setText(processor.client.getServer(), false);
  serverField.setTooltip("Where Audiotheca runs, for example http://127.0.0.1:8787 or http://nas:8787");
  tokenField.setPasswordCharacter(0x2022);
  tokenField.setTextToShowWhenEmpty("fetched on Connect, or paste for a remote server", dim);
  tokenField.setTooltip("Kept in memory only; never saved in the DAW project");
  mapServerField.setTextToShowWhenEmpty("/library", dim);
  mapServerField.setText(processor.settings.getProperty("mapServer", "").toString(), false);
  mapLocalField.setTextToShowWhenEmpty("leave empty when the paths are the same", dim);
  mapLocalField.setText(processor.settings.getProperty("mapLocal", "").toString(), false);
  queryField.setTextToShowWhenEmpty("Search the library (at least 2 letters)", dim);
  queryField.setText(processor.settings.getProperty("query", "").toString(), false);
  queryField.onReturnKey = [this] { runSearch(); };
  for (auto* field : {&serverField, &tokenField, &mapServerField, &mapLocalField, &queryField}) {
    field->setColour(juce::TextEditor::backgroundColourId, panel);
    field->setColour(juce::TextEditor::textColourId, text);
    field->onFocusLost = [this] { applySettings(); };
    addAndMakeVisible(field);
  }
  tempoToggle.setToggleState(static_cast<bool>(processor.settings.getProperty("tempoSort", true)), juce::dontSendNotification);
  tempoToggle.onClick = [this] {
    applySettings();
    if (tempoToggle.getToggleState()) sidecar::sortByTempo(results, processor.hostBpm());
    list.updateContent();
    list.repaint();
  };
  connectButton.onClick = [this] { connect(); };
  searchButton.onClick = [this] { runSearch(); };
  stopButton.onClick = [this] { processor.stopPreview(); };
  for (auto* button : {&connectButton, &searchButton, &stopButton}) {
    button->setColour(juce::TextButton::buttonColourId, panel);
    addAndMakeVisible(button);
  }
  addAndMakeVisible(tempoToggle);
  list.setColour(juce::ListBox::backgroundColourId, panel);
  list.setRowHeight(26);
  list.setMultipleSelectionEnabled(true);
  addAndMakeVisible(list);
  setStatus("Search, double-click to preview on this track, drag onto the timeline to use.");
  startTimerHz(4);
}

AudiothecaSidecarEditor::~AudiothecaSidecarEditor() {
  stopTimer();
  pool.removeAllJobs(true, 4000);
}

void AudiothecaSidecarEditor::applySettings() {
  processor.client.setServer(serverField.getText());
  if (tokenField.getText().isNotEmpty()) processor.client.setToken(tokenField.getText());
  processor.settings.setProperty("mapServer", mapServerField.getText().trim(), nullptr);
  processor.settings.setProperty("mapLocal", mapLocalField.getText().trim(), nullptr);
  processor.settings.setProperty("query", queryField.getText().trim(), nullptr);
  processor.settings.setProperty("tempoSort", tempoToggle.getToggleState(), nullptr);
}

void AudiothecaSidecarEditor::setStatus(const juce::String& message, bool problem) {
  status.setText(message, juce::dontSendNotification);
  status.setColour(juce::Label::textColourId, problem ? warn : dim);
}

void AudiothecaSidecarEditor::connect() {
  applySettings();
  setStatus("Connecting...");
  juce::Component::SafePointer<AudiothecaSidecarEditor> safe(this);
  auto* client = &processor.client;
  pool.addJob([safe, client] {
    const auto error = client->connect();
    juce::MessageManager::callAsync([safe, error] {
      if (safe == nullptr) return;
      if (error.isEmpty()) safe->setStatus("Connected to " + safe->processor.client.getServer());
      else safe->setStatus(error, true);
    });
  });
}

void AudiothecaSidecarEditor::runSearch() {
  applySettings();
  const auto query = queryField.getText().trim();
  if (query.length() < 2) {
    setStatus("Type at least 2 letters to search.", true);
    return;
  }
  setStatus("Searching for \"" + query + "\"...");
  const int generation = ++searchGeneration;
  juce::Component::SafePointer<AudiothecaSidecarEditor> safe(this);
  auto* client = &processor.client;
  pool.addJob([safe, client, query, generation] {
    auto result = client->search(query);
    juce::MessageManager::callAsync([safe, result, generation]() mutable {
      if (safe == nullptr || generation != safe->searchGeneration) return;
      if (result.error.isNotEmpty()) {
        safe->setStatus(result.error, true);
        return;
      }
      safe->results = std::move(result.entries);
      if (safe->tempoToggle.getToggleState()) sidecar::sortByTempo(safe->results, safe->processor.hostBpm());
      safe->list.updateContent();
      safe->list.deselectAllRows();
      safe->list.repaint();
      auto message = juce::String(safe->results.size()) + " file" + (safe->results.size() == 1 ? "" : "s");
      if (result.truncated) message += " (more on the server: narrow the search)";
      safe->setStatus(message);
    });
  });
}

juce::String AudiothecaSidecarEditor::localPath(int row) const {
  if (!juce::isPositiveAndBelow(row, results.size())) return {};
  sidecar::PathMap map{mapServerField.getText(), mapLocalField.getText()};
  return map.toLocal(results.getReference(row).path);
}

void AudiothecaSidecarEditor::previewRow(int row) {
  const juce::File file(localPath(row));
  if (!file.existsAsFile()) {
    setStatus("Not found on this computer: " + file.getFullPathName() + ". Set the library path mapping.", true);
    return;
  }
  if (!processor.preview(file)) setStatus("Cannot play " + file.getFileName() + " (unsupported format).", true);
  else setStatus("Previewing " + file.getFileName());
}

void AudiothecaSidecarEditor::paintListBoxItem(int row, juce::Graphics& g, int width, int height, bool selected) {
  if (!juce::isPositiveAndBelow(row, results.size())) return;
  const auto& entry = results.getReference(row);
  if (selected) g.fillAll(accent.withAlpha(0.22f));
  g.setColour(text);
  g.setFont(14.0f);
  const int right = 150;
  g.drawText(entry.name, 8, 0, width - right - 12, height, juce::Justification::centredLeft, true);
  g.setColour(dim);
  g.setFont(12.0f);
  juce::String meta = sizeText(entry.size);
  if (entry.bpm > 0.0) meta = juce::String(entry.bpm, std::abs(entry.bpm - std::round(entry.bpm)) < 0.05 ? 0 : 1) + " BPM   " + meta;
  g.drawText(meta, width - right, 0, right - 8, height, juce::Justification::centredRight, false);
}

juce::String AudiothecaSidecarEditor::getTooltipForRow(int row) {
  return localPath(row);
}

juce::var AudiothecaSidecarEditor::getDragSourceDescription(const juce::SparseSet<int>& rows) {
  juce::StringArray files;
  for (int i = 0; i < rows.size(); ++i)
    if (sidecar::isAudioFile(localPath(rows[i]))) files.add(localPath(rows[i]));
  return files.isEmpty() ? juce::var() : juce::var(files.joinIntoString("\n"));
}

bool AudiothecaSidecarEditor::shouldDropFilesWhenDraggedExternally(const juce::DragAndDropTarget::SourceDetails& details,
                                                                   juce::StringArray& files, bool& canMoveFiles) {
  canMoveFiles = false;  // the DAW must copy or reference; never move library files
  for (const auto& path : juce::StringArray::fromLines(details.description.toString()))
    if (juce::File(path).existsAsFile()) files.add(path);
  if (files.isEmpty()) setStatus("Those files are not on this computer. Set the library path mapping.", true);
  return !files.isEmpty();
}

void AudiothecaSidecarEditor::timerCallback() {
  const double bpm = processor.hostBpm();
  if (std::abs(bpm - shownBpm) > 0.01) {
    shownBpm = bpm;
    tempoLabel.setText(bpm > 0.0 ? "Song tempo " + juce::String(bpm, 1) + " BPM" : "Song tempo unknown", juce::dontSendNotification);
  }
  stopButton.setEnabled(processor.previewing());
}

void AudiothecaSidecarEditor::paint(juce::Graphics& g) {
  g.fillAll(background);
  g.setColour(accent);
  g.setFont(juce::Font(16.0f, juce::Font::bold));
  g.drawText("Audiotheca", 12, 8, 200, 22, juce::Justification::centredLeft);
}

void AudiothecaSidecarEditor::resized() {
  auto area = getLocalBounds().reduced(12);
  area.removeFromTop(26);
  auto row = [&area](int h) { auto r = area.removeFromTop(h); area.removeFromTop(6); return r; };

  auto server = row(26);
  serverLabel.setBounds(server.removeFromLeft(56));
  connectButton.setBounds(server.removeFromRight(84));
  server.removeFromRight(6);
  auto tokenArea = server.removeFromRight(server.getWidth() / 2);
  serverField.setBounds(server.withTrimmedRight(6));
  tokenLabel.setBounds(tokenArea.removeFromLeft(48));
  tokenField.setBounds(tokenArea);

  auto map = row(26);
  mapLabel.setBounds(map.removeFromLeft(88));
  auto half = (map.getWidth() - 150) / 2;
  mapServerField.setBounds(map.removeFromLeft(half));
  mapArrow.setBounds(map.removeFromLeft(150));
  mapLocalField.setBounds(map);

  auto search = row(28);
  searchButton.setBounds(search.removeFromRight(84));
  search.removeFromRight(6);
  queryField.setBounds(search);

  auto options = row(24);
  stopButton.setBounds(options.removeFromRight(110));
  tempoLabel.setBounds(options.removeFromRight(170));
  tempoToggle.setBounds(options);

  status.setBounds(area.removeFromBottom(22));
  area.removeFromBottom(4);
  list.setBounds(area);
}
