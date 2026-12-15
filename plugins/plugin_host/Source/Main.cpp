#include <JuceHeader.h>
#include <cstdio>
#if JUCE_WINDOWS
 #include <io.h>
 #define dup _dup
 #define dup2 _dup2
 #define fileno _fileno
#else
 #include <unistd.h>
#endif
#include "HostCore.h"
#include "Protocol.h"

/**
 * audiotheca-plugin-host: started by the Audiotheca desktop app. Reads requests from stdin and
 * answers on stdout (see Protocol.h). The first argument is the folder for its plugin cache.
 */
class PluginHostApp : public juce::JUCEApplication, private juce::Thread {
public:
  PluginHostApp() : juce::Thread("stdin reader") {}
  const juce::String getApplicationName() override { return "audiotheca-plugin-host"; }
  const juce::String getApplicationVersion() override { return ProjectInfo::versionString; }
  bool moreThanOneInstanceAllowed() override { return true; }

  void initialise(const juce::String& args) override {
    auto folder = args.unquoted().trim();
    const juce::File cache = folder.isNotEmpty() && juce::File::isAbsolutePath(folder)
        ? juce::File(folder)
        : juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory).getChildFile("Audiotheca").getChildFile("plugin-host");
    // Plugins and their libraries print to stdout. Keep the real stdout for answers only and
    // send everything else written there to stderr.
    std::fflush(stdout);
    answers = fdopen(dup(fileno(stdout)), "w");
    dup2(fileno(stderr), fileno(stdout));
    core = std::make_unique<HostCore>(cache);
    protocol = std::make_unique<Protocol>(*core, [this](const juce::String& line) {
      const juce::ScopedLock sl(outputLock);
      std::fputs((line + "\n").toRawUTF8(), answers);
      std::fflush(answers);
    });
    startThread();
  }

  void shutdown() override {
    signalThreadShouldExit();
    // The reader blocks on stdin; when the app closes it, the host exits with it.
    stopThread(200);
    protocol.reset();
    core.reset();
  }

  void systemRequestedQuit() override { quit(); }
  void anotherInstanceStarted(const juce::String&) override {}

private:
  void run() override {
    std::string line;
    while (!threadShouldExit() && std::getline(std::cin, line)) {
      if (line.empty()) continue;
      protocol->handle(juce::String::fromUTF8(line.c_str()));
    }
    // stdin closed: the desktop app is gone.
    if (!threadShouldExit()) juce::MessageManager::callAsync([] { juce::JUCEApplicationBase::quit(); });
  }

  std::unique_ptr<HostCore> core;
  std::unique_ptr<Protocol> protocol;
  juce::CriticalSection outputLock;
  FILE* answers = nullptr;
};

START_JUCE_APPLICATION(PluginHostApp)
