#pragma once
#include <JuceHeader.h>

/** A plugin in a chain, as Studio stores it in the project. */
struct PluginRef {
  juce::String id;        // PluginDescription::createIdentifierString()
  juce::String format;    // "VST3", "AudioUnit", "LV2"
  juce::String path;      // fileOrIdentifier, to find the plugin again on another computer
  juce::String name;
  juce::String state;     // getStateInformation, base64 (JUCE MemoryBlock encoding)
  bool bypass = false;

  static PluginRef fromVar(const juce::var& v);
  juce::var toVar() const;
};

struct RenderNote {
  int pitch = 60;
  float velocity = 0.8f;
  double time = 0.0;    // seconds from the render start
  double length = 0.25;
};

struct RenderJob {
  juce::Array<PluginRef> chain;
  juce::File input;     // audio to process; empty for an instrument render
  juce::File output;    // 32-bit float WAV written here
  double sampleRate = 48000.0;
  double length = 0.0;  // seconds of input to render when there is no input file (instrument)
  double tail = 2.0;    // seconds rendered after the input ends (reverb and delay tails)
  double bpm = 120.0;
  juce::Array<RenderNote> notes;
};

/**
 * Finds, loads and runs plugins. Plugin instances are created and destroyed on the message
 * thread (some formats require it); render() runs the audio on the calling thread.
 */
class HostCore {
public:
  explicit HostCore(juce::File cacheFolder);

  /** Known plugins, scanning the default folders (plus `extraPaths`) when asked or when nothing is cached. */
  juce::var scan(bool rescan, const juce::StringArray& extraPaths, std::function<void(const juce::String&)> progress);
  juce::var listKnown() const;

  /** Message thread only. */
  std::unique_ptr<juce::AudioPluginInstance> create(const PluginRef& ref, double sampleRate, int blockSize, juce::String& error);

  /** Any thread but the message thread. Returns {"ok", "output", "latency", "seconds"} or {"ok": false, "error"}. */
  juce::var render(const RenderJob& job);

  static juce::String encodeState(juce::AudioPluginInstance&);
  static void applyState(juce::AudioPluginInstance&, const juce::String& base64);
  static juce::var describe(const juce::PluginDescription&);

  /** Runs fn on the message thread and waits for it (or runs it directly when already there). */
  static void onMessageThread(std::function<void()> fn);

  juce::AudioPluginFormatManager formats;
  juce::KnownPluginList known;

private:
  juce::File cache, knownFile, pedalFile;
  juce::CriticalSection scanLock;
  void saveKnown();
};
