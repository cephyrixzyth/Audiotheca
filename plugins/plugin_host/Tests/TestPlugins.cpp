// Two tiny plugins the host tests load: a gain effect (one "Gain" parameter, default 0.5)
// and a sine synth (one voice per note, level = velocity). Built only with PLUGIN_HOST_TESTS.
#include <JuceHeader.h>

class TestPlugin : public juce::AudioProcessor {
public:
  TestPlugin()
      : juce::AudioProcessor(TEST_PLUGIN_SYNTH
                                 ? BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)
                                 : BusesProperties()
                                       .withInput("Input", juce::AudioChannelSet::stereo(), true)
                                       .withOutput("Output", juce::AudioChannelSet::stereo(), true)) {
    addParameter(gain = new juce::AudioParameterFloat(juce::ParameterID{"gain", 1}, "Gain", 0.0f, 1.0f, 0.5f));
  }
  const juce::String getName() const override { return TEST_PLUGIN_SYNTH ? "Host Test Synth" : "Host Test Gain"; }
  void prepareToPlay(double sr, int) override { rate = sr; }
  void releaseResources() override {}
  void processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) override {
    const float g = gain->get();
    if (!TEST_PLUGIN_SYNTH) {
      buffer.applyGain(g);
      return;
    }
    buffer.clear();
    int pos = 0;
    for (const auto meta : midi) {
      render(buffer, pos, meta.samplePosition);
      pos = meta.samplePosition;
      const auto m = meta.getMessage();
      if (m.isNoteOn()) { note = m.getNoteNumber(); level = m.getFloatVelocity(); phase = 0.0; }
      else if (m.isNoteOff() && m.getNoteNumber() == note) note = -1;
    }
    render(buffer, pos, buffer.getNumSamples());
    buffer.applyGain(g * 2.0f);
  }
  void render(juce::AudioBuffer<float>& buffer, int from, int to) {
    if (note < 0) return;
    const double inc = juce::MathConstants<double>::twoPi * juce::MidiMessage::getMidiNoteInHertz(note) / rate;
    for (int i = from; i < to; ++i) {
      const float v = level * static_cast<float>(std::sin(phase));
      phase += inc;
      for (int ch = 0; ch < buffer.getNumChannels(); ++ch) buffer.setSample(ch, i, v);
    }
  }
  juce::AudioProcessorEditor* createEditor() override { return new juce::GenericAudioProcessorEditor(*this); }
  bool hasEditor() const override { return true; }
  bool acceptsMidi() const override { return TEST_PLUGIN_SYNTH; }
  bool producesMidi() const override { return false; }
  double getTailLengthSeconds() const override { return 0.0; }
  int getNumPrograms() override { return 1; }
  int getCurrentProgram() override { return 0; }
  void setCurrentProgram(int) override {}
  const juce::String getProgramName(int) override { return {}; }
  void changeProgramName(int, const juce::String&) override {}
  void getStateInformation(juce::MemoryBlock& dest) override { juce::MemoryOutputStream(dest, false).writeFloat(gain->get()); }
  void setStateInformation(const void* data, int size) override {
    if (size >= 4) *gain = juce::MemoryInputStream(data, static_cast<size_t>(size), false).readFloat();
  }

private:
  juce::AudioParameterFloat* gain = nullptr;
  double rate = 44100.0, phase = 0.0;
  int note = -1;
  float level = 0.0f;
};

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new TestPlugin(); }
