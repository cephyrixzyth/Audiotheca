#include "HostCore.h"

#include "ClapFormat.h"

PluginRef PluginRef::fromVar(const juce::var& v) {
  PluginRef r;
  r.id = v["id"].toString();
  r.format = v["format"].toString();
  r.path = v["path"].toString();
  r.name = v["name"].toString();
  r.state = v["state"].toString();
  r.bypass = static_cast<bool>(v["bypass"]);
  return r;
}

juce::var PluginRef::toVar() const {
  auto* o = new juce::DynamicObject();
  o->setProperty("id", id);
  o->setProperty("format", format);
  o->setProperty("path", path);
  o->setProperty("name", name);
  o->setProperty("state", state);
  o->setProperty("bypass", bypass);
  return juce::var(o);
}

HostCore::HostCore(juce::File cacheFolder)
    : cache(std::move(cacheFolder)), knownFile(cache.getChildFile("known-plugins.xml")), pedalFile(cache.getChildFile("scan-in-progress.txt")) {
  cache.createDirectory();
  formats.addDefaultFormats();
  formats.addFormat(new ClapPluginFormat());
  if (auto xml = juce::parseXML(knownFile)) known.recreateFromXml(*xml);
}

void HostCore::saveKnown() {
  if (auto xml = known.createXml()) xml->writeTo(knownFile);
}

juce::var HostCore::describe(const juce::PluginDescription& d) {
  auto* o = new juce::DynamicObject();
  o->setProperty("id", d.createIdentifierString());
  o->setProperty("name", d.name);
  o->setProperty("vendor", d.manufacturerName);
  o->setProperty("format", d.pluginFormatName);
  o->setProperty("path", d.fileOrIdentifier);
  o->setProperty("category", d.category);
  o->setProperty("version", d.version);
  o->setProperty("instrument", d.isInstrument);
  o->setProperty("inputs", d.numInputChannels);
  o->setProperty("outputs", d.numOutputChannels);
  return juce::var(o);
}

juce::var HostCore::listKnown() const {
  juce::Array<juce::var> out;
  for (const auto& d : known.getTypes()) out.add(describe(d));
  return out;
}

juce::var HostCore::scan(bool rescan, const juce::StringArray& extraPaths, std::function<void(const juce::String&)> progress) {
  const juce::ScopedLock sl(scanLock);
  if (!rescan && known.getNumTypes() > 0 && extraPaths.isEmpty()) return listKnown();
  for (auto* format : formats.getFormats()) {
    auto search = format->getDefaultLocationsToSearch();
    for (const auto& p : extraPaths)
      if (juce::File::isAbsolutePath(p) && juce::File(p).isDirectory()) search.addIfNotAlreadyThere(juce::File(p));
    if (search.getNumPaths() == 0 && !format->canScanForPlugins()) continue;
    // A plugin that crashes the scan is named in the pedal file and skipped on the next scan.
    juce::PluginDirectoryScanner scanner(known, *format, search, true, pedalFile, false);
    juce::String name;
    while (true) {
      const auto next = scanner.getNextPluginFileThatWillBeScanned();
      if (progress && next.isNotEmpty()) progress(format->getName() + ": " + juce::File::createFileWithoutCheckingPath(next).getFileName());
      bool more = false;
      onMessageThread([&] { more = scanner.scanNextFile(true, name); });
      if (!more) break;
    }
  }
  saveKnown();
  return listKnown();
}

std::unique_ptr<juce::AudioPluginInstance> HostCore::create(const PluginRef& ref, double sampleRate, int blockSize, juce::String& error) {
  jassert(juce::MessageManager::getInstance()->isThisTheMessageThread());
  std::unique_ptr<juce::PluginDescription> desc;
  if (auto found = known.getTypeForIdentifierString(ref.id)) desc = std::move(found);
  if (desc == nullptr && ref.path.isNotEmpty()) {
    // Not scanned on this computer yet: look in the file the project names.
    for (auto* format : formats.getFormats()) {
      if (ref.format.isNotEmpty() && format->getName() != ref.format) continue;
      juce::OwnedArray<juce::PluginDescription> types;
      format->findAllTypesForFile(types, ref.path);
      for (auto* t : types)
        if (desc == nullptr && (ref.name.isEmpty() || t->name == ref.name)) {
          desc = std::make_unique<juce::PluginDescription>(*t);
          known.addType(*t);
        }
    }
  }
  if (desc == nullptr) {
    error = "Plugin not found on this computer: " + (ref.name.isNotEmpty() ? ref.name : ref.id);
    return nullptr;
  }
  auto instance = formats.createPluginInstance(*desc, sampleRate, blockSize, error);
  if (instance == nullptr) {
    if (error.isEmpty()) error = "Could not load " + desc->name;
    return nullptr;
  }
  if (ref.state.isNotEmpty()) applyState(*instance, ref.state);
  return instance;
}

juce::String HostCore::encodeState(juce::AudioPluginInstance& p) {
  juce::MemoryBlock block;
  p.getStateInformation(block);
  return block.toBase64Encoding();
}

void HostCore::applyState(juce::AudioPluginInstance& p, const juce::String& base64) {
  juce::MemoryBlock block;
  if (block.fromBase64Encoding(base64) && block.getSize() > 0) p.setStateInformation(block.getData(), static_cast<int>(block.getSize()));
}

void HostCore::onMessageThread(std::function<void()> fn) {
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

namespace {
/** Tells tempo-synced plugins where the render is: transport playing from zero at the session tempo. */
class RenderPlayHead : public juce::AudioPlayHead {
public:
  RenderPlayHead(double sampleRate, double bpm) : rate(sampleRate), tempo(bpm) {}
  juce::Optional<PositionInfo> getPosition() const override {
    PositionInfo info;
    info.setBpm(tempo);
    info.setTimeSignature(TimeSignature{4, 4});
    info.setTimeInSamples(sample);
    info.setTimeInSeconds(static_cast<double>(sample) / rate);
    info.setPpqPosition(static_cast<double>(sample) / rate * tempo / 60.0);
    info.setIsPlaying(true);
    return info;
  }
  juce::int64 sample = 0;

private:
  double rate, tempo;
};

/** Longest instrument render and input file: an hour at 384 kHz still fits an int sample count. */
constexpr double maxInstrumentSeconds = 3600.0;
constexpr juce::int64 maxInputSamples = 1'500'000'000;

juce::var failure(const juce::String& message) {
  auto* o = new juce::DynamicObject();
  o->setProperty("ok", false);
  o->setProperty("error", message);
  return juce::var(o);
}
}  // namespace

juce::var HostCore::render(const RenderJob& job) {
  constexpr int block = 512;
  const int channels = 2;
  // Input audio, converted to stereo at the render rate's channel count.
  juce::AudioBuffer<float> input;
  // Requests come from the app, but a bad number here would size a buffer or divide by zero.
  double rate = std::isfinite(job.sampleRate) ? juce::jlimit(8000.0, 384000.0, job.sampleRate) : 48000.0;
  const double instrumentSeconds = std::isfinite(job.length) ? juce::jlimit(0.0, maxInstrumentSeconds, job.length) : 0.0;
  if (job.input != juce::File()) {
    juce::AudioFormatManager audio;
    audio.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader(audio.createReaderFor(job.input));
    if (reader == nullptr) return failure("Cannot read the input audio: " + job.input.getFileName());
    if (reader->sampleRate <= 0 || reader->lengthInSamples > maxInputSamples)
      return failure(reader->sampleRate <= 0 ? "The input audio has no sample rate: " + job.input.getFileName()
                                             : "The input audio is too long to render through plugins: " + job.input.getFileName());
    rate = reader->sampleRate;
    input.setSize(channels, static_cast<int>(reader->lengthInSamples));
    reader->read(&input, 0, static_cast<int>(reader->lengthInSamples), 0, true, true);
    if (reader->numChannels == 1) input.copyFrom(1, 0, input, 0, 0, input.getNumSamples());
  } else {
    input.setSize(channels, static_cast<int>(std::ceil(instrumentSeconds * rate)));
    input.clear();
  }

  juce::OwnedArray<juce::AudioPluginInstance> plugins;
  juce::String error;
  onMessageThread([&] {
    for (const auto& ref : job.chain) {
      if (ref.bypass) continue;
      auto p = create(ref, rate, block, error);
      if (p == nullptr) return;
      plugins.add(p.release());
    }
  });
  if (error.isNotEmpty()) {
    onMessageThread([&] { plugins.clear(); });
    return failure(error);
  }

  RenderPlayHead head(rate, job.bpm);
  int latency = 0;
  for (auto* p : plugins) {
    // Ask for stereo in and out; a plugin that refuses keeps its own layout.
    auto layout = p->getBusesLayout();
    if (p->getBusCount(true) > 0) layout.getChannelSet(true, 0) = juce::AudioChannelSet::stereo();
    if (p->getBusCount(false) > 0) layout.getChannelSet(false, 0) = juce::AudioChannelSet::stereo();
    p->setBusesLayout(layout);
    p->setNonRealtime(true);
    p->setPlayHead(&head);
    p->prepareToPlay(rate, block);
    latency += p->getLatencySamples();
  }

  double tail = std::isfinite(job.tail) ? juce::jlimit(0.0, 60.0, job.tail) : 0.0;
  for (auto* p : plugins) tail = juce::jmax(tail, juce::jmin(30.0, p->getTailLengthSeconds()));
  const int total = input.getNumSamples() + static_cast<int>(tail * rate) + latency;

  // MIDI events in samples, sorted; note-offs come before note-ons at the same sample.
  juce::MidiBuffer midi;
  for (const auto& n : job.notes) {
    if (!std::isfinite(n.time) || !std::isfinite(n.length) || n.time < 0.0 || n.time * rate >= total) continue;
    const int on = static_cast<int>(std::round(n.time * rate));
    // A note still sounding at the end is released on the last sample, so nothing hangs into the tail.
    const int off = static_cast<int>(juce::jmin(static_cast<double>(total - 1), std::round((n.time + juce::jmax(0.005, n.length)) * rate)));
    const int pitch = juce::jlimit(0, 127, n.pitch);
    midi.addEvent(juce::MidiMessage::noteOn(1, pitch, juce::jlimit(0.01f, 1.0f, n.velocity)), on);
    midi.addEvent(juce::MidiMessage::noteOff(1, pitch), off);
  }

  int widest = channels;
  for (auto* p : plugins) widest = juce::jmax(widest, p->getTotalNumInputChannels(), p->getTotalNumOutputChannels());
  juce::AudioBuffer<float> out(channels, total);
  out.clear();
  juce::AudioBuffer<float> work(widest, block);
  juce::MidiBuffer blockMidi;
  for (int pos = 0; pos < total; pos += block) {
    const int n = juce::jmin(block, total - pos);
    work.clear();
    for (int ch = 0; ch < channels; ++ch)
      if (pos < input.getNumSamples()) work.copyFrom(ch, 0, input, ch, pos, juce::jmin(n, input.getNumSamples() - pos));
    head.sample = pos;
    for (auto* p : plugins) {
      blockMidi.clear();
      if (p->acceptsMidi()) blockMidi.addEvents(midi, pos, n, -pos);
      const int ins = p->getTotalNumInputChannels(), outs = p->getTotalNumOutputChannels();
      // A mono effect hears both sides, and its one output goes to both: otherwise the right
      // channel would pass through it untouched.
      if (ins == 1) {
        work.addFrom(0, 0, work, 1, 0, n);
        work.applyGain(0, 0, n, 0.5f);
      }
      const int used = juce::jmax(1, ins, outs);
      juce::AudioBuffer<float> view(work.getArrayOfWritePointers(), used, n);
      p->processBlock(view, blockMidi);
      if (outs == 1) work.copyFrom(1, 0, work, 0, 0, n);
    }
    for (int ch = 0; ch < channels; ++ch) out.copyFrom(ch, pos, work, ch, 0, n);
  }
  onMessageThread([&] {
    for (auto* p : plugins) p->releaseResources();
    plugins.clear();
  });

  // Drop the chain's reported latency so the result lines up with the input.
  const int length = total - latency;
  job.output.deleteFile();
  job.output.getParentDirectory().createDirectory();
  juce::WavAudioFormat wav;
  std::unique_ptr<juce::OutputStream> stream(job.output.createOutputStream());
  if (stream == nullptr) return failure("Cannot write " + job.output.getFullPathName());
  std::unique_ptr<juce::AudioFormatWriter> writer(wav.createWriterFor(stream.get(), rate, static_cast<unsigned>(channels), 32, {}, 0));
  if (writer == nullptr) return failure("Cannot write a WAV file");
  stream.release();
  writer->writeFromAudioSampleBuffer(out, latency, length);
  writer.reset();

  auto* o = new juce::DynamicObject();
  o->setProperty("ok", true);
  o->setProperty("output", job.output.getFullPathName());
  o->setProperty("sampleRate", rate);
  o->setProperty("seconds", length / rate);
  o->setProperty("latency", latency);
  return juce::var(o);
}
