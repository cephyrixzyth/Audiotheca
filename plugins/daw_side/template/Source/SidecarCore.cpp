#include "SidecarCore.h"

namespace sidecar {

namespace {
bool plausible(double bpm) { return bpm >= 60.0 && bpm <= 200.0; }

/** Splits a name into runs of digits and runs of letters, lower-cased; separators drop out. */
juce::StringArray tokens(const juce::String& name) {
  juce::StringArray out;
  juce::String current;
  int kind = 0;  // 1 digits, 2 letters
  for (auto c : name.toLowerCase()) {
    const int k = juce::CharacterFunctions::isDigit(c) ? 1 : juce::CharacterFunctions::isLetter(c) ? 2 : (c == '.' && kind == 1 ? 1 : 0);
    if (k != kind && current.isNotEmpty()) {
      out.add(current);
      current.clear();
    }
    if (k != 0) current += juce::String::charToString(c);
    else if (current.isNotEmpty()) { out.add(current); current.clear(); }
    kind = k;
  }
  if (current.isNotEmpty()) out.add(current);
  return out;
}
}  // namespace

double bpmFromName(const juce::String& name) {
  const auto stem = name.upToLastOccurrenceOf(".", false, false).isNotEmpty() ? name.upToLastOccurrenceOf(".", false, false) : name;
  const auto parts = tokens(stem);
  for (int i = 0; i < parts.size(); ++i) {
    if (parts[i] != "bpm") continue;
    if (i > 0 && plausible(parts[i - 1].getDoubleValue())) return parts[i - 1].getDoubleValue();
    if (i + 1 < parts.size() && plausible(parts[i + 1].getDoubleValue())) return parts[i + 1].getDoubleValue();
  }
  double found = 0.0;
  int count = 0;
  for (const auto& p : parts) {
    if (!p.containsOnly("0123456789.")) continue;
    const double v = p.getDoubleValue();
    if (plausible(v) && p.length() >= 2) { found = v; ++count; }
  }
  return count == 1 ? found : 0.0;
}

juce::String PathMap::toLocal(const juce::String& serverPath) const {
  const auto server = serverPrefix.trim();
  const auto local = localPrefix.trim();
  if (server.isEmpty() || local.isEmpty()) return serverPath;
  const auto norm = [](juce::String s) { return s.replaceCharacter('\\', '/').trimCharactersAtEnd("/"); };
  const auto from = norm(server);
  const auto path = norm(serverPath);
  if (!(path == from || path.startsWith(from + "/"))) return serverPath;
  auto mapped = norm(local) + path.substring(from.length());
  if (juce::File::getSeparatorChar() == '\\') mapped = mapped.replaceCharacter('/', '\\');
  return mapped;
}

bool isAudioFile(const juce::String& path) {
  static const juce::StringArray exts{".wav", ".wave", ".aif", ".aiff", ".flac", ".mp3", ".ogg", ".m4a", ".caf", ".w64", ".rx2", ".rex"};
  const auto lower = path.toLowerCase();
  for (const auto& e : exts)
    if (lower.endsWith(e)) return true;
  return false;
}

juce::Array<Entry> parseSearch(const juce::String& json, juce::String& error) {
  juce::Array<Entry> out;
  const auto root = juce::JSON::parse(json);
  if (!root.isObject()) {
    error = "The server sent something that is not a search result.";
    return out;
  }
  if (root.hasProperty("detail")) {
    error = root["detail"].toString();
    return out;
  }
  const auto* entries = root["entries"].getArray();
  if (entries == nullptr) {
    error = "The search result has no entries.";
    return out;
  }
  for (const auto& e : *entries) {
    if (static_cast<bool>(e["is_dir"])) continue;
    Entry entry;
    entry.name = e["name"].toString();
    entry.path = e["path"].toString();
    entry.size = e["size"].isVoid() ? -1 : static_cast<juce::int64>(e["size"]);
    entry.bpm = bpmFromName(entry.name);
    if (entry.path.isNotEmpty()) out.add(entry);
  }
  return out;
}

void sortByTempo(juce::Array<Entry>& entries, double hostBpm) {
  struct ByTempo {
    double host;
    int compareElements(const Entry& a, const Entry& b) const {
      const auto distance = [this](const Entry& e) {
        if (e.bpm <= 0.0) return 1.0e9;
        // Half and double time mix as well as the same tempo.
        return juce::jmin(std::abs(e.bpm - host), std::abs(e.bpm * 2.0 - host), std::abs(e.bpm / 2.0 - host));
      };
      const double da = distance(a), db = distance(b);
      if (std::abs(da - db) > 1.0e-9) return da < db ? -1 : 1;
      return a.name.compareNatural(b.name);
    }
  } comparator{hostBpm};
  entries.sort(comparator, true);
}

}  // namespace sidecar
