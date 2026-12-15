#pragma once

#include <JuceHeader.h>

/**
 * CLAP plugins for the plugin host, as a JUCE plugin format, so scanning,
 * the plugin list, rendering and editor windows treat them like VST3, AU and
 * LV2 plugins.
 */
class ClapPluginFormat : public juce::AudioPluginFormat {
public:
  static juce::String formatName() { return "CLAP"; }

  juce::String getName() const override { return formatName(); }
  void findAllTypesForFile(juce::OwnedArray<juce::PluginDescription>& results, const juce::String& fileOrIdentifier) override;
  bool fileMightContainThisPluginType(const juce::String& fileOrIdentifier) override;
  juce::String getNameOfPluginFromIdentifier(const juce::String& fileOrIdentifier) override;
  bool pluginNeedsRescanning(const juce::PluginDescription&) override;
  bool doesPluginStillExist(const juce::PluginDescription&) override;
  bool canScanForPlugins() const override { return true; }
  bool isTrivialToScan() const override { return false; }
  juce::StringArray searchPathsForPlugins(const juce::FileSearchPath& directoriesToSearch, bool recursive, bool allowPluginsWhichRequireAsynchronousInstantiation = false) override;
  juce::FileSearchPath getDefaultLocationsToSearch() override;
  bool requiresUnblockedMessageThreadDuringCreation(const juce::PluginDescription&) const override { return false; }

private:
  void createPluginInstance(const juce::PluginDescription&, double initialSampleRate, int initialBufferSize, PluginCreationCallback) override;
};
