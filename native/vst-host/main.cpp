// Argon Studio VST3 host. Loads MIT-licensed Steinberg VST 3 SDK hosting helpers.
#include "public.sdk/source/vst/hosting/eventlist.h"
#include "public.sdk/source/vst/hosting/hostclasses.h"
#include "public.sdk/source/vst/hosting/module.h"
#include "public.sdk/source/vst/hosting/parameterchanges.h"
#include "public.sdk/source/vst/hosting/plugprovider.h"
#include "public.sdk/source/vst/hosting/processdata.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"
#include "pluginterfaces/vst/vstspeaker.h"

#include "editor.h"

#include <algorithm>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <map>
#include <string>
#include <vector>

using namespace Steinberg;
using namespace Steinberg::Vst;
namespace fs = std::filesystem;

FUnknown* gStandardPluginContext = nullptr;

static std::string jsonEscape(const std::string& text) {
  std::string out;
  for (char ch : text) {
    if (ch == '"' || ch == '\\') out.push_back('\\');
    if (static_cast<unsigned char>(ch) < 32) continue;
    out.push_back(ch);
  }
  return out;
}

static bool isInstrument(const VST3::Hosting::ClassInfo& info) {
  const auto cats = info.subCategoriesString();
  return cats.find("Instrument") != std::string::npos;
}

struct Wav {
  int sampleRate = 44100;
  int channels = 2;
  std::vector<float> left;
  std::vector<float> right;
};

static bool readWav(const std::string& path, Wav& wav) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return false;
  std::vector<char> bytes((std::istreambuf_iterator<char>(in)), {});
  if (bytes.size() < 44) return false;
  auto u16 = [&](size_t off) { return uint16_t(uint8_t(bytes[off]) | (uint8_t(bytes[off + 1]) << 8)); };
  auto u32 = [&](size_t off) {
    return uint32_t(uint8_t(bytes[off]) | (uint8_t(bytes[off + 1]) << 8) | (uint8_t(bytes[off + 2]) << 16) | (uint8_t(bytes[off + 3]) << 24));
  };
  wav.channels = u16(22);
  wav.sampleRate = int(u32(24));
  const int bits = u16(34);
  size_t offset = 12;
  size_t dataOff = 0;
  uint32_t dataSize = 0;
  while (offset + 8 <= bytes.size()) {
    const std::string id(bytes.data() + offset, 4);
    const uint32_t size = u32(offset + 4);
    if (id == "data") {
      dataOff = offset + 8;
      dataSize = size;
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!dataOff || bits != 16) return false;
  const int frames = int(dataSize / (wav.channels * 2));
  wav.left.resize(frames);
  wav.right.resize(frames);
  for (int i = 0; i < frames; i++) {
    auto sample = [&](int ch) {
      const size_t at = dataOff + size_t(i * wav.channels + ch) * 2;
      const int16_t value = int16_t(uint8_t(bytes[at]) | (uint8_t(bytes[at + 1]) << 8));
      return float(value) / 32768.f;
    };
    wav.left[i] = sample(0);
    wav.right[i] = wav.channels > 1 ? sample(1) : wav.left[i];
  }
  return true;
}

static bool writeWav(const std::string& path, const Wav& wav) {
  std::ofstream out(path, std::ios::binary);
  if (!out) return false;
  const int frames = int(wav.left.size());
  const int channels = 2;
  const uint32_t dataSize = uint32_t(frames * channels * 2);
  auto write32 = [&](uint32_t v) { out.write(reinterpret_cast<char*>(&v), 4); };
  auto write16 = [&](uint16_t v) { out.write(reinterpret_cast<char*>(&v), 2); };
  out.write("RIFF", 4);
  write32(36 + dataSize);
  out.write("WAVEfmt ", 8);
  write32(16);
  write16(1);
  write16(channels);
  write32(uint32_t(wav.sampleRate));
  write32(uint32_t(wav.sampleRate * channels * 2));
  write16(uint16_t(channels * 2));
  write16(16);
  out.write("data", 4);
  write32(dataSize);
  for (int i = 0; i < frames; i++) {
    auto clip = [](float s) {
      s = std::max(-1.f, std::min(1.f, s));
      return int16_t(s < 0 ? s * 32768.f : s * 32767.f);
    };
    write16(uint16_t(clip(wav.left[i])));
    write16(uint16_t(clip(i < int(wav.right.size()) ? wav.right[i] : wav.left[i])));
  }
  return true;
}

struct Note {
  int start = 0;
  int length = 0;
  int pitch = 60;
  float velocity = 0.8f;
};

struct Loaded {
  VST3::Hosting::Module::Ptr module;
  IPtr<PlugProvider> provider;
  IPtr<IComponent> component;
  IPtr<IAudioProcessor> processor;
  IPtr<IEditController> controller;
};

static bool loadPlugin(const std::string& path, const std::string& classId, Loaded& loaded, std::string& error) {
  loaded.module = VST3::Hosting::Module::create(path, error);
  if (!loaded.module) return false;
  auto factory = loaded.module->getFactory();
  factory.setHostContext(gStandardPluginContext);
  for (auto& info : factory.classInfos()) {
    if (info.category() != kVstAudioEffectClass) continue;
    if (!classId.empty() && info.ID().toString() != classId) continue;
    loaded.provider = owned(new PlugProvider(factory, info, true));
    if (!loaded.provider->initialize()) {
      error = "plugin initialize failed";
      return false;
    }
    loaded.component = loaded.provider->getComponentPtr();
    loaded.controller = loaded.provider->getControllerPtr();
    loaded.processor = FUnknownPtr<IAudioProcessor>(loaded.component);
    if (!loaded.component || !loaded.processor) {
      error = "plugin has no audio processor";
      return false;
    }
    return true;
  }
  error = "audio class not found";
  return false;
}

static bool setup(Loaded& loaded, double sampleRate, int block, std::string& error) {
  SpeakerArrangement stereo = SpeakerArr::kStereo;
  loaded.processor->setBusArrangements(&stereo, 1, &stereo, 1);
  ProcessSetup setup{};
  setup.processMode = kOffline;
  setup.symbolicSampleSize = kSample32;
  setup.maxSamplesPerBlock = block;
  setup.sampleRate = sampleRate;
  if (loaded.processor->setupProcessing(setup) != kResultOk) {
    error = "setupProcessing failed";
    return false;
  }
  for (int dir : {kInput, kOutput}) {
    const int32 count = loaded.component->getBusCount(kAudio, dir);
    for (int32 i = 0; i < count; i++) loaded.component->activateBus(kAudio, dir, i, true);
    const int32 events = loaded.component->getBusCount(kEvent, dir);
    for (int32 i = 0; i < events; i++) loaded.component->activateBus(kEvent, dir, i, true);
  }
  if (loaded.component->setActive(true) != kResultOk) {
    error = "setActive failed";
    return false;
  }
  loaded.processor->setProcessing(true);
  return true;
}

static void applyParams(Loaded& loaded, const std::map<uint32, double>& params, ParameterChanges& changes) {
  for (const auto& [id, value] : params) {
    if (loaded.controller) loaded.controller->setParamNormalized(id, value);
    int32 index = 0;
    if (auto* queue = changes.addParameterData(id, index)) queue->addPoint(0, value, index);
  }
}

static bool runProcess(Loaded& loaded, Wav& wav, const std::vector<Note>& notes, const std::map<uint32, double>& params, std::string& error) {
  const int block = 512;
  if (!setup(loaded, wav.sampleRate, block, error)) return false;
  HostProcessData processData;
  processData.prepare(*loaded.component, block, kSample32);
  EventList events(256);
  ParameterChanges changes;
  applyParams(loaded, params, changes);
  processData.inputEvents = &events;
  processData.inputParameterChanges = &changes;
  processData.processMode = kOffline;
  processData.symbolicSampleSize = kSample32;

  const int frames = int(wav.left.size());
  std::vector<float> outL(frames, 0.f), outR(frames, 0.f);
  for (int pos = 0; pos < frames; pos += block) {
    const int n = std::min(block, frames - pos);
    events.clear();
    for (const auto& note : notes) {
      if (note.start >= pos && note.start < pos + n) {
        Event on{};
        on.type = Event::kNoteOnEvent;
        on.sampleOffset = note.start - pos;
        on.noteOn.channel = 0;
        on.noteOn.pitch = int16(note.pitch);
        on.noteOn.velocity = note.velocity;
        on.noteOn.noteId = -1;
        events.addEvent(on);
      }
      const int end = note.start + note.length;
      if (end >= pos && end < pos + n) {
        Event off{};
        off.type = Event::kNoteOffEvent;
        off.sampleOffset = end - pos;
        off.noteOff.channel = 0;
        off.noteOff.pitch = int16(note.pitch);
        off.noteOff.velocity = 0;
        off.noteOff.noteId = -1;
        events.addEvent(off);
      }
    }
    if (processData.inputs && processData.numInputs > 0 && processData.inputs[0].channelBuffers32) {
      const int chans = processData.inputs[0].numChannels;
      for (int ch = 0; ch < chans; ch++) {
        float* dest = processData.inputs[0].channelBuffers32[ch];
        if (!dest) continue;
        const auto& src = ch == 0 ? wav.left : wav.right;
        for (int i = 0; i < n; i++) dest[i] = src[pos + i];
        for (int i = n; i < block; i++) dest[i] = 0.f;
      }
      processData.inputs[0].silenceFlags = 0;
    }
    if (processData.outputs) {
      for (int b = 0; b < processData.numOutputs; b++) {
        if (!processData.outputs[b].channelBuffers32) continue;
        for (int ch = 0; ch < processData.outputs[b].numChannels; ch++) {
          float* dest = processData.outputs[b].channelBuffers32[ch];
          if (!dest) continue;
          for (int i = 0; i < block; i++) dest[i] = 0.f;
        }
        processData.outputs[b].silenceFlags = 0;
      }
    }
    processData.numSamples = n;
    if (loaded.processor->process(processData) != kResultOk) {
      error = "process failed";
      return false;
    }
    const float* left = nullptr;
    const float* right = nullptr;
    if (processData.outputs && processData.numOutputs > 0 && processData.outputs[0].channelBuffers32) {
      left = processData.outputs[0].channelBuffers32[0];
      right = processData.outputs[0].numChannels > 1 ? processData.outputs[0].channelBuffers32[1] : left;
    }
    for (int i = 0; i < n; i++) {
      outL[pos + i] = left ? left[i] : 0.f;
      outR[pos + i] = right ? right[i] : 0.f;
    }
    changes.clearQueue();
  }
  wav.left.swap(outL);
  wav.right.swap(outR);
  loaded.processor->setProcessing(false);
  loaded.component->setActive(false);
  return true;
}

static std::map<uint32, double> parseParams(const std::string& text) {
  std::map<uint32, double> params;
  size_t start = 0;
  while (start < text.size()) {
    size_t comma = text.find(',', start);
    if (comma == std::string::npos) comma = text.size();
    const std::string item = text.substr(start, comma - start);
    const size_t eq = item.find('=');
    if (eq != std::string::npos) params[uint32(std::stoul(item.substr(0, eq)))] = std::stod(item.substr(eq + 1));
    start = comma + 1;
  }
  return params;
}

static std::vector<Note> readNotes(const std::string& path) {
  std::ifstream in(path);
  std::vector<Note> notes;
  std::string line;
  while (std::getline(in, line)) {
    if (line.empty()) continue;
    Note note;
    if (std::sscanf(line.c_str(), "%d %d %d %f", &note.start, &note.length, &note.pitch, &note.velocity) == 4) notes.push_back(note);
  }
  return notes;
}

static std::vector<std::string> defaultRoots() {
  std::vector<std::string> roots;
#ifdef _WIN32
  if (const char* common = std::getenv("COMMONPROGRAMFILES")) roots.push_back(std::string(common) + "\\VST3");
  if (const char* local = std::getenv("LOCALAPPDATA")) roots.push_back(std::string(local) + "\\Programs\\Common\\VST3");
#else
  if (const char* home = std::getenv("HOME")) roots.push_back(std::string(home) + "/.vst3");
  roots.push_back("/usr/lib/vst3");
  roots.push_back("/usr/local/lib/vst3");
#endif
  return roots;
}

static void collectModules(const fs::path& root, std::vector<fs::path>& out) {
  std::error_code ec;
  if (!fs::exists(root, ec)) return;
  for (auto it = fs::recursive_directory_iterator(root, ec); it != fs::recursive_directory_iterator(); it.increment(ec)) {
    if (ec) break;
    const auto path = it->path();
    if (path.extension() == ".vst3") {
      out.push_back(path);
      if (it->is_directory()) it.disable_recursion_pending();
    }
  }
}

static int cmdScan(const std::vector<std::string>& extra) {
  auto roots = defaultRoots();
  roots.insert(roots.end(), extra.begin(), extra.end());
  std::vector<fs::path> modules;
  for (const auto& root : roots) collectModules(root, modules);
  std::vector<std::string> seen;
  std::cout << "[";
  bool first = true;
  for (const auto& modulePath : modules) {
    std::error_code canonEc;
    const auto canon = fs::weakly_canonical(modulePath, canonEc).string();
    const std::string key = canonEc ? modulePath.string() : canon;
    if (std::find(seen.begin(), seen.end(), key) != seen.end()) continue;
    seen.push_back(key);
    const std::string listed = key;
    std::string error;
    auto module = VST3::Hosting::Module::create(modulePath.string(), error);
    if (!module) continue;
    for (auto& info : module->getFactory().classInfos()) {
      if (info.category() != kVstAudioEffectClass) continue;
      if (!first) std::cout << ",";
      first = false;
      std::cout << "{\"path\":\"" << jsonEscape(listed) << "\",\"classId\":\"" << info.ID().toString()
                << "\",\"name\":\"" << jsonEscape(info.name()) << "\",\"vendor\":\"" << jsonEscape(info.vendor())
                << "\",\"instrument\":" << (isInstrument(info) ? "true" : "false") << "}";
    }
  }
  std::cout << "]\n";
  return 0;
}

static int cmdParams(const std::string& path, const std::string& classId) {
  Loaded loaded;
  std::string error;
  if (!loadPlugin(path, classId, loaded, error)) {
    std::cerr << error << "\n";
    return 1;
  }
  std::cout << "[";
  if (loaded.controller) {
    const int32 count = loaded.controller->getParameterCount();
    for (int32 i = 0; i < count; i++) {
      ParameterInfo info{};
      if (loaded.controller->getParameterInfo(i, info) != kResultOk) continue;
      if (i) std::cout << ",";
      char title[128]{};
      for (int c = 0; c < 127 && info.title[c]; c++) title[c] = char(info.title[c] & 0x7f);
      std::cout << "{\"id\":" << info.id << ",\"title\":\"" << jsonEscape(title) << "\",\"value\":"
                << loaded.controller->getParamNormalized(info.id) << "}";
    }
  }
  std::cout << "]\n";
  return 0;
}

int main(int argc, char** argv) {
  auto* host = new HostApplication();
  gStandardPluginContext = host;
  PluginContextFactory::instance().setPluginContext(gStandardPluginContext);

  std::vector<std::string> args(argv + 1, argv + argc);
  if (args.empty() || args[0] == "scan") {
    std::vector<std::string> extra(args.begin() + (args.empty() ? 0 : 1), args.end());
    return cmdScan(extra);
  }
  auto value = [&](const std::string& key) {
    for (size_t i = 0; i + 1 < args.size(); i++) if (args[i] == key) return args[i + 1];
    return std::string();
  };
  if (args[0] == "params") return cmdParams(value("--plugin"), value("--class"));
  if (args[0] == "editor") {
    Loaded loaded;
    std::string error;
    if (!loadPlugin(value("--plugin"), value("--class"), loaded, error)) {
      std::cerr << error << "\n";
      return 1;
    }
    if (!loaded.controller) {
      std::cerr << "plugin has no controller\n";
      return 1;
    }
    for (const auto& [id, param] : parseParams(value("--params"))) loaded.controller->setParamNormalized(id, param);
    std::string mode;
    const int holdMs = value("--hold-ms").empty() ? 0 : std::stoi(value("--hold-ms"));
    if (!runPluginEditor(loaded.controller, value("--name").empty() ? "VST3" : value("--name"), holdMs, mode, error)) {
      std::cerr << error << "\n";
      return 1;
    }
    std::cout << "{\"mode\":\"" << mode << "\",\"params\":[";
    const int32 count = loaded.controller->getParameterCount();
    for (int32 i = 0; i < count; i++) {
      ParameterInfo info{};
      if (loaded.controller->getParameterInfo(i, info) != kResultOk) continue;
      if (i) std::cout << ",";
      std::cout << "{\"id\":" << info.id << ",\"value\":" << loaded.controller->getParamNormalized(info.id) << "}";
    }
    std::cout << "]}\n";
    return 0;
  }
  if (args[0] == "process" || args[0] == "render") {
    Loaded loaded;
    std::string error;
    if (!loadPlugin(value("--plugin"), value("--class"), loaded, error)) {
      std::cerr << error << "\n";
      return 1;
    }
    Wav wav;
    std::vector<Note> notes;
    if (args[0] == "process") {
      if (!readWav(value("--in"), wav)) {
        std::cerr << "cannot read wav\n";
        return 1;
      }
    } else {
      notes = readNotes(value("--notes"));
      const double seconds = value("--seconds").empty() ? 2.0 : std::stod(value("--seconds"));
      wav.sampleRate = value("--rate").empty() ? 44100 : std::stoi(value("--rate"));
      wav.left.assign(size_t(seconds * wav.sampleRate), 0.f);
      wav.right.assign(wav.left.size(), 0.f);
    }
    if (!runProcess(loaded, wav, notes, parseParams(value("--params")), error)) {
      std::cerr << error << "\n";
      return 1;
    }
    if (!writeWav(value("--out"), wav)) {
      std::cerr << "cannot write wav\n";
      return 1;
    }
    return 0;
  }
  std::cerr << "usage: argon-vst-host scan|params|process|render|editor\n";
  return 1;
}
