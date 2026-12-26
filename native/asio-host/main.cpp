// Argon Studio ASIO host.
// This program links the Steinberg ASIO SDK and is distributed under GPLv3.
// See native/asio-sdk/LICENSE.txt and native/asio-sdk/COPYING.GPL-3.0.
#include "host/ginclude.h"
#include "common/asio.h"

#if WINDOWS
#include "host/asiodrivers.h"
#include <windows.h>
#else
#include <csignal>
#include <unistd.h>
#endif

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <vector>

namespace {

constexpr int kMaxChannels = 32;

struct Wav {
  int sampleRate = 44100;
  std::vector<float> left;
  std::vector<float> right;
};

struct Session {
  std::vector<float> playLeft;
  std::vector<float> playRight;
  std::vector<float> recLeft;
  std::vector<float> recRight;
  std::vector<float> dumpLeft;
  std::vector<float> dumpRight;
  size_t cursor = 0;
  bool play = false;
  bool record = false;
  bool dump = false;
  bool loop = false;
  std::atomic<bool> stop{false};
  ASIOSampleType outType = ASIOSTInt16LSB;
  ASIOSampleType inType = ASIOSTInt16LSB;
  ASIOInt32 bufferSize = 256;
  ASIOInt32 inputs = 0;
  ASIOInt32 outputs = 0;
  ASIOBufferInfo buffers[kMaxChannels * 2]{};
  double sampleRate = 44100;
  ASIOInt32 inputLatency = 0;
  ASIOInt32 outputLatency = 0;
  std::string driverName;
};

Session gSession;
ASIOCallbacks gCallbacks{};
std::string gStopFile;

std::string jsonEscape(const std::string& text) {
  std::string out;
  for (char ch : text) {
    if (ch == '"' || ch == '\\') out.push_back('\\');
    if (static_cast<unsigned char>(ch) < 32) continue;
    out.push_back(ch);
  }
  return out;
}

bool stopRequested() {
  if (gSession.stop.load()) return true;
  if (gStopFile.empty()) return false;
  std::ifstream in(gStopFile);
  return bool(in);
}

void requestStop(int) { gSession.stop.store(true); }

float clampSample(float value) { return std::max(-1.f, std::min(1.f, value)); }

int16_t swap16(int16_t value) {
  const auto bits = uint16_t(value);
  return int16_t((bits << 8) | (bits >> 8));
}

void writeSample(void* buffer, ASIOInt32 index, ASIOSampleType type, float sample) {
  sample = clampSample(sample);
  switch (type) {
    case ASIOSTInt16LSB:
      static_cast<int16_t*>(buffer)[index] = int16_t(sample < 0 ? sample * 32768.f : sample * 32767.f);
      break;
    case ASIOSTInt16MSB:
      static_cast<int16_t*>(buffer)[index] = swap16(int16_t(sample < 0 ? sample * 32768.f : sample * 32767.f));
      break;
    case ASIOSTInt32LSB:
      static_cast<int32_t*>(buffer)[index] = int32_t(sample * 2147483647.f);
      break;
    case ASIOSTFloat32LSB:
      static_cast<float*>(buffer)[index] = sample;
      break;
    case ASIOSTFloat64LSB:
      static_cast<double*>(buffer)[index] = sample;
      break;
    case ASIOSTInt24LSB: {
      const int32_t value = int32_t(sample * 8388607.f);
      auto* dest = static_cast<uint8_t*>(buffer) + index * 3;
      dest[0] = uint8_t(value);
      dest[1] = uint8_t(value >> 8);
      dest[2] = uint8_t(value >> 16);
      break;
    }
    default:
      break;
  }
}

float readSample(const void* buffer, ASIOInt32 index, ASIOSampleType type) {
  switch (type) {
    case ASIOSTInt16LSB:
      return float(static_cast<const int16_t*>(buffer)[index]) / 32768.f;
    case ASIOSTInt16MSB:
      return float(swap16(static_cast<const int16_t*>(buffer)[index])) / 32768.f;
    case ASIOSTInt32LSB:
      return float(static_cast<const int32_t*>(buffer)[index]) / 2147483648.f;
    case ASIOSTFloat32LSB:
      return static_cast<const float*>(buffer)[index];
    case ASIOSTFloat64LSB:
      return float(static_cast<const double*>(buffer)[index]);
    case ASIOSTInt24LSB: {
      const auto* src = static_cast<const uint8_t*>(buffer) + index * 3;
      int32_t value = int32_t(src[0] | (src[1] << 8) | (src[2] << 16));
      if (value & 0x800000) value |= ~0xffffff;
      return float(value) / 8388608.f;
    }
    default:
      return 0.f;
  }
}

bool readWav(const std::string& path, Wav& wav) {
  std::ifstream in(path, std::ios::binary);
  if (!in) return false;
  std::vector<char> bytes((std::istreambuf_iterator<char>(in)), {});
  if (bytes.size() < 44) return false;
  auto u16 = [&](size_t off) { return uint16_t(uint8_t(bytes[off]) | (uint8_t(bytes[off + 1]) << 8)); };
  auto u32 = [&](size_t off) {
    return uint32_t(uint8_t(bytes[off]) | (uint8_t(bytes[off + 1]) << 8) | (uint8_t(bytes[off + 2]) << 16) | (uint8_t(bytes[off + 3]) << 24));
  };
  const int channels = u16(22);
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
  if (!dataOff || bits != 16 || channels < 1) return false;
  const int frames = int(dataSize / (channels * 2));
  wav.left.resize(frames);
  wav.right.resize(frames);
  for (int i = 0; i < frames; i++) {
    const size_t base = dataOff + size_t(i * channels * 2);
    auto sample = [&](int ch) {
      const size_t at = base + size_t(ch * 2);
      const int16_t value = int16_t(uint8_t(bytes[at]) | (uint8_t(bytes[at + 1]) << 8));
      return float(value) / 32768.f;
    };
    wav.left[i] = sample(0);
    wav.right[i] = channels > 1 ? sample(1) : wav.left[i];
  }
  return true;
}

bool writeWav(const std::string& path, int sampleRate, const std::vector<float>& left, const std::vector<float>& right) {
  std::ofstream out(path, std::ios::binary);
  if (!out) return false;
  const int frames = int(left.size());
  const int dataSize = frames * 4;
  auto put32 = [&](uint32_t value) {
    char bytes[4] = {char(value), char(value >> 8), char(value >> 16), char(value >> 24)};
    out.write(bytes, 4);
  };
  auto put16 = [&](uint16_t value) {
    char bytes[2] = {char(value), char(value >> 8)};
    out.write(bytes, 2);
  };
  out.write("RIFF", 4);
  put32(36 + dataSize);
  out.write("WAVEfmt ", 8);
  put32(16);
  put16(1);
  put16(2);
  put32(uint32_t(sampleRate));
  put32(uint32_t(sampleRate * 4));
  put16(4);
  put16(16);
  out.write("data", 4);
  put32(uint32_t(dataSize));
  for (int i = 0; i < frames; i++) {
    const float samples[2] = {left[size_t(i)], i < int(right.size()) ? right[size_t(i)] : left[size_t(i)]};
    for (float sample : samples) {
      sample = clampSample(sample);
      const int16_t value = int16_t(sample < 0 ? sample * 32768.f : sample * 32767.f);
      put16(uint16_t(value));
    }
  }
  return true;
}

void resample(const Wav& wav, double rate, std::vector<float>& left, std::vector<float>& right) {
  if (wav.left.empty() || wav.sampleRate <= 0) return;
  if (std::abs(double(wav.sampleRate) - rate) < 0.5) {
    left = wav.left;
    right = wav.right;
    return;
  }
  const double ratio = double(wav.sampleRate) / rate;
  const size_t frames = size_t(std::ceil(double(wav.left.size()) / ratio));
  left.resize(frames);
  right.resize(frames);
  for (size_t i = 0; i < frames; i++) {
    const double src = double(i) * ratio;
    const size_t index = std::min(wav.left.size() - 1, size_t(src));
    const size_t next = std::min(wav.left.size() - 1, index + 1);
    const float frac = float(src - double(index));
    left[i] = wav.left[index] + (wav.left[next] - wav.left[index]) * frac;
    right[i] = wav.right[index] + (wav.right[next] - wav.right[index]) * frac;
  }
}

ASIOTime* bufferSwitchTimeInfo(ASIOTime* timeInfo, ASIOInt32 index, ASIOBool) {
  const ASIOInt32 frames = gSession.bufferSize;
  if (gSession.record) {
    for (ASIOInt32 channel = 0; channel < std::min(gSession.inputs, ASIOInt32(2)); channel++) {
      void* buffer = gSession.buffers[channel].buffers[index];
      if (!buffer) continue;
      auto& dest = channel == 0 ? gSession.recLeft : gSession.recRight;
      dest.reserve(dest.size() + size_t(frames));
      for (ASIOInt32 i = 0; i < frames; i++) dest.push_back(readSample(buffer, i, gSession.inType));
    }
  }
  for (ASIOInt32 i = 0; i < frames; i++) {
    float left = 0.f;
    float right = 0.f;
    if (gSession.play && gSession.cursor < gSession.playLeft.size()) {
      left = gSession.playLeft[gSession.cursor];
      right = gSession.cursor < gSession.playRight.size() ? gSession.playRight[gSession.cursor] : left;
    }
    if (gSession.play) {
      gSession.cursor++;
      if (gSession.loop && !gSession.playLeft.empty() && gSession.cursor >= gSession.playLeft.size()) gSession.cursor = 0;
    }
    for (ASIOInt32 channel = 0; channel < gSession.outputs; channel++) {
      void* buffer = gSession.buffers[gSession.inputs + channel].buffers[index];
      if (!buffer) continue;
      const float sample = channel == 0 ? left : channel == 1 ? right : 0.f;
      writeSample(buffer, i, gSession.outType, sample);
      if (gSession.dump && channel < 2) {
        auto& dest = channel == 0 ? gSession.dumpLeft : gSession.dumpRight;
        dest.push_back(sample);
      }
    }
  }
  ASIOOutputReady();
  if (stopRequested()) gSession.stop.store(true);
  if (gSession.play && !gSession.loop && gSession.cursor >= gSession.playLeft.size()) gSession.stop.store(true);
  return timeInfo;
}

void bufferSwitch(ASIOInt32 index, ASIOBool processNow) {
  ASIOTime timeInfo{};
  bufferSwitchTimeInfo(&timeInfo, index, processNow);
}

void sampleRateChanged(ASIOSampleRate rate) { gSession.sampleRate = rate; }

ASIOInt32 asioMessages(ASIOInt32 selector, ASIOInt32 value, void*, double*) {
  if (selector == kAsioSelectorSupported) {
    if (value == kAsioResetRequest || value == kAsioEngineVersion || value == kAsioResyncRequest || value == kAsioLatenciesChanged) return 1;
  }
  if (selector == kAsioEngineVersion) return 2;
  if (selector == kAsioResetRequest) {
    gSession.stop.store(true);
    return 1;
  }
  if (selector == kAsioSupportsTimeInfo) return 1;
  return 0;
}

#if WINDOWS
AsioDrivers* gDrivers = nullptr;

HWND makeSysRefWindow() {
  WNDCLASSW cls{};
  cls.lpfnWndProc = DefWindowProcW;
  cls.hInstance = GetModuleHandleW(nullptr);
  cls.lpszClassName = L"ArgonAsioHost";
  RegisterClassW(&cls);
  return CreateWindowExW(0, cls.lpszClassName, L"Argon ASIO", WS_OVERLAPPED, 0, 0, 32, 32, nullptr, nullptr, cls.hInstance, nullptr);
}

std::vector<std::string> driverNames() {
  if (!gDrivers) gDrivers = new AsioDrivers();
  std::vector<std::string> names;
  char* raw[64]{};
  char storage[64][64]{};
  for (int i = 0; i < 64; i++) raw[i] = storage[i];
  const ASIOInt32 count = gDrivers->getDriverNames(raw, 64);
  for (ASIOInt32 i = 0; i < count; i++) names.emplace_back(storage[i]);
  return names;
}

bool openDriver(const std::string& name, std::string& error) {
  if (!gDrivers) gDrivers = new AsioDrivers();
  std::string chosen = name;
  if (chosen.empty()) {
    const auto names = driverNames();
    if (names.empty()) {
      error = "no ASIO driver installed";
      return false;
    }
    chosen = names.front();
  }
  if (!gDrivers->loadDriver(const_cast<char*>(chosen.c_str()))) {
    error = "cannot load ASIO driver " + chosen;
    return false;
  }
  gSession.driverName = chosen;
  return true;
}

void closeDriver() {
  if (gDrivers) gDrivers->removeCurrentDriver();
}
#else
std::vector<std::string> driverNames() { return {"Sample ASIO"}; }

bool openDriver(const std::string& name, std::string& error) {
  if (!name.empty() && name != "Sample ASIO") {
    error = "Linux ASIO build exposes the SDK sample driver";
    return false;
  }
  gSession.driverName = "Sample ASIO";
  return true;
}

void closeDriver() {}
#endif

bool initDriver(void* sysRef, std::string& error) {
  ASIODriverInfo info{};
  info.asioVersion = 2;
  info.sysRef = sysRef;
  if (ASIOInit(&info) != ASE_OK) {
    error = info.errorMessage[0] ? info.errorMessage : "ASIOInit failed";
    return false;
  }
  ASIOInt32 inputs = 0;
  ASIOInt32 outputs = 0;
  if (ASIOGetChannels(&inputs, &outputs) != ASE_OK) {
    error = "ASIOGetChannels failed";
    return false;
  }
  gSession.inputs = std::min(inputs, ASIOInt32(kMaxChannels));
  gSession.outputs = std::min(outputs, ASIOInt32(kMaxChannels));
  ASIOInt32 minSize = 0, maxSize = 0, preferred = 0, granularity = 0;
  if (ASIOGetBufferSize(&minSize, &maxSize, &preferred, &granularity) != ASE_OK) {
    error = "ASIOGetBufferSize failed";
    return false;
  }
  gSession.bufferSize = preferred > 0 ? preferred : 256;
  ASIOSampleRate rate = 0;
  if (ASIOGetSampleRate(&rate) != ASE_OK || rate <= 0) {
    if (ASIOSetSampleRate(44100) != ASE_OK || ASIOGetSampleRate(&rate) != ASE_OK) {
      error = "ASIO sample rate failed";
      return false;
    }
  }
  gSession.sampleRate = rate;
  return true;
}

bool createBuffers(std::string& error) {
  ASIOInt32 index = 0;
  for (ASIOInt32 i = 0; i < gSession.inputs; i++, index++) {
    gSession.buffers[index].isInput = ASIOTrue;
    gSession.buffers[index].channelNum = i;
  }
  for (ASIOInt32 i = 0; i < gSession.outputs; i++, index++) {
    gSession.buffers[index].isInput = ASIOFalse;
    gSession.buffers[index].channelNum = i;
  }
  gCallbacks.bufferSwitch = &bufferSwitch;
  gCallbacks.sampleRateDidChange = &sampleRateChanged;
  gCallbacks.asioMessage = &asioMessages;
  gCallbacks.bufferSwitchTimeInfo = &bufferSwitchTimeInfo;
  if (ASIOCreateBuffers(gSession.buffers, gSession.inputs + gSession.outputs, gSession.bufferSize, &gCallbacks) != ASE_OK) {
    error = "ASIOCreateBuffers failed";
    return false;
  }
  for (ASIOInt32 i = 0; i < gSession.inputs + gSession.outputs; i++) {
    ASIOChannelInfo channel{};
    channel.channel = gSession.buffers[i].channelNum;
    channel.isInput = gSession.buffers[i].isInput;
    if (ASIOGetChannelInfo(&channel) != ASE_OK) continue;
    if (channel.isInput && channel.channel == 0) gSession.inType = channel.type;
    if (!channel.isInput && channel.channel == 0) gSession.outType = channel.type;
  }
  ASIOGetLatencies(&gSession.inputLatency, &gSession.outputLatency);
  return true;
}

void sleepMs(int ms) {
#if WINDOWS
  MSG msg{};
  const DWORD end = GetTickCount() + DWORD(ms);
  while (GetTickCount() < end) {
    while (PeekMessage(&msg, nullptr, 0, 0, PM_REMOVE)) {
      TranslateMessage(&msg);
      DispatchMessage(&msg);
    }
    Sleep(5);
  }
#else
  usleep(useconds_t(ms * 1000));
#endif
}

int runStream(const std::string& driver, void* sysRef, std::string& error) {
  if (!openDriver(driver, error)) return 1;
  if (!initDriver(sysRef, error) || !createBuffers(error)) {
    ASIOExit();
    closeDriver();
    return 1;
  }
  if (ASIOStart() != ASE_OK) {
    error = "ASIOStart failed";
    ASIODisposeBuffers();
    ASIOExit();
    closeDriver();
    return 1;
  }
  while (!gSession.stop.load() && !stopRequested()) sleepMs(20);
  ASIOStop();
  ASIODisposeBuffers();
  ASIOExit();
  closeDriver();
  return 0;
}

std::string argValue(const std::vector<std::string>& args, const std::string& key) {
  for (size_t i = 0; i + 1 < args.size(); i++) if (args[i] == key) return args[i + 1];
  return {};
}

bool hasFlag(const std::vector<std::string>& args, const std::string& key) {
  return std::find(args.begin(), args.end(), key) != args.end();
}

}  // namespace

int main(int argc, char** argv) {
  std::vector<std::string> args(argv + 1, argv + argc);
  if (args.empty()) {
    std::cerr << "usage: argon-asio-host list|info|play|record|panel\n";
    return 1;
  }
#if !WINDOWS
  std::signal(SIGINT, requestStop);
  std::signal(SIGTERM, requestStop);
#endif
  gStopFile = argValue(args, "--stop-file");

#if WINDOWS
  CoInitialize(nullptr);
  HWND sysRef = makeSysRefWindow();
#else
  void* sysRef = nullptr;
#endif

  if (args[0] == "list") {
    const auto names = driverNames();
    std::cout << "[";
    for (size_t i = 0; i < names.size(); i++) {
      if (i) std::cout << ",";
      std::cout << "{\"name\":\"" << jsonEscape(names[i]) << "\"}";
    }
    std::cout << "]\n";
    return 0;
  }

  std::string error;
  if (args[0] == "info" || args[0] == "panel") {
    if (!openDriver(argValue(args, "--driver"), error) || !initDriver(sysRef, error)) {
      std::cerr << error << "\n";
      return 1;
    }
    ASIOInt32 inputs = 0, outputs = 0, minSize = 0, maxSize = 0, preferred = 0, granularity = 0;
    ASIOGetChannels(&inputs, &outputs);
    ASIOGetBufferSize(&minSize, &maxSize, &preferred, &granularity);
    ASIOSampleRate rate = 0;
    ASIOGetSampleRate(&rate);
    if (args[0] == "panel") ASIOControlPanel();
    std::cout << "{\"driver\":\"" << jsonEscape(gSession.driverName) << "\",\"inputs\":" << inputs
              << ",\"outputs\":" << outputs << ",\"sampleRate\":" << rate
              << ",\"buffer\":" << preferred << "}\n";
    ASIOExit();
    closeDriver();
    return 0;
  }

  if (args[0] == "play") {
    Wav wav;
    if (!readWav(argValue(args, "--wav"), wav)) {
      std::cerr << "cannot read wav\n";
      return 1;
    }
    if (!openDriver(argValue(args, "--driver"), error) || !initDriver(sysRef, error)) {
      std::cerr << error << "\n";
      closeDriver();
      return 1;
    }
    resample(wav, gSession.sampleRate, gSession.playLeft, gSession.playRight);
    const double start = argValue(args, "--start").empty() ? 0 : std::stod(argValue(args, "--start"));
    const size_t skip = size_t(std::max(0.0, start) * gSession.sampleRate);
    if (skip < gSession.playLeft.size()) {
      gSession.playLeft.erase(gSession.playLeft.begin(), gSession.playLeft.begin() + std::ptrdiff_t(skip));
      gSession.playRight.erase(gSession.playRight.begin(), gSession.playRight.begin() + std::ptrdiff_t(std::min(skip, gSession.playRight.size())));
    } else {
      gSession.playLeft.clear();
      gSession.playRight.clear();
    }
    gSession.play = true;
    gSession.loop = hasFlag(args, "--loop");
    gSession.dump = !argValue(args, "--dump").empty();
    ASIOExit();
    closeDriver();
    if (runStream(argValue(args, "--driver"), sysRef, error) != 0) {
      std::cerr << error << "\n";
      return 1;
    }
    float peak = 0;
    for (float sample : gSession.dumpLeft) peak = std::max(peak, std::abs(sample));
    for (float sample : gSession.dumpRight) peak = std::max(peak, std::abs(sample));
    if (gSession.dump && !writeWav(argValue(args, "--dump"), int(gSession.sampleRate), gSession.dumpLeft, gSession.dumpRight)) {
      std::cerr << "cannot write dump\n";
      return 1;
    }
    std::cout << "{\"frames\":" << gSession.dumpLeft.size() << ",\"played\":" << gSession.cursor
              << ",\"peak\":" << peak << ",\"sampleRate\":" << gSession.sampleRate << "}\n";
    return 0;
  }

  if (args[0] == "record") {
    const std::string outPath = argValue(args, "--out");
    if (outPath.empty()) {
      std::cerr << "record needs --out\n";
      return 1;
    }
    gSession.record = true;
    const double seconds = argValue(args, "--seconds").empty() ? 0 : std::stod(argValue(args, "--seconds"));
    if (!openDriver(argValue(args, "--driver"), error) || !initDriver(sysRef, error) || !createBuffers(error)) {
      std::cerr << (error.empty() ? "cannot open ASIO driver" : error) << "\n";
      closeDriver();
      return 1;
    }
    if (ASIOStart() != ASE_OK) {
      std::cerr << "ASIOStart failed\n";
      return 1;
    }
    const size_t limit = seconds > 0 ? size_t(seconds * gSession.sampleRate) : 0;
    while (!gSession.stop.load() && !stopRequested()) {
      if (limit && gSession.recLeft.size() >= limit) break;
      sleepMs(20);
    }
    ASIOStop();
    ASIODisposeBuffers();
    const int rate = int(gSession.sampleRate);
    ASIOExit();
    closeDriver();
    if (limit && gSession.recLeft.size() > limit) {
      gSession.recLeft.resize(limit);
      gSession.recRight.resize(std::min(limit, gSession.recRight.size()));
    }
    if (gSession.recRight.size() < gSession.recLeft.size()) gSession.recRight.resize(gSession.recLeft.size(), 0.f);
    if (!writeWav(outPath, rate, gSession.recLeft, gSession.recRight)) {
      std::cerr << "cannot write recording\n";
      return 1;
    }
    float peak = 0;
    for (float sample : gSession.recLeft) peak = std::max(peak, std::abs(sample));
    std::cout << "{\"frames\":" << gSession.recLeft.size() << ",\"peak\":" << peak << ",\"sampleRate\":" << rate << "}\n";
    return 0;
  }

  std::cerr << "usage: argon-asio-host list|info|play|record|panel\n";
  return 1;
}
