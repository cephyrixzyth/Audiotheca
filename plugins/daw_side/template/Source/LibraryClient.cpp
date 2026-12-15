#include "LibraryClient.h"

void LibraryClient::setServer(const juce::String& baseUrl) {
  const juce::ScopedLock sl(lock);
  auto trimmed = baseUrl.trim().trimCharactersAtEnd("/");
  if (trimmed.endsWith("/api")) trimmed = trimmed.dropLastCharacters(4);
  if (trimmed != server) token.clear();
  server = trimmed;
}

void LibraryClient::setToken(const juce::String& t) {
  const juce::ScopedLock sl(lock);
  token = t.trim();
}

juce::String LibraryClient::getServer() const {
  const juce::ScopedLock sl(lock);
  return server;
}

juce::String LibraryClient::apiBase() const {
  const juce::ScopedLock sl(lock);
  return server + "/api";
}

juce::String LibraryClient::get(const juce::String& path, const juce::StringPairArray& params, int& status, juce::String& error) {
  juce::URL url(apiBase() + path);
  for (const auto& key : params.getAllKeys()) url = url.withParameter(key, params[key]);
  juce::String headers;
  {
    const juce::ScopedLock sl(lock);
    if (token.isNotEmpty()) headers = "Authorization: Bearer " + token + "\r\n";
  }
  status = 0;
  auto options = juce::URL::InputStreamOptions(juce::URL::ParameterHandling::inAddress)
                     .withExtraHeaders(headers)
                     .withConnectionTimeoutMs(8000)
                     .withStatusCode(&status);
  auto stream = url.createInputStream(options);
  if (stream == nullptr) {
    error = "Cannot reach Audiotheca at " + getServer() + ". Is it running?";
    return {};
  }
  return stream->readEntireStreamAsString();
}

juce::String LibraryClient::connect() {
  int status = 0;
  juce::String error;
  const auto body = get("/auth/token", {}, status, error);
  if (error.isNotEmpty()) return error;
  if (status == 403)
    return "This server only hands out its token to apps on its own computer. Paste the API token instead.";
  const auto parsed = juce::JSON::parse(body);
  const auto t = parsed["token"].toString();
  if (status != 200 || t.isEmpty()) return "Unexpected answer from the server (HTTP " + juce::String(status) + ").";
  setToken(t);
  return {};
}

LibraryClient::Result LibraryClient::search(const juce::String& query, int limit) {
  Result result;
  juce::StringPairArray params;
  params.set("q", query);
  params.set("limit", juce::String(limit));
  int status = 0;
  const auto body = get("/browse/search", params, status, result.error);
  if (result.error.isNotEmpty()) return result;
  if (status == 401) {
    result.error = "The server wants a token. Press Connect, or paste the API token.";
    return result;
  }
  result.entries = sidecar::parseSearch(body, result.error);
  result.truncated = static_cast<bool>(juce::JSON::parse(body)["truncated"]);
  return result;
}
