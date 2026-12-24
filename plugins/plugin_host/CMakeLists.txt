cmake_minimum_required(VERSION 3.22)
project(AudiothecaPluginHost VERSION 0.1.0)

# Runs third-party plugins (VST3, CLAP, AU on macOS, LV2) for Audiotheca Studio in the desktop app.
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

# Tests: cmake -DPLUGIN_HOST_TESTS=ON; also builds a small gain plugin and synth to host, and
# a set of CLAP plugins with other port layouts.
option(PLUGIN_HOST_TESTS "Build the plugin host tests and test plugins" OFF)

# CLAP: the headers (MIT) for the host, and for the tests the CLAP wrapper for the test plugins,
# which brings the same headers. CLAP_JUCE_EXTENSIONS_PATH / CLAP_PATH point at local checkouts.
include(FetchContent)
if(PLUGIN_HOST_TESTS)
  if(DEFINED ENV{CLAP_JUCE_EXTENSIONS_PATH})
    add_subdirectory($ENV{CLAP_JUCE_EXTENSIONS_PATH} clap-juce-extensions EXCLUDE_FROM_ALL)
  else()
    FetchContent_Declare(clap_juce_extensions
      GIT_REPOSITORY https://github.com/free-audio/clap-juce-extensions.git
      GIT_TAG        cacbc07d54a86f35c2c4430ab37cdb57b6b746da
      GIT_SUBMODULES_RECURSE TRUE)
    FetchContent_GetProperties(clap_juce_extensions)
    if(NOT clap_juce_extensions_POPULATED)
      FetchContent_Populate(clap_juce_extensions)
      add_subdirectory(${clap_juce_extensions_SOURCE_DIR} ${clap_juce_extensions_BINARY_DIR} EXCLUDE_FROM_ALL)
    endif()
  endif()
endif()
if(NOT TARGET clap)
  if(DEFINED ENV{CLAP_PATH_SOURCE})
    add_subdirectory($ENV{CLAP_PATH_SOURCE} clap EXCLUDE_FROM_ALL)
  else()
    FetchContent_Declare(clap
      GIT_REPOSITORY https://github.com/free-audio/clap.git
      GIT_TAG        1.2.10)
    FetchContent_MakeAvailable(clap)
  endif()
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
  Source/ClapFormat.cpp
  Source/HostCore.cpp
  Source/Protocol.cpp)
target_compile_features(AudiothecaPluginHost PRIVATE cxx_std_17)
target_compile_definitions(AudiothecaPluginHost PRIVATE ${HOST_DEFINITIONS})
target_link_libraries(AudiothecaPluginHost
  PRIVATE juce::juce_audio_utils juce::juce_audio_processors juce::juce_audio_formats juce::juce_gui_extra clap
  PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)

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
  clap_juce_extensions_plugin(TARGET HostTestGain CLAP_ID "org.audiotheca.tests.gain" CLAP_FEATURES audio-effect utility)

  juce_add_plugin(HostTestSynth
    PRODUCT_NAME "Host Test Synth" COMPANY_NAME "Audiotheca Tests"
    PLUGIN_MANUFACTURER_CODE Atst PLUGIN_CODE Tsyn
    FORMATS VST3 LV2 LV2URI "urn:audiotheca:tests:synth"
    IS_SYNTH TRUE NEEDS_MIDI_INPUT TRUE COPY_PLUGIN_AFTER_BUILD FALSE)
  juce_generate_juce_header(HostTestSynth)
  target_sources(HostTestSynth PRIVATE Tests/TestPlugins.cpp)
  target_compile_definitions(HostTestSynth PUBLIC JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0 TEST_PLUGIN_SYNTH=1)
  target_link_libraries(HostTestSynth PRIVATE juce::juce_audio_utils)
  clap_juce_extensions_plugin(TARGET HostTestSynth CLAP_ID "org.audiotheca.tests.synth" CLAP_FEATURES instrument synthesizer)

  # Port layouts the two plugins above cannot have (mono, sidechain, extra outputs): one .clap
  # file with five plugins, written against the CLAP headers alone.
  add_library(HostTestPorts MODULE Tests/ClapPortPlugins.cpp)
  target_compile_features(HostTestPorts PRIVATE cxx_std_17)
  target_link_libraries(HostTestPorts PRIVATE clap)
  set_target_properties(HostTestPorts PROPERTIES
    PREFIX "" SUFFIX ".clap" OUTPUT_NAME "Host Test Ports"
    CXX_VISIBILITY_PRESET hidden
    LIBRARY_OUTPUT_DIRECTORY "${CMAKE_CURRENT_BINARY_DIR}/HostTestPorts_artefacts/CLAP")
endif()
