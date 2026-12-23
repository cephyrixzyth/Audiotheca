#include "ClapFormat.h"

#include <clap/clap.h>

#include <atomic>
#include <thread>
#include <map>
#include <mutex>

namespace {

const char* const hostName = "Audiotheca";

/** Runs `fn` on the message thread and waits for it. */
void onMessageThread(const std::function<void()>& fn) {
  auto* mm = juce::MessageManager::getInstance();
  if (mm->isThisTheMessageThread()) {
    fn();
    return;
  }
  juce::WaitableEvent done;
  juce::MessageManager::callAsync([&] {
    fn();
    done.signal();
  });
  done.wait();
}

/* ---------------- Plugin files ---------------- */

/** A loaded .clap file. Kept alive while any plugin from it exists; unloaded after the last. */
class ClapModule {
public:
  static std::shared_ptr<ClapModule> open(const juce::String& path, juce::String& error) {
    static std::mutex lock;
    static std::map<juce::String, std::weak_ptr<ClapModule>> loaded;
    std::lock_guard<std::mutex> guard(lock);
    if (auto existing = loaded[path].lock()) return existing;
    auto module = std::shared_ptr<ClapModule>(new ClapModule());
    if (!module->load(path, error)) return nullptr;
    loaded[path] = module;
    return module;
  }

  ~ClapModule() {
    if (entry != nullptr && initialised) entry->deinit();
    library.close();
  }

  const clap_plugin_factory_t* factory = nullptr;
  juce::String path;

private:
  ClapModule() = default;

  bool load(const juce::String& file, juce::String& error) {
    path = file;
    const juce::File f(file);
    juce::File binary = f;
#if JUCE_MAC
    // A .clap on macOS is a bundle; its code is in Contents/MacOS.
    if (f.isDirectory()) {
      const auto found = f.getChildFile("Contents").getChildFile("MacOS").findChildFiles(juce::File::findFiles, false);
      if (found.isEmpty()) {
        error = "No code in " + f.getFileName();
        return false;
      }
      binary = found.getFirst();
    }
#endif
    if (!library.open(binary.getFullPathName())) {
      error = "Cannot load " + f.getFileName();
      return false;
    }
    entry = static_cast<const clap_plugin_entry_t*>(library.getFunction("clap_entry"));
    if (entry == nullptr) {
      error = f.getFileName() + " is not a CLAP plugin";
      return false;
    }
    if (!clap_version_is_compatible(entry->clap_version)) {
      error = f.getFileName() + " needs a newer CLAP version";
      return false;
    }
    if (!entry->init(f.getFullPathName().toRawUTF8())) {
      error = f.getFileName() + " did not start";
      return false;
    }
    initialised = true;
    factory = static_cast<const clap_plugin_factory_t*>(entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
    if (factory == nullptr) {
      error = f.getFileName() + " has no plugins";
      return false;
    }
    return true;
  }

  juce::DynamicLibrary library;
  const clap_plugin_entry_t* entry = nullptr;
  bool initialised = false;
};

bool hasFeature(const clap_plugin_descriptor_t* d, const char* feature) {
  if (d->features == nullptr) return false;
  for (auto f = d->features; *f != nullptr; ++f)
    if (std::strcmp(*f, feature) == 0) return true;
  return false;
}

int uniqueIdFor(const char* clapId) { return juce::String(clapId).hashCode(); }

/* ---------------- Streams for plugin state ---------------- */

struct WriteStream {
  explicit WriteStream(juce::MemoryBlock& b) : block(b) {
    stream.ctx = this;
    stream.write = [](const clap_ostream_t* s, const void* buffer, uint64_t size) -> int64_t {
      static_cast<WriteStream*>(s->ctx)->block.append(buffer, static_cast<size_t>(size));
      return static_cast<int64_t>(size);
    };
  }
  juce::MemoryBlock& block;
  clap_ostream_t stream{};
};

struct ReadStream {
  ReadStream(const void* d, size_t n) : data(static_cast<const char*>(d)), size(n) {
    stream.ctx = this;
    stream.read = [](const clap_istream_t* s, void* buffer, uint64_t want) -> int64_t {
      auto* self = static_cast<ReadStream*>(s->ctx);
      const auto count = static_cast<size_t>(juce::jmin<uint64_t>(want, self->size - self->pos));
      std::memcpy(buffer, self->data + self->pos, count);
      self->pos += count;
      return static_cast<int64_t>(count);
    };
  }
  const char* data;
  size_t size, pos = 0;
  clap_istream_t stream{};
};

/* ---------------- Event lists ---------------- */

/** Events for one process call, in time order, in one flat buffer. */
class InputEvents {
public:
  InputEvents() {
    list.ctx = this;
    list.size = [](const clap_input_events_t* l) -> uint32_t { return static_cast<uint32_t>(static_cast<InputEvents*>(l->ctx)->offsets.size()); };
    list.get = [](const clap_input_events_t* l, uint32_t index) -> const clap_event_header_t* {
      auto* self = static_cast<InputEvents*>(l->ctx);
      return index < self->offsets.size() ? reinterpret_cast<const clap_event_header_t*>(self->bytes.data() + self->offsets[index]) : nullptr;
    };
  }
  void clear() {
    bytes.clear();
    offsets.clear();
  }
  void push(const clap_event_header_t* e) {
    // Keep time order; events arrive mostly sorted, so insert from the back.
    const size_t at = bytes.size();
    bytes.resize(at + e->size);
    std::memcpy(bytes.data() + at, e, e->size);
    size_t i = offsets.size();
    while (i > 0 && header(offsets[i - 1])->time > e->time) --i;
    offsets.insert(offsets.begin() + static_cast<std::ptrdiff_t>(i), at);
  }
  clap_input_events_t list{};

private:
  const clap_event_header_t* header(size_t offset) const { return reinterpret_cast<const clap_event_header_t*>(bytes.data() + offset); }
  std::vector<char> bytes;
  std::vector<size_t> offsets;
};

class ClapInstance;

/** A CLAP parameter as a JUCE parameter, for generic editors and automation of state. */
class ClapParameter : public juce::AudioPluginInstance::HostedParameter {
public:
  ClapParameter(ClapInstance& owner, const clap_param_info_t& info) : instance(owner), id(info.id), cookie(info.cookie), name(info.name), min(info.min_value), max(info.max_value), def(info.default_value), stepped((info.flags & CLAP_PARAM_IS_STEPPED) != 0), plain(info.default_value) {}

  float getValue() const override { return normalise(plain.load()); }
  void setValue(float v) override;
  float getDefaultValue() const override { return normalise(def); }
  juce::String getName(int length) const override { return name.substring(0, length); }
  juce::String getLabel() const override { return {}; }
  juce::String getText(float v, int length) const override;
  float getValueForText(const juce::String& text) const override;
  bool isDiscrete() const override { return stepped; }
  int getNumSteps() const override { return stepped ? juce::jmax(2, static_cast<int>(max - min) + 1) : AudioProcessor::getDefaultNumParameterSteps(); }
  juce::String getParameterID() const override { return juce::String(id); }

  double denormalise(float v) const { return min + (max - min) * static_cast<double>(v); }
  float normalise(double v) const { return max > min ? static_cast<float>((v - min) / (max - min)) : 0.0f; }

  ClapInstance& instance;
  const clap_id id;
  void* const cookie;
  const juce::String name;
  const double min, max, def;
  const bool stepped;
  std::atomic<double> plain;
};

/* ---------------- Editor ---------------- */

#if JUCE_LINUX || JUCE_BSD
#define HOST_WINDOW_API CLAP_WINDOW_API_X11
#elif JUCE_WINDOWS
#define HOST_WINDOW_API CLAP_WINDOW_API_WIN32
#elif JUCE_MAC
#define HOST_WINDOW_API CLAP_WINDOW_API_COCOA
#endif
#ifdef HOST_WINDOW_API
const char* const windowApi = HOST_WINDOW_API;
#endif

class ClapEditor;

/**
 * What the plugin sees as its host. Made before the plugin, because a plugin
 * may call back into the host (timers, file descriptors) while it starts.
 */
struct HostShim {
  HostShim();
  clap_host_t host{};
  const clap_plugin_t* plugin = nullptr;
  ClapEditor* editor = nullptr;
  std::shared_ptr<std::atomic<bool>> alive = std::make_shared<std::atomic<bool>>(true);
  std::map<clap_id, std::unique_ptr<juce::Timer>> timers;
  clap_id nextTimer = 1;
  std::vector<int> fds;

  template <typename T>
  const T* extension(const char* id) const {
    return plugin != nullptr ? static_cast<const T*>(plugin->get_extension(plugin, id)) : nullptr;
  }
  void shutdown() {
    alive->store(false);
    for (auto& t : timers) t.second->stopTimer();
    timers.clear();
#if JUCE_LINUX || JUCE_BSD
    for (int fd : fds) juce::LinuxEventLoop::unregisterFdCallback(fd);
#endif
    fds.clear();
  }
  static HostShim* of(const clap_host_t* h) { return static_cast<HostShim*>(h->host_data); }
  static const void* hostExtension(const char* id);
};

/** Ports and note dialects, read once the plugin has started. */
struct PortInfo {
  bool input = false, output = false;
  int inputChannels = 0, outputChannels = 0;
  /** Channel count of every audio port the plugin declares; the main port is first. */
  std::vector<int> inputPorts, outputPorts;
  uint32_t noteDialects = 0;
  static int total(const std::vector<int>& counts) {
    int sum = 0;
    for (int c : counts) sum += c;
    return sum;
  }
};

/* ---------------- The plugin ---------------- */

class ClapInstance : public juce::AudioPluginInstance {
public:
  static std::unique_ptr<ClapInstance> create(std::shared_ptr<ClapModule> module, const clap_plugin_descriptor_t* desc, juce::String& error) {
    std::unique_ptr<ClapInstance> made;
    onMessageThread([&] {
      auto shim = std::make_unique<HostShim>();
      const auto* plugin = module->factory->create_plugin(module->factory, &shim->host, desc->id);
      if (plugin == nullptr) {
        error = juce::String("Could not create ") + desc->name;
        return;
      }
      shim->plugin = plugin;
      if (!plugin->init(plugin)) {
        shim->shutdown();
        plugin->destroy(plugin);
        error = juce::String(desc->name) + " did not start";
        return;
      }
      const auto ports = readPorts(*shim);
      made.reset(new ClapInstance(std::move(module), desc, std::move(shim), ports));
    });
    return made;
  }

  ~ClapInstance() override {
    onMessageThread([this] {
      stopActive();
      shim->shutdown();
      plugin->destroy(plugin);
    });
  }

  /* JUCE processor */
  const juce::String getName() const override { return descriptor->name; }
  void fillInPluginDescription(juce::PluginDescription& d) const override { describe(d, *descriptor, module->path, ports.inputChannels, ports.outputChannels); }

  static void describe(juce::PluginDescription& d, const clap_plugin_descriptor_t& desc, const juce::String& path, int ins, int outs) {
    d.name = desc.name;
    d.descriptiveName = desc.description != nullptr && *desc.description ? juce::String(desc.description) : juce::String(desc.name);
    d.pluginFormatName = ClapPluginFormat::formatName();
    d.manufacturerName = desc.vendor != nullptr ? desc.vendor : "";
    d.version = desc.version != nullptr ? desc.version : "";
    d.fileOrIdentifier = path;
    d.isInstrument = hasFeature(&desc, CLAP_PLUGIN_FEATURE_INSTRUMENT);
    d.category = d.isInstrument ? "Instrument" : hasFeature(&desc, CLAP_PLUGIN_FEATURE_NOTE_EFFECT) ? "Note effect" : "Effect";
    d.uniqueId = d.deprecatedUid = uniqueIdFor(desc.id);
    d.numInputChannels = ins;
    d.numOutputChannels = outs;
    d.hasSharedContainer = true;
    const juce::File f(path);
    d.lastFileModTime = f.getLastModificationTime();
    d.lastInfoUpdateTime = juce::Time::getCurrentTime();
  }

  using juce::AudioPluginInstance::processBlock;

  void prepareToPlay(double newRate, int newBlock) override {
    onMessageThread([&] {
      stopActive();
      if (!plugin->activate(plugin, newRate, 1, static_cast<uint32_t>(juce::jmax(1, newBlock)))) return;
      active = true;
      rate = newRate;
      maxBlock = newBlock;
      if (latencyExt != nullptr) setLatencySamples(static_cast<int>(latencyExt->get(plugin)));
    });
    scratch.setSize(juce::jmax(2, PortInfo::total(ports.inputPorts) + PortInfo::total(ports.outputPorts)), juce::jmax(1, newBlock));
    steadyTime = 0;
  }

  void releaseResources() override {
    onMessageThread([this] { stopActive(); });
  }

  void processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override {
    const int n = buffer.getNumSamples();
    if (!active || n <= 0) {
      buffer.clear();
      return;
    }
    if (!processing) processing = plugin->start_processing(plugin);
    // Sized before any pointer into it is taken: resizing later would move the channels.
    const int totalIn = PortInfo::total(ports.inputPorts), totalOut = PortInfo::total(ports.outputPorts);
    if (scratch.getNumChannels() < totalIn + totalOut || scratch.getNumSamples() < n)
      scratch.setSize(juce::jmax(1, totalIn + totalOut, scratch.getNumChannels()), n, false, false, true);

    events.clear();
    clap_event_transport_t transport{};
    fillTransport(transport);
    takePendingParams();
    for (const auto meta : midi) addMidi(meta.getMessage(), meta.samplePosition);

    // A plugin indexes its buffers by the ports and channels it declared, so every port gets a
    // buffer of its full width. The main ports carry the audio: inputs are read from a copy (so
    // plugins that do not process in place get separate buffers) and outputs are written to
    // `buffer`. Anything else (a sidechain, extra outputs, channels `buffer` lacks) reads silence
    // and writes to scratch.
    std::vector<float*> pointers(static_cast<size_t>(totalIn + totalOut));
    std::vector<clap_audio_buffer_t> in(ports.inputPorts.size()), out(ports.outputPorts.size());
    int at = 0;
    for (size_t port = 0; port < in.size(); ++port) {
      in[port].data32 = pointers.data() + at;
      in[port].channel_count = static_cast<uint32_t>(ports.inputPorts[port]);
      for (int ch = 0; ch < ports.inputPorts[port]; ++ch, ++at) {
        auto* channel = scratch.getWritePointer(at);
        if (port == 0 && ch < buffer.getNumChannels())
          juce::FloatVectorOperations::copy(channel, buffer.getReadPointer(ch), n);
        else
          juce::FloatVectorOperations::clear(channel, n);
        pointers[static_cast<size_t>(at)] = channel;
      }
    }
    for (size_t port = 0; port < out.size(); ++port) {
      out[port].data32 = pointers.data() + at;
      out[port].channel_count = static_cast<uint32_t>(ports.outputPorts[port]);
      for (int ch = 0; ch < ports.outputPorts[port]; ++ch, ++at)
        pointers[static_cast<size_t>(at)] = port == 0 && ch < buffer.getNumChannels() ? buffer.getWritePointer(ch) : scratch.getWritePointer(at);
    }

    clap_process_t process{};
    process.steady_time = steadyTime;
    process.frames_count = static_cast<uint32_t>(n);
    process.transport = &transport;
    process.audio_inputs = in.empty() ? nullptr : in.data();
    process.audio_inputs_count = static_cast<uint32_t>(in.size());
    process.audio_outputs = out.empty() ? nullptr : out.data();
    process.audio_outputs_count = static_cast<uint32_t>(out.size());
    process.in_events = &events.list;
    process.out_events = &outEvents;
    if (plugin->process(plugin, &process) == CLAP_PROCESS_ERROR) buffer.clear();
    if (!ports.output) buffer.clear();
    steadyTime += n;
  }

  double getTailLengthSeconds() const override {
    if (tailExt == nullptr || rate <= 0) return 0.0;
    const auto samples = tailExt->get(plugin);
    return samples == UINT32_MAX ? 30.0 : samples / rate;
  }
  bool acceptsMidi() const override { return ports.noteDialects != 0; }
  bool producesMidi() const override { return false; }
  bool hasEditor() const override { return true; }
  juce::AudioProcessorEditor* createEditor() override;

  int getNumPrograms() override { return 1; }
  int getCurrentProgram() override { return 0; }
  void setCurrentProgram(int) override {}
  const juce::String getProgramName(int) override { return {}; }
  void changeProgramName(int, const juce::String&) override {}

  void getStateInformation(juce::MemoryBlock& dest) override {
    onMessageThread([&] {
      flushParams();
      if (stateExt == nullptr) return;
      WriteStream stream(dest);
      stateExt->save(plugin, &stream.stream);
    });
  }
  void setStateInformation(const void* data, int size) override {
    onMessageThread([&] {
      if (stateExt == nullptr || size <= 0) return;
      ReadStream stream(data, static_cast<size_t>(size));
      stateExt->load(plugin, &stream.stream);
      readParamValues();
    });
  }

  /* Parameters changed from the generic editor; sent with the next process call or flush. */
  void queueParam(ClapParameter& p, double value) {
    {
      const juce::ScopedLock sl(pendingLock);
      pending.push_back({&p, value});
    }
    if (!active) juce::MessageManager::callAsync([alive = shim->alive, this] {
      if (alive->load()) flushParams();
    });
  }

  const clap_plugin_t* plugin = nullptr;
  const clap_plugin_gui_t* guiExt = nullptr;
  const clap_plugin_params_t* paramsExt = nullptr;
  HostShim& hostShim() { return *shim; }

private:
  static juce::AudioChannelSet setFor(int n) { return n == 1 ? juce::AudioChannelSet::mono() : n == 2 ? juce::AudioChannelSet::stereo() : juce::AudioChannelSet::discreteChannels(n); }
  static BusesProperties busesFor(const PortInfo& p) {
    BusesProperties b;
    if (p.input) b = b.withInput("Input", setFor(p.inputChannels), true);
    if (p.output) b = b.withOutput("Output", setFor(p.outputChannels), true);
    return b;
  }

  static PortInfo readPorts(const HostShim& shim) {
    PortInfo info;
    const auto* plugin = shim.plugin;
    const auto* audio = shim.extension<clap_plugin_audio_ports_t>(CLAP_EXT_AUDIO_PORTS);
    auto readAll = [&](bool input, std::vector<int>& counts) {
      const auto count = audio != nullptr ? audio->count(plugin, input) : 0u;
      for (uint32_t i = 0; i < count; ++i) {
        clap_audio_port_info_t port{};
        // A port that cannot be described still has to be passed, with no channels.
        counts.push_back(audio->get(plugin, i, input, &port) ? static_cast<int>(juce::jmin<uint32_t>(port.channel_count, 64)) : 0);
      }
    };
    readAll(true, info.inputPorts);
    readAll(false, info.outputPorts);
    info.inputChannels = info.inputPorts.empty() ? 0 : info.inputPorts.front();
    info.outputChannels = info.outputPorts.empty() ? 0 : info.outputPorts.front();
    info.input = info.inputChannels > 0;
    info.output = info.outputChannels > 0;
    if (const auto* notes = shim.extension<clap_plugin_note_ports_t>(CLAP_EXT_NOTE_PORTS); notes != nullptr && notes->count(plugin, true) > 0) {
      clap_note_port_info_t port{};
      if (notes->get(plugin, 0, true, &port)) info.noteDialects = port.supported_dialects;
    }
    return info;
  }

  ClapInstance(std::shared_ptr<ClapModule> m, const clap_plugin_descriptor_t* d, std::unique_ptr<HostShim> s, const PortInfo& p)
      : juce::AudioPluginInstance(busesFor(p)), module(std::move(m)), descriptor(d), shim(std::move(s)), ports(p) {
    plugin = shim->plugin;
    outEvents.ctx = this;
    outEvents.try_push = [](const clap_output_events_t* l, const clap_event_header_t* e) {
      static_cast<ClapInstance*>(l->ctx)->outputEvent(e);
      return true;
    };
    stateExt = shim->extension<clap_plugin_state_t>(CLAP_EXT_STATE);
    paramsExt = shim->extension<clap_plugin_params_t>(CLAP_EXT_PARAMS);
    latencyExt = shim->extension<clap_plugin_latency_t>(CLAP_EXT_LATENCY);
    tailExt = shim->extension<clap_plugin_tail_t>(CLAP_EXT_TAIL);
    guiExt = shim->extension<clap_plugin_gui_t>(CLAP_EXT_GUI);
    readParams();
  }

  bool canApplyBusesLayout(const BusesLayout& layout) const override {
    // The plugin's ports are fixed; only the layout it was created with is supported.
    for (int i = 0; i < layout.inputBuses.size(); ++i)
      if (layout.inputBuses[i].size() != ports.inputChannels) return false;
    for (int i = 0; i < layout.outputBuses.size(); ++i)
      if (layout.outputBuses[i].size() != ports.outputChannels) return false;
    return true;
  }

  void readParams() {
    if (paramsExt == nullptr) return;
    const auto count = paramsExt->count(plugin);
    for (uint32_t i = 0; i < count; ++i) {
      clap_param_info_t info{};
      if (!paramsExt->get_info(plugin, i, &info) || (info.flags & CLAP_PARAM_IS_HIDDEN) != 0) continue;
      auto p = std::make_unique<ClapParameter>(*this, info);
      double v = info.default_value;
      if (paramsExt->get_value(plugin, info.id, &v)) p->plain = v;
      params[info.id] = p.get();
      addHostedParameter(std::move(p));
    }
  }

  void readParamValues() {
    if (paramsExt == nullptr) return;
    for (auto& [id, p] : params) {
      double v = 0;
      if (paramsExt->get_value(plugin, id, &v)) p->plain = v;
    }
  }

  void takePendingParams() {
    const juce::ScopedLock sl(pendingLock);
    for (const auto& [p, value] : pending) {
      clap_event_param_value_t e{};
      e.header.size = sizeof(e);
      e.header.time = 0;
      e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
      e.header.type = CLAP_EVENT_PARAM_VALUE;
      e.param_id = p->id;
      e.cookie = p->cookie;
      e.note_id = -1;
      e.port_index = -1;
      e.channel = -1;
      e.key = -1;
      e.value = value;
      events.push(&e.header);
    }
    pending.clear();
  }

  /** Sends waiting parameter changes while the plugin is not processing. */
  void flushParams() {
    if (paramsExt == nullptr) return;
    {
      const juce::ScopedLock sl(pendingLock);
      if (pending.empty()) return;
    }
    // A flush outside processing has to happen while the plugin is inactive.
    const bool wasActive = active;
    const double r = rate;
    const int b = maxBlock;
    if (wasActive) stopActive();
    events.clear();
    takePendingParams();
    paramsExt->flush(plugin, &events.list, &outEvents);
    events.clear();
    if (wasActive && plugin->activate(plugin, r, 1, static_cast<uint32_t>(b))) active = true;
  }

  void stopActive() {
    if (processing) {
      // stop_processing belongs on the audio thread; the render thread may already be gone.
      if (juce::MessageManager::getInstance()->isThisTheMessageThread()) {
        std::thread audio([this] { plugin->stop_processing(plugin); });
        audio.join();
      } else {
        plugin->stop_processing(plugin);
      }
    }
    processing = false;
    if (active) plugin->deactivate(plugin);
    active = false;
  }

  void outputEvent(const clap_event_header_t* e) {
    if (e->space_id != CLAP_CORE_EVENT_SPACE_ID || e->type != CLAP_EVENT_PARAM_VALUE) return;
    const auto* v = reinterpret_cast<const clap_event_param_value_t*>(e);
    const auto found = params.find(v->param_id);
    if (found != params.end()) found->second->plain = v->value;
  }

  void addMidi(const juce::MidiMessage& m, int time) {
    if (ports.noteDialects == 0) return;
    const auto when = static_cast<uint32_t>(juce::jmax(0, time));
    if ((ports.noteDialects & CLAP_NOTE_DIALECT_CLAP) != 0 && (m.isNoteOn() || m.isNoteOff())) {
      clap_event_note_t e{};
      e.header.size = sizeof(e);
      e.header.time = when;
      e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
      e.header.type = static_cast<uint16_t>(m.isNoteOn() ? CLAP_EVENT_NOTE_ON : CLAP_EVENT_NOTE_OFF);
      e.note_id = -1;
      e.port_index = 0;
      e.channel = static_cast<int16_t>(m.getChannel() - 1);
      e.key = static_cast<int16_t>(m.getNoteNumber());
      e.velocity = m.isNoteOn() ? m.getFloatVelocity() : 0.0;
      events.push(&e.header);
      return;
    }
    if ((ports.noteDialects & CLAP_NOTE_DIALECT_MIDI) != 0 && m.getRawDataSize() <= 3) {
      clap_event_midi_t e{};
      e.header.size = sizeof(e);
      e.header.time = when;
      e.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
      e.header.type = CLAP_EVENT_MIDI;
      e.port_index = 0;
      for (int i = 0; i < m.getRawDataSize(); ++i) e.data[i] = m.getRawData()[i];
      events.push(&e.header);
    }
  }

  void fillTransport(clap_event_transport_t& t) const {
    t.header.size = sizeof(t);
    t.header.space_id = CLAP_CORE_EVENT_SPACE_ID;
    t.header.type = CLAP_EVENT_TRANSPORT;
    t.tsig_num = 4;
    t.tsig_denom = 4;
    t.tempo = 120.0;
    if (auto* head = getPlayHead()) {
      if (const auto pos = head->getPosition()) {
        if (const auto bpm = pos->getBpm()) {
          t.tempo = *bpm;
          t.flags |= CLAP_TRANSPORT_HAS_TEMPO;
        }
        if (const auto ppq = pos->getPpqPosition()) {
          t.song_pos_beats = static_cast<clap_beattime>(std::llround(*ppq * CLAP_BEATTIME_FACTOR));
          t.flags |= CLAP_TRANSPORT_HAS_BEATS_TIMELINE;
          if (const auto bar = pos->getPpqPositionOfLastBarStart()) t.bar_start = static_cast<clap_beattime>(std::llround(*bar * CLAP_BEATTIME_FACTOR));
        }
        if (const auto seconds = pos->getTimeInSeconds()) {
          t.song_pos_seconds = static_cast<clap_sectime>(std::llround(*seconds * CLAP_SECTIME_FACTOR));
          t.flags |= CLAP_TRANSPORT_HAS_SECONDS_TIMELINE;
        }
        if (const auto sig = pos->getTimeSignature()) {
          t.tsig_num = static_cast<uint16_t>(sig->numerator);
          t.tsig_denom = static_cast<uint16_t>(sig->denominator);
          t.flags |= CLAP_TRANSPORT_HAS_TIME_SIGNATURE;
        }
        if (pos->getIsPlaying()) t.flags |= CLAP_TRANSPORT_IS_PLAYING;
      }
    }
  }

  std::shared_ptr<ClapModule> module;
  const clap_plugin_descriptor_t* descriptor;
  std::unique_ptr<HostShim> shim;
  const PortInfo ports;
  clap_output_events_t outEvents{};
  InputEvents events;
  const clap_plugin_state_t* stateExt = nullptr;
  const clap_plugin_latency_t* latencyExt = nullptr;
  const clap_plugin_tail_t* tailExt = nullptr;
  bool active = false, processing = false;
  double rate = 0;
  int maxBlock = 512;
  int64_t steadyTime = 0;
  juce::AudioBuffer<float> scratch;
  std::map<clap_id, ClapParameter*> params;
  juce::CriticalSection pendingLock;
  std::vector<std::pair<ClapParameter*, double>> pending;

  friend class ClapEditor;
};

void ClapParameter::setValue(float v) {
  const double value = denormalise(juce::jlimit(0.0f, 1.0f, v));
  plain = value;
  instance.queueParam(*this, value);
}

juce::String ClapParameter::getText(float v, int length) const {
  char text[256] = {};
  if (instance.paramsExt != nullptr && instance.paramsExt->value_to_text(instance.plugin, id, denormalise(v), text, sizeof(text))) return juce::String::fromUTF8(text).substring(0, length);
  return juce::String(denormalise(v), 3).substring(0, length);
}

float ClapParameter::getValueForText(const juce::String& text) const {
  double v = 0;
  if (instance.paramsExt != nullptr && instance.paramsExt->text_to_value(instance.plugin, id, text.toRawUTF8(), &v)) return normalise(v);
  return normalise(text.getDoubleValue());
}

/* ---------------- Host extensions ---------------- */

const clap_host_log_t hostLog{[](const clap_host_t*, clap_log_severity severity, const char* msg) {
  if (severity >= CLAP_LOG_WARNING) std::fprintf(stderr, "[clap] %s\n", msg);
}};
const clap_host_thread_check_t hostThreadCheck{
    [](const clap_host_t*) { return juce::MessageManager::getInstance()->isThisTheMessageThread(); },
    [](const clap_host_t*) { return !juce::MessageManager::getInstance()->isThisTheMessageThread(); }};
const clap_host_state_t hostState{[](const clap_host_t*) {}};
const clap_host_latency_t hostLatency{[](const clap_host_t*) {}};
const clap_host_params_t hostParams{
    [](const clap_host_t*, clap_param_rescan_flags) {},
    [](const clap_host_t*, clap_id, clap_param_clear_flags) {},
    [](const clap_host_t*) {}};
const clap_host_audio_ports_t hostAudioPorts{
    [](const clap_host_t*, uint32_t) { return false; },
    [](const clap_host_t*, uint32_t) {}};
const clap_host_note_ports_t hostNotePorts{
    [](const clap_host_t*) -> uint32_t { return CLAP_NOTE_DIALECT_CLAP | CLAP_NOTE_DIALECT_MIDI; },
    [](const clap_host_t*, uint32_t) {}};

/* ---------------- Editor ---------------- */

#ifdef HOST_WINDOW_API
/** The plugin's own interface, embedded in a JUCE component. */
class ClapEditor : public juce::AudioProcessorEditor, private juce::ComponentMovementWatcher {
public:
  explicit ClapEditor(ClapInstance& p) : juce::AudioProcessorEditor(p), juce::ComponentMovementWatcher(this), owner(p) {
    owner.hostShim().editor = this;
    uint32_t w = 400, h = 300;
    created = owner.guiExt->create(owner.plugin, windowApi, false);
    if (created) owner.guiExt->get_size(owner.plugin, &w, &h);
    canResize = created && owner.guiExt->can_resize(owner.plugin);
#if JUCE_LINUX || JUCE_BSD
    addAndMakeVisible(embed);
#endif
    setSize(static_cast<int>(w), static_cast<int>(h));
    setResizable(canResize, false);
  }

  ~ClapEditor() override {
    if (created) {
      owner.guiExt->hide(owner.plugin);
      owner.guiExt->destroy(owner.plugin);
    }
    owner.hostShim().editor = nullptr;
    processor.editorBeingDeleted(this);
  }

  void resized() override {
#if JUCE_LINUX || JUCE_BSD
    embed.setBounds(getLocalBounds());
#endif
    if (!created || !attached || !canResize || resizing) return;
    uint32_t w = static_cast<uint32_t>(getWidth()), h = static_cast<uint32_t>(getHeight());
    owner.guiExt->adjust_size(owner.plugin, &w, &h);
    owner.guiExt->set_size(owner.plugin, w, h);
  }

  void paint(juce::Graphics& g) override { g.fillAll(juce::Colours::black); }

  /** The plugin asked for a new size. */
  bool requestResize(uint32_t w, uint32_t h) {
    const juce::ScopedValueSetter<bool> guard(resizing, true);
    setSize(static_cast<int>(w), static_cast<int>(h));
    return true;
  }

private:
  using juce::ComponentMovementWatcher::componentMovedOrResized;
  using juce::ComponentMovementWatcher::componentVisibilityChanged;
  void componentPeerChanged() override { attach(); }
  void componentVisibilityChanged() override { attach(); }
  void componentMovedOrResized(bool, bool) override {}

  void attach() {
    if (!created || attached || !isShowing()) return;
    auto* peer = getPeer();
    if (peer == nullptr) return;
    clap_window_t window{};
    window.api = windowApi;
#if JUCE_LINUX || JUCE_BSD
    window.x11 = embed.getHostWindowID();
#elif JUCE_WINDOWS
    window.win32 = peer->getNativeHandle();
#elif JUCE_MAC
    window.cocoa = peer->getNativeHandle();
#endif
    if (!owner.guiExt->set_parent(owner.plugin, &window)) return;
    attached = true;
    owner.guiExt->show(owner.plugin);
  }

  ClapInstance& owner;
  bool created = false, attached = false, canResize = false, resizing = false;
#if JUCE_LINUX || JUCE_BSD
  juce::XEmbedComponent embed{true, false};
#endif
};
#endif

juce::AudioProcessorEditor* ClapInstance::createEditor() {
#ifdef HOST_WINDOW_API
  if (guiExt != nullptr && guiExt->is_api_supported(plugin, windowApi, false)) return new ClapEditor(*this);
#endif
  return new juce::GenericAudioProcessorEditor(*this);
}

/** Calls the plugin's timer while the timer is registered. */
class PluginTimer : public juce::Timer {
public:
  PluginTimer(HostShim& s, clap_id i) : shim(s), id(i) {}
  void timerCallback() override {
    if (const auto* t = shim.extension<clap_plugin_timer_support_t>(CLAP_EXT_TIMER_SUPPORT)) t->on_timer(shim.plugin, id);
  }
  HostShim& shim;
  clap_id id;
};

HostShim::HostShim() {
  host.clap_version = CLAP_VERSION;
  host.host_data = this;
  host.name = hostName;
  host.vendor = hostName;
  host.url = "";
  host.version = "1.0.0";
  host.get_extension = [](const clap_host_t*, const char* id) { return HostShim::hostExtension(id); };
  host.request_restart = [](const clap_host_t*) {};
  host.request_process = [](const clap_host_t*) {};
  host.request_callback = [](const clap_host_t* h) {
    auto* s = of(h);
    juce::MessageManager::callAsync([s, alive = s->alive] {
      if (alive->load() && s->plugin != nullptr) s->plugin->on_main_thread(s->plugin);
    });
  };
}

const void* HostShim::hostExtension(const char* id) {
  static const clap_host_gui_t gui{
      [](const clap_host_t*) {},
      [](const clap_host_t* h, uint32_t w, uint32_t hh) {
        auto* s = of(h);
        if (s->editor == nullptr) return false;
#ifdef HOST_WINDOW_API
        juce::MessageManager::callAsync([s, alive = s->alive, w, hh] {
          if (alive->load() && s->editor != nullptr) s->editor->requestResize(w, hh);
        });
#endif
        return true;
      },
      [](const clap_host_t*) { return false; },
      [](const clap_host_t*) { return false; },
      [](const clap_host_t*, bool) {}};
  static const clap_host_timer_support_t timer{
      [](const clap_host_t* h, uint32_t period, clap_id* timerId) {
        auto* s = of(h);
        const clap_id tid = s->nextTimer++;
        auto t = std::make_unique<PluginTimer>(*s, tid);
        t->startTimer(static_cast<int>(juce::jmax<uint32_t>(10, period)));
        s->timers[tid] = std::move(t);
        *timerId = tid;
        return true;
      },
      [](const clap_host_t* h, clap_id timerId) {
        auto* s = of(h);
        s->timers.erase(timerId);
        return true;
      }};
#if JUCE_LINUX || JUCE_BSD
  static const clap_host_posix_fd_support_t fd{
      [](const clap_host_t* h, int f, clap_posix_fd_flags_t flags) {
        auto* s = of(h);
        juce::LinuxEventLoop::registerFdCallback(
            f,
            [s, alive = s->alive, flags](int which) {
              if (!alive->load()) return;
              if (const auto* ext = s->extension<clap_plugin_posix_fd_support_t>(CLAP_EXT_POSIX_FD_SUPPORT)) ext->on_fd(s->plugin, which, flags);
            },
            static_cast<short>(((flags & CLAP_POSIX_FD_READ) ? 1 : 0) | ((flags & CLAP_POSIX_FD_WRITE) ? 4 : 0)));
        s->fds.push_back(f);
        return true;
      },
      [](const clap_host_t*, int, clap_posix_fd_flags_t) { return true; },
      [](const clap_host_t* h, int f) {
        auto* s = of(h);
        juce::LinuxEventLoop::unregisterFdCallback(f);
        s->fds.erase(std::remove(s->fds.begin(), s->fds.end(), f), s->fds.end());
        return true;
      }};
  if (std::strcmp(id, CLAP_EXT_POSIX_FD_SUPPORT) == 0) return &fd;
#endif
  if (std::strcmp(id, CLAP_EXT_LOG) == 0) return &hostLog;
  if (std::strcmp(id, CLAP_EXT_THREAD_CHECK) == 0) return &hostThreadCheck;
  if (std::strcmp(id, CLAP_EXT_STATE) == 0) return &hostState;
  if (std::strcmp(id, CLAP_EXT_LATENCY) == 0) return &hostLatency;
  if (std::strcmp(id, CLAP_EXT_PARAMS) == 0) return &hostParams;
  if (std::strcmp(id, CLAP_EXT_AUDIO_PORTS) == 0) return &hostAudioPorts;
  if (std::strcmp(id, CLAP_EXT_NOTE_PORTS) == 0) return &hostNotePorts;
  if (std::strcmp(id, CLAP_EXT_GUI) == 0) return &gui;
  if (std::strcmp(id, CLAP_EXT_TIMER_SUPPORT) == 0) return &timer;
  return nullptr;
}

/** CLAP's standard folders, plus CLAP_PATH. */
juce::FileSearchPath standardFolders() {
  juce::FileSearchPath paths;
  const auto env = juce::SystemStats::getEnvironmentVariable("CLAP_PATH", {});
#if JUCE_WINDOWS
  for (const auto& p : juce::StringArray::fromTokens(env, ";", "")) paths.add(juce::File(p));
  paths.add(juce::File::getSpecialLocation(juce::File::globalApplicationsDirectory).getChildFile("Common Files").getChildFile("CLAP"));
  paths.add(juce::File(juce::SystemStats::getEnvironmentVariable("LOCALAPPDATA", {})).getChildFile("Programs").getChildFile("Common").getChildFile("CLAP"));
#else
  for (const auto& p : juce::StringArray::fromTokens(env, ":", "")) paths.add(juce::File(p));
#if JUCE_MAC
  paths.add(juce::File("~/Library/Audio/Plug-Ins/CLAP"));
  paths.add(juce::File("/Library/Audio/Plug-Ins/CLAP"));
#else
  paths.add(juce::File("~/.clap"));
  paths.add(juce::File("/usr/lib/clap"));
  paths.add(juce::File("/usr/local/lib/clap"));
#endif
#endif
  paths.removeNonExistentPaths();
  return paths;
}

}  // namespace

/* ---------------- Format ---------------- */

void ClapPluginFormat::findAllTypesForFile(juce::OwnedArray<juce::PluginDescription>& results, const juce::String& file) {
  if (!fileMightContainThisPluginType(file)) return;
  juce::String error;
  auto module = ClapModule::open(file, error);
  if (module == nullptr) return;
  const auto count = module->factory->get_plugin_count(module->factory);
  for (uint32_t i = 0; i < count; ++i) {
    const auto* desc = module->factory->get_plugin_descriptor(module->factory, i);
    if (desc == nullptr || !clap_version_is_compatible(desc->clap_version)) continue;
    auto d = std::make_unique<juce::PluginDescription>();
    // Create it once to learn its ports; fall back to the descriptor alone.
    if (auto instance = ClapInstance::create(module, desc, error))
      instance->fillInPluginDescription(*d);
    else
      ClapInstance::describe(*d, *desc, file, 2, 2);
    results.add(d.release());
  }
}

bool ClapPluginFormat::fileMightContainThisPluginType(const juce::String& fileOrIdentifier) {
  const juce::File f(fileOrIdentifier);
  return f.hasFileExtension(".clap") && f.exists();
}

juce::String ClapPluginFormat::getNameOfPluginFromIdentifier(const juce::String& fileOrIdentifier) {
  return juce::File(fileOrIdentifier).getFileNameWithoutExtension();
}

bool ClapPluginFormat::pluginNeedsRescanning(const juce::PluginDescription& d) {
  return juce::File(d.fileOrIdentifier).getLastModificationTime() != d.lastFileModTime;
}

bool ClapPluginFormat::doesPluginStillExist(const juce::PluginDescription& d) {
  return juce::File(d.fileOrIdentifier).exists();
}

juce::StringArray ClapPluginFormat::searchPathsForPlugins(const juce::FileSearchPath& directories, bool recursive, bool) {
  juce::StringArray found;
  std::function<void(const juce::File&, int)> walk = [&](const juce::File& dir, int depth) {
    for (const auto& entry : juce::RangedDirectoryIterator(dir, false, "*", juce::File::findFilesAndDirectories)) {
      const auto f = entry.getFile();
      if (f.hasFileExtension(".clap"))
        found.addIfNotAlreadyThere(f.getFullPathName());
      else if (recursive && entry.isDirectory() && depth < 8)
        walk(f, depth + 1);
    }
  };
  for (int i = 0; i < directories.getNumPaths(); ++i) walk(directories[i], 0);
  return found;
}

juce::FileSearchPath ClapPluginFormat::getDefaultLocationsToSearch() { return standardFolders(); }

void ClapPluginFormat::createPluginInstance(const juce::PluginDescription& d, double, int, PluginCreationCallback callback) {
  juce::String error;
  auto module = ClapModule::open(d.fileOrIdentifier, error);
  if (module == nullptr) {
    callback(nullptr, error);
    return;
  }
  const auto count = module->factory->get_plugin_count(module->factory);
  for (uint32_t i = 0; i < count; ++i) {
    const auto* desc = module->factory->get_plugin_descriptor(module->factory, i);
    if (desc == nullptr || uniqueIdFor(desc->id) != d.uniqueId) continue;
    auto instance = ClapInstance::create(module, desc, error);
    if (instance == nullptr) {
      callback(nullptr, error);
      return;
    }
    callback(std::move(instance), {});
    return;
  }
  callback(nullptr, d.name + " is no longer in " + juce::File(d.fileOrIdentifier).getFileName());
}
