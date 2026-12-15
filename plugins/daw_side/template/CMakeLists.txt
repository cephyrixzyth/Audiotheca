cmake_minimum_required(VERSION 3.22)
project(AudiothecaSidecar VERSION 0.2.0)

if(DEFINED ENV{JUCE_PATH})
  add_subdirectory($ENV{JUCE_PATH} juce)
else()
  include(FetchContent)
  FetchContent_Declare(juce
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG        7.0.9)
  FetchContent_MakeAvailable(juce)
endif()

juce_add_plugin(AudiothecaSidecar
  COMPANY_NAME "Audiotheca"
  PLUGIN_MANUFACTURER_CODE Atca
  PLUGIN_CODE Atsc
  FORMATS VST3 AU
  IS_SYNTH FALSE
  NEEDS_MIDI_INPUT FALSE
  COPY_PLUGIN_AFTER_BUILD FALSE
  PRODUCT_NAME "Audiotheca Sidecar")

juce_generate_juce_header(AudiothecaSidecar)

target_sources(AudiothecaSidecar PRIVATE
  Source/SidecarCore.cpp
  Source/LibraryClient.cpp
  Source/PluginProcessor.cpp
  Source/PluginEditor.cpp)

target_compile_features(AudiothecaSidecar PRIVATE cxx_std_17)

target_compile_definitions(AudiothecaSidecar
  PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)

target_link_libraries(AudiothecaSidecar
  PRIVATE juce::juce_audio_utils
  PUBLIC juce::juce_recommended_config_flags
         juce::juce_recommended_lto_flags
         juce::juce_recommended_warning_flags)

# Unit tests for the pure helpers: cmake -DSIDECAR_TESTS=ON, then run AudiothecaSidecarTests.
option(SIDECAR_TESTS "Build the sidecar helper tests" OFF)
if(SIDECAR_TESTS)
  juce_add_console_app(AudiothecaSidecarTests PRODUCT_NAME "AudiothecaSidecarTests")
  juce_generate_juce_header(AudiothecaSidecarTests)
  target_sources(AudiothecaSidecarTests PRIVATE Source/SidecarCore.cpp Source/LibraryClient.cpp Tests/SidecarCoreTests.cpp)
  target_compile_features(AudiothecaSidecarTests PRIVATE cxx_std_17)
  target_compile_definitions(AudiothecaSidecarTests PRIVATE JUCE_USE_CURL=0 JUCE_WEB_BROWSER=0)
  target_link_libraries(AudiothecaSidecarTests PRIVATE juce::juce_core juce::juce_events
    PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
endif()
