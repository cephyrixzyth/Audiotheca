// CLAP plugins with the port layouts the two JUCE-built test plugins do not have: mono, mono to
// stereo, a sidechain input, extra outputs and a mono instrument. All five live in one .clap file
// and are written straight against the CLAP headers, so each declares exactly the ports listed in
// `layouts` below. Built only with PLUGIN_HOST_TESTS.
//
// Every plugin checks the buffers the host passes against the ports it declared and fails the
// block when they differ, which the host turns into silence. Main output = main input x 0.5; a
// sidechain is added on top at full level and extra outputs are filled with 1.0, so audio that
// leaks from either shows up in the render.
#include <clap/clap.h>

#include <cmath>
#include <cstdio>
#include <cstring>
#include <vector>

namespace {

const char* const effectFeatures[] = {CLAP_PLUGIN_FEATURE_AUDIO_EFFECT, CLAP_PLUGIN_FEATURE_UTILITY, nullptr};
const char* const synthFeatures[] = {CLAP_PLUGIN_FEATURE_INSTRUMENT, CLAP_PLUGIN_FEATURE_SYNTHESIZER, nullptr};

struct Layout {
  const char* id;
  const char* name;
  std::vector<uint32_t> inputs, outputs;  // channels per port, main port first
  bool synth;
  clap_plugin_descriptor_t descriptor;
};

Layout make(const char* id, const char* name, std::vector<uint32_t> inputs, std::vector<uint32_t> outputs, bool synth = false) {
  Layout l{id, name, std::move(inputs), std::move(outputs), synth, {}};
  l.descriptor.clap_version = CLAP_VERSION;
  l.descriptor.id = id;
  l.descriptor.name = name;
  l.descriptor.vendor = "Audiotheca Tests";
  l.descriptor.url = "";
  l.descriptor.manual_url = "";
  l.descriptor.support_url = "";
  l.descriptor.version = "1.0.0";
  l.descriptor.description = "Port layout test plugin";
  l.descriptor.features = synth ? synthFeatures : effectFeatures;
  return l;
}

const std::vector<Layout>& layouts() {
  static const std::vector<Layout> all{
      make("org.audiotheca.tests.mono", "Host Test Mono", {1}, {1}),
      // Right output is the left one inverted, so the two sides can be told apart.
      make("org.audiotheca.tests.mono-to-stereo", "Host Test Mono To Stereo", {1}, {2}),
      make("org.audiotheca.tests.sidechain", "Host Test Sidechain", {2, 2}, {2}),
      make("org.audiotheca.tests.multi-out", "Host Test Multi Out", {2}, {2, 2, 1}),
      make("org.audiotheca.tests.mono-synth", "Host Test Mono Synth", {}, {1}, true),
  };
  return all;
}

struct Plugin {
  clap_plugin_t clap{};
  const Layout* layout = nullptr;
  double rate = 44100.0, phase = 0.0, step = 0.0, level = 0.0;
  int note = -1;
};

Plugin& self(const clap_plugin_t* p) { return *static_cast<Plugin*>(p->plugin_data); }

bool buffersMatch(const clap_audio_buffer_t* buffers, uint32_t count, const std::vector<uint32_t>& declared) {
  if (count != declared.size() || (count > 0 && buffers == nullptr)) return false;
  for (uint32_t port = 0; port < count; ++port) {
    if (buffers[port].channel_count != declared[port] || buffers[port].data32 == nullptr) return false;
    for (uint32_t ch = 0; ch < declared[port]; ++ch)
      if (buffers[port].data32[ch] == nullptr) return false;
  }
  return true;
}

void renderSynth(Plugin& s, float* out, uint32_t from, uint32_t to) {
  for (uint32_t i = from; i < to; ++i) {
    out[i] = s.note < 0 ? 0.0f : static_cast<float>(0.5 * s.level * std::sin(s.phase));
    s.phase += s.step;
  }
}

clap_process_status process(const clap_plugin_t* p, const clap_process_t* pr) {
  auto& s = self(p);
  const auto& l = *s.layout;
  if (!buffersMatch(pr->audio_inputs, pr->audio_inputs_count, l.inputs) || !buffersMatch(pr->audio_outputs, pr->audio_outputs_count, l.outputs))
    return CLAP_PROCESS_ERROR;
  const uint32_t n = pr->frames_count;

  for (size_t port = 1; port < l.outputs.size(); ++port)
    for (uint32_t ch = 0; ch < l.outputs[port]; ++ch)
      for (uint32_t i = 0; i < n; ++i) pr->audio_outputs[port].data32[ch][i] = 1.0f;

  if (l.synth) {
    float* out = pr->audio_outputs[0].data32[0];
    uint32_t pos = 0;
    const uint32_t events = pr->in_events->size(pr->in_events);
    for (uint32_t e = 0; e < events; ++e) {
      const auto* header = pr->in_events->get(pr->in_events, e);
      if (header->space_id != CLAP_CORE_EVENT_SPACE_ID) continue;
      if (header->type != CLAP_EVENT_NOTE_ON && header->type != CLAP_EVENT_NOTE_OFF) continue;
      const auto* ev = reinterpret_cast<const clap_event_note_t*>(header);
      const uint32_t when = header->time < n ? header->time : n;
      renderSynth(s, out, pos, when);
      pos = when;
      if (header->type == CLAP_EVENT_NOTE_ON) {
        s.note = ev->key;
        s.level = ev->velocity;
        s.phase = 0.0;
        s.step = 2.0 * 3.14159265358979323846 * 440.0 * std::pow(2.0, (ev->key - 69) / 12.0) / s.rate;
      } else if (ev->key == s.note) {
        s.note = -1;
      }
    }
    renderSynth(s, out, pos, n);
    return CLAP_PROCESS_CONTINUE;
  }

  const uint32_t ins = l.inputs[0], outs = l.outputs[0];
  for (uint32_t i = 0; i < n; ++i) {
    float main[2] = {0.0f, 0.0f};
    for (uint32_t ch = 0; ch < 2; ++ch) main[ch] = pr->audio_inputs[0].data32[ch < ins ? ch : ins - 1][i];
    for (uint32_t ch = 0; ch < outs; ++ch) {
      float v = 0.5f * main[ch];
      if (ins == 1 && ch == 1) v = -v;
      for (size_t port = 1; port < l.inputs.size(); ++port)
        v += pr->audio_inputs[port].data32[ch < l.inputs[port] ? ch : l.inputs[port] - 1][i];
      pr->audio_outputs[0].data32[ch][i] = v;
    }
  }
  return CLAP_PROCESS_CONTINUE;
}

void describePort(clap_audio_port_info_t& info, uint32_t index, bool input, uint32_t channels) {
  info.id = (input ? 0u : 100u) + index;
  std::snprintf(info.name, sizeof(info.name), "%s %u", input ? "Input" : "Output", static_cast<unsigned>(index + 1));
  info.flags = index == 0 ? static_cast<uint32_t>(CLAP_AUDIO_PORT_IS_MAIN) : 0u;
  info.channel_count = channels;
  info.port_type = channels == 1 ? CLAP_PORT_MONO : CLAP_PORT_STEREO;
  info.in_place_pair = CLAP_INVALID_ID;
}

const clap_plugin_audio_ports_t audioPorts{
    [](const clap_plugin_t* p, bool input) -> uint32_t {
      const auto& l = *self(p).layout;
      return static_cast<uint32_t>((input ? l.inputs : l.outputs).size());
    },
    [](const clap_plugin_t* p, uint32_t index, bool input, clap_audio_port_info_t* info) -> bool {
      const auto& ports = input ? self(p).layout->inputs : self(p).layout->outputs;
      if (index >= ports.size()) return false;
      describePort(*info, index, input, ports[index]);
      return true;
    }};

const clap_plugin_note_ports_t notePorts{
    [](const clap_plugin_t* p, bool input) -> uint32_t { return input && self(p).layout->synth ? 1u : 0u; },
    [](const clap_plugin_t* p, uint32_t index, bool input, clap_note_port_info_t* info) -> bool {
      if (!input || index != 0 || !self(p).layout->synth) return false;
      info->id = 0;
      info->supported_dialects = CLAP_NOTE_DIALECT_CLAP;
      info->preferred_dialect = CLAP_NOTE_DIALECT_CLAP;
      std::snprintf(info->name, sizeof(info->name), "Notes");
      return true;
    }};

const clap_plugin_t* create(const clap_plugin_factory_t*, const clap_host_t* host, const char* id) {
  if (host == nullptr || id == nullptr) return nullptr;
  for (const auto& l : layouts()) {
    if (std::strcmp(l.id, id) != 0) continue;
    auto* s = new Plugin();
    s->layout = &l;
    s->clap.desc = &l.descriptor;
    s->clap.plugin_data = s;
    s->clap.init = [](const clap_plugin_t*) { return true; };
    s->clap.destroy = [](const clap_plugin_t* p) { delete &self(p); };
    s->clap.activate = [](const clap_plugin_t* p, double rate, uint32_t, uint32_t) {
      self(p).rate = rate;
      self(p).note = -1;
      return true;
    };
    s->clap.deactivate = [](const clap_plugin_t*) {};
    s->clap.start_processing = [](const clap_plugin_t*) { return true; };
    s->clap.stop_processing = [](const clap_plugin_t*) {};
    s->clap.reset = [](const clap_plugin_t* p) { self(p).note = -1; };
    s->clap.process = process;
    s->clap.get_extension = [](const clap_plugin_t*, const char* ext) -> const void* {
      if (std::strcmp(ext, CLAP_EXT_AUDIO_PORTS) == 0) return &audioPorts;
      if (std::strcmp(ext, CLAP_EXT_NOTE_PORTS) == 0) return &notePorts;
      return nullptr;
    };
    s->clap.on_main_thread = [](const clap_plugin_t*) {};
    return &s->clap;
  }
  return nullptr;
}

const clap_plugin_factory_t factory{
    [](const clap_plugin_factory_t*) -> uint32_t { return static_cast<uint32_t>(layouts().size()); },
    [](const clap_plugin_factory_t*, uint32_t index) -> const clap_plugin_descriptor_t* {
      return index < layouts().size() ? &layouts()[index].descriptor : nullptr;
    },
    create};

}  // namespace

// Declared exported, with C linkage, in <clap/entry.h>.
extern "C" {
const clap_plugin_entry_t clap_entry{
    CLAP_VERSION,
    [](const char*) { return true; },
    [] {},
    [](const char* id) -> const void* { return std::strcmp(id, CLAP_PLUGIN_FACTORY_ID) == 0 ? &factory : nullptr; }};
}
