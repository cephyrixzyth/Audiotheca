#include "Protocol.h"

Protocol::Protocol(HostCore& c, std::function<void(const juce::String&)> w) : core(c), write(std::move(w)) {}

void Protocol::reply(const juce::var& id, juce::var body) {
  if (auto* o = body.getDynamicObject()) {
    o->setProperty("id", id);
    if (!o->hasProperty("ok")) o->setProperty("ok", true);
  }
  write(juce::JSON::toString(body, true));
}

void Protocol::fail(const juce::var& id, const juce::String& error) {
  auto* o = new juce::DynamicObject();
  o->setProperty("ok", false);
  o->setProperty("error", error);
  reply(id, juce::var(o));
}

RenderJob Protocol::parseRender(const juce::var& r) {
  RenderJob job;
  if (auto* chain = r["chain"].getArray())
    for (const auto& ref : *chain) job.chain.add(PluginRef::fromVar(ref));
  const auto input = r["input"].toString();
  if (input.isNotEmpty() && juce::File::isAbsolutePath(input)) job.input = juce::File(input);
  job.output = juce::File(r["output"].toString());
  if (!r["sampleRate"].isVoid()) job.sampleRate = static_cast<double>(r["sampleRate"]);
  if (!r["length"].isVoid()) job.length = static_cast<double>(r["length"]);
  if (!r["tail"].isVoid()) job.tail = static_cast<double>(r["tail"]);
  if (!r["bpm"].isVoid()) job.bpm = juce::jlimit(20.0, 400.0, static_cast<double>(r["bpm"]));
  if (auto* notes = r["notes"].getArray())
    for (const auto& n : *notes) {
      RenderNote note;
      note.pitch = static_cast<int>(n["pitch"]);
      note.velocity = n["velocity"].isVoid() ? 0.8f : static_cast<float>(static_cast<double>(n["velocity"]));
      note.time = static_cast<double>(n["time"]);
      note.length = static_cast<double>(n["length"]);
      job.notes.add(note);
    }
  return job;
}

void Protocol::handle(const juce::String& line) {
  const auto request = juce::JSON::parse(line);
  const auto id = request["id"];
  const auto cmd = request["cmd"].toString();
  if (!request.isObject() || cmd.isEmpty()) {
    fail(id, "Not a request: " + line.substring(0, 80));
    return;
  }
  if (cmd == "ping") {
    auto* o = new juce::DynamicObject();
    o->setProperty("version", ProjectInfo::versionString);
    juce::StringArray names;
    for (auto* f : core.formats.getFormats()) names.add(f->getName());
    o->setProperty("formats", names.joinIntoString(","));
    reply(id, juce::var(o));
  } else if (cmd == "list") {
    auto* o = new juce::DynamicObject();
    o->setProperty("plugins", core.listKnown());
    reply(id, juce::var(o));
  } else if (cmd == "scan") {
    juce::StringArray paths;
    if (auto* a = request["paths"].getArray())
      for (const auto& p : *a) paths.add(p.toString());
    const bool rescan = static_cast<bool>(request["rescan"]);
    pool.addJob([this, id, paths, rescan] {
      auto list = core.scan(rescan, paths, [this](const juce::String& file) {
        auto* e = new juce::DynamicObject();
        e->setProperty("event", "scan");
        e->setProperty("file", file);
        write(juce::JSON::toString(juce::var(e), true));
      });
      auto* o = new juce::DynamicObject();
      o->setProperty("plugins", list);
      reply(id, juce::var(o));
    });
  } else if (cmd == "render") {
    auto job = parseRender(request);
    if (job.output == juce::File() || !juce::File::isAbsolutePath(request["output"].toString())) {
      fail(id, "render needs an absolute output path");
      return;
    }
    pool.addJob([this, id, job] {
      auto result = core.render(job);
      reply(id, result);
    });
  } else if (cmd == "edit") {
    const auto ref = PluginRef::fromVar(request["plugin"]);
    const auto title = request["title"].toString();
    juce::MessageManager::callAsync([this, id, ref, title] { openEditor(id, ref, title); });
  } else if (cmd == "close-editor") {
    // Closes the window an earlier edit request opened; that request then answers with the state.
    const auto target = request["edit"].toString();
    juce::MessageManager::callAsync([this, id, target] {
      for (auto* w : windows)
        if (w->getProperties()["request"].toString() == target) {
          w->closeButtonPressed();
          reply(id, juce::var(new juce::DynamicObject()));
          return;
        }
      fail(id, "No open plugin window for request " + target);
    });
  } else if (cmd == "quit") {
    quitting = true;
    reply(id, juce::var(new juce::DynamicObject()));
    juce::MessageManager::callAsync([] { juce::JUCEApplicationBase::quit(); });
  } else {
    fail(id, "Unknown command: " + cmd);
  }
}

namespace {
/** A plugin's own window. Closing it reports the plugin's state back to Studio. */
class EditorWindow : public juce::DocumentWindow {
public:
  EditorWindow(const juce::String& title, std::unique_ptr<juce::AudioPluginInstance> p, std::function<void(EditorWindow*)> closed)
      : juce::DocumentWindow(title, juce::Colours::black, juce::DocumentWindow::closeButton), plugin(std::move(p)), onClosed(std::move(closed)) {
    setUsingNativeTitleBar(true);
    juce::AudioProcessorEditor* editor = plugin->hasEditor() ? plugin->createEditorIfNeeded() : nullptr;
    if (editor == nullptr) editor = new juce::GenericAudioProcessorEditor(*plugin);
    setContentOwned(editor, true);
    setResizable(editor->isResizable(), false);
    setAlwaysOnTop(true);
    centreWithSize(getWidth(), getHeight());
    setVisible(true);
    toFront(true);
  }
  ~EditorWindow() override { clearContentComponent(); }
  void closeButtonPressed() override { onClosed(this); }
  std::unique_ptr<juce::AudioPluginInstance> plugin;

private:
  std::function<void(EditorWindow*)> onClosed;
};
}  // namespace

void Protocol::openEditor(const juce::var& id, const PluginRef& ref, const juce::String& title) {
  juce::String error;
  auto plugin = core.create(ref, 48000.0, 512, error);
  if (plugin == nullptr) {
    fail(id, error);
    return;
  }
  plugin->prepareToPlay(48000.0, 512);
  auto* window = new EditorWindow(title.isNotEmpty() ? title : ref.name, std::move(plugin), [this, id](EditorWindow* w) {
    auto* o = new juce::DynamicObject();
    o->setProperty("state", HostCore::encodeState(*w->plugin));
    reply(id, juce::var(o));
    w->setVisible(false);
    w->clearContentComponent();
    w->plugin->releaseResources();
    // This runs inside the window's own close callback (and owns this lambda), so the window
    // is only taken off the list here and deleted once the callback has returned.
    windows.removeObject(w, false);
    juce::MessageManager::callAsync([w] { delete w; });
  });
  window->getProperties().set("request", id.toString());
  windows.add(window);
}
