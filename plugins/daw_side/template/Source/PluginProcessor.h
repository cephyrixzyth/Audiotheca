#pragma once
#include <JuceHeader.h>
#include "LibraryClient.h"

/**
 * Sits on any track and passes its audio through untouched. The editor searches the
 * Audiotheca library, previews hits through this track's output, and lets you drag files
 * into the DAW. The host tempo is read so hits can be sorted by how well they fit.
 */
class AudiothecaSidecarProcessor : public juce::AudioProcessor {
public:
  AudiothecaSidecarProcessor();
  ~AudiothecaSidecarProcessor() override;

  void prepareToPlay(double sampleRate, int samplesPerBlock) override;
  void releaseResources() override;
  bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
  void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;

  juce::AudioProcessorEditor* createEditor() override;
  bool hasEditor() const override { return true; }
  const juce::String getName() const override { return "Audiotheca Sidecar"; }
  bool acceptsMidi() const override { return false; }
  bool producesMidi() const override { return false; }
  double getTailLengthSeconds() const override { return 0.0; }
  int getNumPrograms() override { return 1; }
  int getCurrentProgram() override { return 0; }
  void setCurrentProgram(int) override {}
  const juce::String getProgramName(int) override { return {}; }
  void changeProgramName(int, const juce::String&) override {}
  void getStateInformation(juce::MemoryBlock&) override;
  void setStateInformation(const void*, int) override;

  /** Host tempo from the last processed block; 0 when the host gives none. */
  double hostBpm() const { return bpm.load(); }

  /** Plays a file through this track's output. Returns false when it cannot be read. */
  bool preview(const juce::File& file);
  void stopPreview();
  bool previewing() const { return transport.isPlaying(); }
  float previewGain = 0.7f;

  LibraryClient client;
  /** Saved with the DAW project (never the token). */
  juce::ValueTree settings{"AudiothecaSidecar"};

private:
  std::atomic<double> bpm{0.0};
  juce::AudioFormatManager formats;
  juce::TimeSliceThread readAhead{"Audiotheca preview"};
  juce::AudioTransportSource transport;
  std::unique_ptr<juce::AudioFormatReaderSource> source;
  juce::AudioBuffer<float> scratch;
  juce::CriticalSection previewLock;
  double rate = 44100.0;
  int blockSize = 512;

  JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(AudiothecaSidecarProcessor)
};
