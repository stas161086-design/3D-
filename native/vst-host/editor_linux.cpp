#include "editor.h"

#include "pluginterfaces/gui/iplugview.h"
#include "pluginterfaces/vst/ivsteditcontroller.h"

#include <X11/Xlib.h>
#include <X11/Xutil.h>

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <ctime>
#include <string>
#include <vector>

using namespace Steinberg;
using namespace Steinberg::Vst;

namespace {

class ComponentHandler : public IComponentHandler {
public:
  tresult PLUGIN_API queryInterface(const TUID iid, void** obj) override {
    if (FUnknownPrivate::iidEqual(iid, IComponentHandler::iid) || FUnknownPrivate::iidEqual(iid, FUnknown::iid)) {
      *obj = static_cast<IComponentHandler*>(this);
      addRef();
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1000; }
  uint32 PLUGIN_API release() override { return 1000; }
  tresult PLUGIN_API beginEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API performEdit(ParamID, ParamValue) override { return kResultOk; }
  tresult PLUGIN_API endEdit(ParamID) override { return kResultOk; }
  tresult PLUGIN_API restartComponent(int32) override { return kResultOk; }
};

class PlugFrame : public IPlugFrame {
public:
  Display* display = nullptr;
  Window window = 0;
  tresult PLUGIN_API queryInterface(const TUID iid, void** obj) override {
    if (FUnknownPrivate::iidEqual(iid, IPlugFrame::iid) || FUnknownPrivate::iidEqual(iid, FUnknown::iid)) {
      *obj = static_cast<IPlugFrame*>(this);
      addRef();
      return kResultOk;
    }
    *obj = nullptr;
    return kNoInterface;
  }
  uint32 PLUGIN_API addRef() override { return 1000; }
  uint32 PLUGIN_API release() override { return 1000; }
  tresult PLUGIN_API resizeView(IPlugView* view, ViewRect* size) override {
    if (!view || !size || !display || !window) return kInvalidArgument;
    XResizeWindow(display, window, std::max(80, int(size->getWidth())), std::max(40, int(size->getHeight())));
    view->onSize(size);
    return kResultOk;
  }
};

struct ParamRow {
  ParamID id = 0;
  std::string title;
  double value = 0;
};

std::string asciiTitle(const ParameterInfo& info) {
  std::string title;
  for (int i = 0; i < 127 && info.title[i]; i++) title.push_back(char(info.title[i] & 0x7f));
  return title.empty() ? "Parameter" : title;
}

}  // namespace

bool runPluginEditor(IEditController* controller, const std::string& title, int holdMs, std::string& mode, std::string& error) {
  if (!controller) {
    error = "plugin has no controller";
    return false;
  }
  static ComponentHandler handler;
  controller->setComponentHandler(&handler);

  Display* display = XOpenDisplay(nullptr);
  if (!display) {
    error = "cannot open X display";
    return false;
  }

  IPlugView* view = controller->createView(ViewType::kEditor);
  bool pluginView = view && view->isPlatformTypeSupported(kPlatformTypeX11EmbedWindowID) == kResultTrue;
  mode = pluginView ? "plugin" : "generic";

  std::vector<ParamRow> rows;
  const int32 count = controller->getParameterCount();
  for (int32 i = 0; i < count && int(rows.size()) < 24; i++) {
    ParameterInfo info{};
    if (controller->getParameterInfo(i, info) != kResultOk) continue;
    rows.push_back({info.id, asciiTitle(info), controller->getParamNormalized(info.id)});
  }

  ViewRect viewSize{0, 0, 420, 280};
  if (pluginView) view->getSize(&viewSize);
  int width = pluginView ? std::max(160, int(viewSize.getWidth())) : 420;
  int height = pluginView ? std::max(80, int(viewSize.getHeight())) : std::max(80, 36 + int(rows.size()) * 28);

  const int screen = DefaultScreen(display);
  Window window = XCreateSimpleWindow(display, RootWindow(display, screen), 80, 80, width, height, 1,
                                      BlackPixel(display, screen), WhitePixel(display, screen));
  XStoreName(display, window, title.c_str());
  XSelectInput(display, window, ExposureMask | ButtonPressMask | Button1MotionMask | StructureNotifyMask | KeyPressMask);
  Atom wmDelete = XInternAtom(display, "WM_DELETE_WINDOW", False);
  XSetWMProtocols(display, window, &wmDelete, 1);
  XMapRaised(display, window);
  XFlush(display);

  static PlugFrame frame;
  frame.display = display;
  frame.window = window;
  if (pluginView) {
    view->setFrame(&frame);
    if (view->attached(reinterpret_cast<void*>(window), kPlatformTypeX11EmbedWindowID) != kResultOk) {
      pluginView = false;
      mode = "generic";
      view->setFrame(nullptr);
      width = 420;
      height = std::max(80, 36 + int(rows.size()) * 28);
      XResizeWindow(display, window, width, height);
      XClearArea(display, window, 0, 0, 0, 0, True);
    }
  }

  const auto started = std::chrono::steady_clock::now();
  bool running = true;
  while (running) {
    while (XPending(display)) {
      XEvent event{};
      XNextEvent(display, &event);
      if (event.type == ClientMessage && Atom(event.xclient.data.l[0]) == wmDelete) running = false;
      if (event.type == Expose && !pluginView) {
        GC gc = DefaultGC(display, screen);
        XSetForeground(display, gc, BlackPixel(display, screen));
        XDrawString(display, window, gc, 12, 20, title.c_str(), int(title.size()));
        for (size_t i = 0; i < rows.size(); i++) {
          const int y = 36 + int(i) * 28;
          char line[160];
          std::snprintf(line, sizeof(line), "%s  %.2f", rows[i].title.c_str(), rows[i].value);
          XDrawString(display, window, gc, 12, y + 12, line, int(std::char_traits<char>::length(line)));
          XDrawRectangle(display, window, gc, 220, y, 180, 16);
          XFillRectangle(display, window, gc, 220, y, int(rows[i].value * 180), 16);
        }
      }
      if (!pluginView && (event.type == ButtonPress || event.type == MotionNotify) && event.xbutton.x >= 220) {
        const int index = (event.xbutton.y - 36) / 28;
        if (index >= 0 && index < int(rows.size())) {
          const double value = std::clamp((event.xbutton.x - 220) / 180.0, 0.0, 1.0);
          rows[index].value = value;
          controller->setParamNormalized(rows[index].id, value);
          XClearArea(display, window, 0, 0, 0, 0, True);
        }
      }
    }
    if (holdMs > 0) {
      const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - started).count();
      if (elapsed >= holdMs) running = false;
    }
    if (running) {
      timespec pause{0, 10 * 1000 * 1000};
      nanosleep(&pause, nullptr);
    }
  }

  if (pluginView) {
    view->removed();
    view->release();
  } else if (view) {
    view->release();
  }
  XDestroyWindow(display, window);
  XCloseDisplay(display);
  return true;
}
