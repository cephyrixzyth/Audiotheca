#pragma once
#include "SidecarCore.h"

/**
 * Talks to the Audiotheca API. Every call blocks, so run it off the message thread.
 * The token is kept in memory only: on this computer it is fetched from the server, and a
 * token typed for a remote server is never written into the DAW project.
 */
class LibraryClient {
public:
  struct Result {
    juce::Array<sidecar::Entry> entries;
    juce::String error;
    bool truncated = false;
  };

  void setServer(const juce::String& baseUrl);
  void setToken(const juce::String& token);
  juce::String getServer() const;

  /** Asks a server on this computer for its API token. Returns an error, or an empty string. */
  juce::String connect();
  Result search(const juce::String& query, int limit = 200);

private:
  juce::String get(const juce::String& path, const juce::StringPairArray& params, int& status, juce::String& error);
  juce::String apiBase() const;

  mutable juce::CriticalSection lock;
  juce::String server{"http://127.0.0.1:8787"};
  juce::String token;
};
