#pragma once
#include <JuceHeader.h>
#include "HostCore.h"

/**
 * Line protocol on stdin/stdout. Each request is one JSON object per line:
 *   {"id": 1, "cmd": "ping" | "scan" | "list" | "render" | "edit" | "quit", ...}
 * Each answer is one line with the same id: {"id": 1, "ok": true, ...} or {"id": 1, "ok": false, "error": "..."}.
 * Progress arrives as {"event": "scan", "file": "..."} lines without an id.
 *
 * scan   {"rescan": bool, "paths": [folders]}       -> {"plugins": [...]}
 * list   {}                                          -> {"plugins": [...]}
 * render {"chain": [ref], "input": path | null, "output": path, "sampleRate", "length", "tail", "bpm", "notes": [{pitch, velocity, time, length}]}
 *                                                    -> {"output", "seconds", "sampleRate", "latency"}
 * edit   {"plugin": ref, "title": "..."}             -> opens the plugin's window; answers {"state"} when it closes
 * close-editor {"edit": id of the edit request}     -> closes that window (the edit request then answers)
 */
class Protocol {
public:
  Protocol(HostCore& core, std::function<void(const juce::String&)> write);
  /** Handles one request line. Work runs on a pool thread; windows on the message thread. */
  void handle(const juce::String& line);
  /** True once a quit request arrived. */
  std::atomic<bool> quitting{false};

  static RenderJob parseRender(const juce::var& request);

private:
  void reply(const juce::var& id, juce::var body);
  void fail(const juce::var& id, const juce::String& error);
  void openEditor(const juce::var& id, const PluginRef& ref, const juce::String& title);

  HostCore& core;
  std::function<void(const juce::String&)> write;
  juce::ThreadPool pool{2};
  juce::OwnedArray<juce::DocumentWindow> windows;
};
