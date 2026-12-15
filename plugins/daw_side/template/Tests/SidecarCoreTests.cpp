// Checks for the sidecar's pure helpers. Exit code is the number of failures.
#include "../Source/LibraryClient.h"
#include <cmath>
#include <iostream>

static int failures = 0;
static void check(bool ok, const char* what) {
  if (!ok) {
    ++failures;
    std::cerr << "FAIL: " << what << "\n";
  }
}

static bool near(double a, double b) { return std::abs(a - b) < 1e-9; }

int main() {
  using namespace sidecar;
  check(near(bpmFromName("Loop_120bpm_Am.wav"), 120.0), "bpm suffix");
  check(near(bpmFromName("128 BPM Drums.wav"), 128.0), "bpm with space");
  check(near(bpmFromName("BPM95 Shaker.aif"), 95.0), "bpm prefix");
  check(near(bpmFromName("drums-174-full.wav"), 174.0), "lone number");
  check(near(bpmFromName("Kick 01.wav"), 0.0), "track number is not a tempo");
  check(near(bpmFromName("Pad 808 C3.wav"), 0.0), "out of range");
  check(near(bpmFromName("Groove 90 take 110.wav"), 0.0), "two candidates is ambiguous");
  check(near(bpmFromName("Break 87.5bpm.wav"), 87.5), "decimal tempo");

  PathMap map{"/library", juce::File::getSeparatorChar() == '\\' ? "Z:\\Library" : "/Volumes/Library"};
  const auto sep = juce::String::charToString(juce::File::getSeparatorChar());
  check(map.toLocal("/library/Drums/kick.wav") == map.localPrefix + sep + "Drums" + sep + "kick.wav", "maps prefix");
  check(map.toLocal("/libraryX/kick.wav") == "/libraryX/kick.wav", "does not map a sibling folder");
  check(PathMap{}.toLocal("/a/b.wav") == "/a/b.wav", "empty map is identity");

  juce::String error;
  auto entries = parseSearch(R"({"entries":[{"name":"Kits","path":"/l/Kits","is_dir":true,"size":null},
    {"name":"Loop 120bpm.wav","path":"/l/Loop 120bpm.wav","is_dir":false,"size":2048},
    {"name":"Loop 90bpm.wav","path":"/l/Loop 90bpm.wav","is_dir":false,"size":null},
    {"name":"Hit.wav","path":"/l/Hit.wav","is_dir":false,"size":10}],"truncated":false})", error);
  check(error.isEmpty() && entries.size() == 3, "parses files and drops folders");
  check(entries[0].size == 2048 && entries[1].size == -1, "sizes");
  sortByTempo(entries, 178.0);
  check(entries[0].name == "Loop 90bpm.wav", "double time counts as close");
  check(entries[2].name == "Hit.wav", "no tempo sorts last");
  parseSearch(R"({"detail":"Invalid or missing API token"})", error);
  check(error == "Invalid or missing API token", "server error detail");
  check(isAudioFile("/x/a.WAV") && !isAudioFile("/x/a.txt"), "audio extensions");

  // Live check against a running server: SIDECAR_API=http://127.0.0.1:8787 SIDECAR_QUERY=kick
  const auto api = juce::SystemStats::getEnvironmentVariable("SIDECAR_API", {});
  if (api.isNotEmpty()) {
    LibraryClient client;
    client.setServer(api);
    const auto connectError = client.connect();
    check(connectError.isEmpty(), "connects and fetches the token");
    if (connectError.isNotEmpty()) std::cerr << connectError << "\n";
    const auto found = client.search(juce::SystemStats::getEnvironmentVariable("SIDECAR_QUERY", "wav"));
    check(found.error.isEmpty() && !found.entries.isEmpty(), "live search returns files");
    std::cout << "live search: " << found.entries.size() << " files" << (found.error.isNotEmpty() ? " error: " + found.error : juce::String()) << "\n";
    for (int i = 0; i < juce::jmin(3, found.entries.size()); ++i) std::cout << "  " << found.entries[i].path << "\n";
  }

  std::cout << (failures ? "FAILED" : "all sidecar checks passed") << "\n";
  return failures;
}
