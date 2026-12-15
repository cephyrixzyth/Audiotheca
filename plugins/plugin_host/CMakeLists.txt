cmake_minimum_required(VERSION 3.22)
project(AudiothecaPluginHost VERSION 0.1.0)

# Runs third-party plugins (VST3, AU on macOS, LV2) for Audiotheca Studio in the desktop app.
# Studio talks to it over stdin/stdout, one JSON object per line (see Source/Protocol.h).

if(DEFINED ENV{JUCE_PATH})
  add_subdirectory($ENV{JUCE_PATH} juce)
else()
  include(FetchContent)
  FetchContent_Declare(juce
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        7.0.9)
  FetchContent_MakeAvailable(juce)
endif()

set(HOST_DEFINITIONS
  JUCE_PLUGINHOST_VST3=1
  JUCE_PLUGINHOST_LV2=1
  JUCE_WEB_BROWSER=0
  JUCE_USE_CURL=0
  JUCE_DISPLAY_SPLASH_SCREEN=0
  JUCE_MODAL_LOOPS_PERMITTED=1)
if(APPLE)
  list(APPEND HOST_DEFINITIONS JUCE_PLUGINHOST_AU=1)
endif()

juce_add_gui_app(AudiothecaPluginHost
  PRODUCT_NAME "audiotheca-plugin-host"
  COMPANY_NAME "Audiotheca")
juce_generate_juce_header(AudiothecaPluginHost)
target_sources(AudiothecaPluginHost PRIVATE
  Source/Main.cpp
  Source/HostCore.cpp
  Source/Protocol.cpp)
target_compile_features(AudiothecaPluginHost PRIVATE cxx_std_17)
target_compile_definitions(AudiothecaPluginHost PRIVATE ${HOST_DEFINITIONS})
target_link_libraries(AudiothecaPluginHost
  PRIVATE juce::juce_audio_utils juce::juce_audio_processors juce::juce_audio_formats
  PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)

# Tests: cmake -DPLUGIN_HOST_TESTS=ON; also builds a small gain plugin and synth to host.
option(PLUGIN_HOST_TESTS "Build the plugin host tests and test plugins" OFF)
if(PLUGIN_HOST_TESTS)
  juce_add_plugin(HostTestGain
    PRODUCT_NAME "Host Test Gain" COMPANY_NAME "Audiotheca Tests"
    PLUGIN_MANUFACTURER_CODE Atst PLUGIN_CODE Tgai
    FORMATS VST3 LV2 LV2URI "urn:audiotheca:tests:gain"
    IS_SYNTH FALSE NEEDS_MIDI_INPUT FALSE COPY_PLUGIN_AFTER_BUILD FALSE)
  juce_generate_juce_header(HostTestGain)
  target_sources(HostTestGain PRIVATE Tests/TestPlugins.cpp)
  target_compile_definitions(HostTestGain PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0 TEST_PLUGIN_SYNTH=0)
  target_link_libraries(HostTestGain PRIVATE juce::juce_audio_utils)

  juce_add_plugin(HostTestSynth
    PRODUCT_NAME "Host Test Synth" COMPANY_NAME "Audiotheca Tests"
    PLUGIN_MANUFACTURER_CODE Atst PLUGIN_CODE Tsyn
    FORMATS VST3 LV2 LV2URI "urn:audiotheca:tests:synth"
    IS_SYNTH TRUE NEEDS_MIDI_INPUT TRUE COPY_PLUGIN_AFTER_BUILD FALSE)
  juce_generate_juce_header(HostTestSynth)
  target_sources(HostTestSynth PRIVATE Tests/TestPlugins.cpp)
  target_compile_definitions(HostTestSynth PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0 TEST_PLUGIN_SYNTH=1)
  target_link_libraries(HostTestSynth PRIVATE juce::juce_audio_utils)
endif()
