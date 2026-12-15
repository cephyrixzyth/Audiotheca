#pragma once
#include <JuceHeader.h>

/** Pure helpers shared by the editor and the tests: no UI, no networking. */
namespace sidecar {

/** One library search hit, as the Audiotheca API returns it. */
struct Entry {
  juce::String name;
  juce::String path;
  bool isDir = false;
  juce::int64 size = -1;
  double bpm = 0.0;  // parsed from the name; 0 when the name gives none
};

/**
 * Tempo written in a sample's name: "Loop_120bpm", "128 BPM", "drums-95-Am" and the like.
 * Numbers next to "bpm" win; otherwise a lone 60-200 number between separators counts.
 */
double bpmFromName(const juce::String& name);

/**
 * Maps a path as the Audiotheca server sees it (for example /library/Drums/kick.wav in
 * Docker) to the same file on this computer (for example Z:\Library\Drums\kick.wav).
 */
struct PathMap {
  juce::String serverPrefix;
  juce::String localPrefix;
  juce::String toLocal(const juce::String& serverPath) const;
};

/** Parses /api/browse/search JSON. Directories are dropped; only files can be dragged. */
juce::Array<Entry> parseSearch(const juce::String& json, juce::String& error);

/** Orders hits by how close their tempo is to the host's; hits without a tempo go last. */
void sortByTempo(juce::Array<Entry>& entries, double hostBpm);

/** Audio formats a DAW can take by drag and drop. */
bool isAudioFile(const juce::String& path);

}  // namespace sidecar
