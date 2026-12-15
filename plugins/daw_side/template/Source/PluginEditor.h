#pragma once
#include <JuceHeader.h>
#include "PluginProcessor.h"

/**
 * Search the Audiotheca library from inside the DAW. Double-click (or Enter) previews a hit
 * through this track; drag a hit onto the DAW's timeline to use it.
 */
class AudiothecaSidecarEditor : public juce::AudioProcessorEditor,
                                public juce::DragAndDropContainer,
                                private juce::ListBoxModel,
                                private juce::Timer {
public:
  explicit AudiothecaSidecarEditor(AudiothecaSidecarProcessor&);
  ~AudiothecaSidecarEditor() override;
  void paint(juce::Graphics&) override;
  void resized() override;

private:
  // ListBoxModel
  int getNumRows() override { return results.size(); }
  void paintListBoxItem(int row, juce::Graphics&, int width, int height, bool selected) override;
  void listBoxItemDoubleClicked(int row, const juce::MouseEvent&) override { previewRow(row); }
  void returnKeyPressed(int row) override { previewRow(row); }
  juce::var getDragSourceDescription(const juce::SparseSet<int>& rows) override;
  juce::String getTooltipForRow(int row) override;
  // DragAndDropContainer: hand the files to the DAW when the drag leaves the window.
  bool shouldDropFilesWhenDraggedExternally(const juce::DragAndDropTarget::SourceDetails&, juce::StringArray& files, bool& canMoveFiles) override;
  void timerCallback() override;

  void connect();
  void runSearch();
  void previewRow(int row);
  void setStatus(const juce::String& text, bool problem = false);
  void applySettings();
  juce::String localPath(int row) const;

  AudiothecaSidecarProcessor& processor;
  juce::ThreadPool pool{1};
  juce::Label serverLabel{{}, "Server"}, tokenLabel{{}, "Token"}, mapLabel{{}, "Library path"}, mapArrow{{}, "is on this computer at"};
  juce::TextEditor serverField, tokenField, mapServerField, mapLocalField, queryField;
  juce::TextButton connectButton{"Connect"}, searchButton{"Search"}, stopButton{"Stop preview"};
  juce::ToggleButton tempoToggle{"Closest to song tempo first"};
  juce::Label tempoLabel, status;
  juce::ListBox list{"Results", this};
  juce::Array<sidecar::Entry> results;
  double shownBpm = -1.0;
  int searchGeneration = 0;

  JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(AudiothecaSidecarEditor)
};
