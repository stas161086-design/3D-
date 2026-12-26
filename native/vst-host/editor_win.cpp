#include "editor.h"

#include "pluginterfaces/gui/iplugview.h"

#include <windows.h>

#include <algorithm>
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
  HWND hwnd = nullptr;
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
    if (!view || !size || !hwnd) return kInvalidArgument;
    RECT rect{0, 0, std::max<LONG>(80, size->getWidth()), std::max<LONG>(40, size->getHeight())};
    AdjustWindowRect(&rect, WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU, FALSE);
    SetWindowPos(hwnd, nullptr, 0, 0, rect.right - rect.left, rect.bottom - rect.top, SWP_NOMOVE | SWP_NOZORDER);
    view->onSize(size);
    return kResultOk;
  }
};

struct ParamRow {
  ParamID id = 0;
  std::wstring title;
  double value = 0;
};

struct EditorState {
  IEditController* controller = nullptr;
  IPlugView* view = nullptr;
  bool pluginView = false;
  std::vector<ParamRow> rows;
  HWND hwnd = nullptr;
};

std::wstring wideTitle(const ParameterInfo& info) {
  std::wstring title;
  for (int i = 0; i < 127 && info.title[i]; i++) title.push_back(wchar_t(info.title[i]));
  return title.empty() ? L"Parameter" : title;
}

EditorState* stateOf(HWND hwnd) {
  return reinterpret_cast<EditorState*>(GetWindowLongPtr(hwnd, GWLP_USERDATA));
}

void paintGeneric(HWND hwnd, EditorState* state) {
  PAINTSTRUCT paint{};
  HDC dc = BeginPaint(hwnd, &paint);
  RECT client{};
  GetClientRect(hwnd, &client);
  FillRect(dc, &client, reinterpret_cast<HBRUSH>(GetStockObject(WHITE_BRUSH)));
  SetBkMode(dc, TRANSPARENT);
  for (size_t i = 0; i < state->rows.size(); i++) {
    const int y = 12 + int(i) * 28;
    TextOutW(dc, 12, y, state->rows[i].title.c_str(), int(state->rows[i].title.size()));
    RECT bar{220, y, 400, y + 16};
    Rectangle(dc, bar.left, bar.top, bar.right, bar.bottom);
    RECT fill{220, y, 220 + int(state->rows[i].value * 180), y + 16};
    FillRect(dc, &fill, reinterpret_cast<HBRUSH>(GetStockObject(GRAY_BRUSH)));
  }
  EndPaint(hwnd, &paint);
}

void applyClick(EditorState* state, int x, int y) {
  if (state->pluginView || x < 220) return;
  const int index = (y - 12) / 28;
  if (index < 0 || index >= int(state->rows.size())) return;
  const double value = std::clamp((x - 220) / 180.0, 0.0, 1.0);
  state->rows[index].value = value;
  state->controller->setParamNormalized(state->rows[index].id, value);
  InvalidateRect(state->hwnd, nullptr, TRUE);
}

LRESULT CALLBACK editorProc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam) {
  EditorState* state = stateOf(hwnd);
  switch (msg) {
    case WM_PAINT:
      if (state && !state->pluginView) paintGeneric(hwnd, state);
      else break;
      return 0;
    case WM_LBUTTONDOWN:
    case WM_MOUSEMOVE:
      if (state && (msg == WM_LBUTTONDOWN || (wparam & MK_LBUTTON))) applyClick(state, LOWORD(lparam), HIWORD(lparam));
      return 0;
    case WM_TIMER:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
    default:
      break;
  }
  return DefWindowProc(hwnd, msg, wparam, lparam);
}

}  // namespace

bool runPluginEditor(IEditController* controller, const std::string& title, int holdMs, std::string& mode, std::string& error) {
  if (!controller) {
    error = "plugin has no controller";
    return false;
  }
  static ComponentHandler handler;
  controller->setComponentHandler(&handler);

  EditorState state;
  state.controller = controller;
  state.view = controller->createView(ViewType::kEditor);
  state.pluginView = state.view && state.view->isPlatformTypeSupported(kPlatformTypeHWND) == kResultTrue;
  mode = state.pluginView ? "plugin" : "generic";
  const int32 count = controller->getParameterCount();
  for (int32 i = 0; i < count && int(state.rows.size()) < 24; i++) {
    ParameterInfo info{};
    if (controller->getParameterInfo(i, info) != kResultOk) continue;
    state.rows.push_back({info.id, wideTitle(info), controller->getParamNormalized(info.id)});
  }

  ViewRect viewSize{0, 0, 420, 280};
  if (state.pluginView) state.view->getSize(&viewSize);
  int width = state.pluginView ? std::max(160, int(viewSize.getWidth())) : 420;
  int height = state.pluginView ? std::max(80, int(viewSize.getHeight())) : std::max(80, 24 + int(state.rows.size()) * 28);

  WNDCLASSW cls{};
  cls.lpfnWndProc = editorProc;
  cls.hInstance = GetModuleHandleW(nullptr);
  cls.lpszClassName = L"ArgonVstEditor";
  cls.hbrBackground = reinterpret_cast<HBRUSH>(GetStockObject(WHITE_BRUSH));
  cls.hCursor = LoadCursor(nullptr, IDC_ARROW);
  RegisterClassW(&cls);

  std::wstring wide(title.begin(), title.end());
  state.hwnd = CreateWindowExW(0, cls.lpszClassName, wide.c_str(), WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU,
                               CW_USEDEFAULT, CW_USEDEFAULT, width + 16, height + 39, nullptr, nullptr, cls.hInstance, nullptr);
  if (!state.hwnd) {
    error = "cannot create plugin window";
    if (state.view) state.view->release();
    return false;
  }
  SetWindowLongPtr(state.hwnd, GWLP_USERDATA, reinterpret_cast<LONG_PTR>(&state));
  static PlugFrame frame;
  frame.hwnd = state.hwnd;
  if (state.pluginView) {
    state.view->setFrame(&frame);
    if (state.view->attached(state.hwnd, kPlatformTypeHWND) != kResultOk) {
      state.pluginView = false;
      mode = "generic";
      state.view->setFrame(nullptr);
      width = 420;
      height = std::max(80, 24 + int(state.rows.size()) * 28);
      SetWindowPos(state.hwnd, nullptr, 0, 0, width + 16, height + 39, SWP_NOMOVE | SWP_NOZORDER);
    }
  }
  ShowWindow(state.hwnd, SW_SHOW);
  UpdateWindow(state.hwnd);
  if (holdMs > 0) SetTimer(state.hwnd, 1, UINT(holdMs), nullptr);

  MSG msg{};
  while (GetMessage(&msg, nullptr, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessage(&msg);
  }

  if (state.pluginView) state.view->removed();
  if (state.view) state.view->release();
  return true;
}
