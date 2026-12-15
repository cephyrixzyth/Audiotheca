#include "PluginProcessor.h"
#include "PluginEditor.h"

AudiothecaSidecarProcessor::AudiothecaSidecarProcessor()
  : juce::AudioProcessor(BusesProperties()
                             .withInput("Input", juce::AudioChannelSet::stereo(), true)
                             .withOutput("Output", juce::AudioChannelSet::stereo(), true)) {
  formats.registerBasicFormats();
  readAhead.startThread();
}

AudiothecaSidecarProcessor::~AudiothecaSidecarProcessor() {
  stopPreview();
  {
    const juce::ScopedLock sl(previewLock);
    transport.setSource(nullptr);
    source.reset();
  }
  readAhead.stopThread(2000);
}

bool AudiothecaSidecarProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
  const auto out = layouts.getMainOutputChannelSet();
  if (out != juce::AudioChannelSet::mono() && out != juce::AudioChannelSet::stereo()) return false;
  return layouts.getMainInputChannelSet().isDisabled() || layouts.getMainInputChannelSet() == out;
}

void AudiothecaSidecarProcessor::prepareToPlay(double sampleRate, int samplesPerBlock) {
  const juce::ScopedLock sl(previewLock);
  rate = sampleRate;
  blockSize = samplesPerBlock;
  scratch.setSize(2, samplesPerBlock);
  transport.prepareToPlay(samplesPerBlock, sampleRate);
}

void AudiothecaSidecarProcessor::releaseResources() {
  const juce::ScopedLock sl(previewLock);
  transport.releaseResources();
}

void AudiothecaSidecarProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer&) {
  juce::ScopedNoDenormals noDenormals;
  if (auto* head = getPlayHead())
    if (auto position = head->getPosition())
      if (auto tempo = position->getBpm()) bpm.store(*tempo);

  for (int ch = getTotalNumInputChannels(); ch < getTotalNumOutputChannels(); ++ch)
    buffer.clear(ch, 0, buffer.getNumSamples());

  // Never wait on the message thread: skip the preview for a block rather than block audio.
  const juce::ScopedTryLock sl(previewLock);
  if (!sl.isLocked() || source == nullptr || !transport.isPlaying()) return;
  const int n = buffer.getNumSamples();
  if (scratch.getNumSamples() < n) return;  // host broke its promised block size
  juce::AudioSourceChannelInfo info(&scratch, 0, n);
  transport.getNextAudioBlock(info);
  const int outs = buffer.getNumChannels();
  for (int ch = 0; ch < outs; ++ch)
    buffer.addFrom(ch, 0, scratch, juce::jmin(ch, scratch.getNumChannels() - 1), 0, n, previewGain);
}

bool AudiothecaSidecarProcessor::preview(const juce::File& file) {
  std::unique_ptr<juce::AudioFormatReader> reader(formats.createReaderFor(file));
  if (reader == nullptr) return false;
  const double fileRate = reader->sampleRate;
  auto next = std::make_unique<juce::AudioFormatReaderSource>(reader.release(), true);
  const juce::ScopedLock sl(previewLock);
  transport.stop();
  transport.setSource(nullptr);
  source = std::move(next);
  transport.setSource(source.get(), 32768, &readAhead, fileRate, 2);
  transport.prepareToPlay(blockSize, rate);
  transport.setPosition(0.0);
  transport.start();
  return true;
}

void AudiothecaSidecarProcessor::stopPreview() {
  const juce::ScopedLock sl(previewLock);
  transport.stop();
}

void AudiothecaSidecarProcessor::getStateInformation(juce::MemoryBlock& dest) {
  settings.setProperty("server", client.getServer(), nullptr);
  if (auto xml = settings.createXml()) copyXmlToBinary(*xml, dest);
}

void AudiothecaSidecarProcessor::setStateInformation(const void* data, int size) {
  if (auto xml = getXmlFromBinary(data, size)) {
    auto tree = juce::ValueTree::fromXml(*xml);
    if (tree.hasType(settings.getType())) {
      settings.copyPropertiesFrom(tree, nullptr);
      if (settings.hasProperty("server")) client.setServer(settings["server"].toString());
    }
  }
}

juce::AudioProcessorEditor* AudiothecaSidecarProcessor::createEditor() {
  return new AudiothecaSidecarEditor(*this);
}

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() {
  return new AudiothecaSidecarProcessor();
}
