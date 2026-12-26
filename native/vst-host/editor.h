#pragma once

#include "pluginterfaces/vst/ivsteditcontroller.h"

#include <string>

// Opens a plugin window. Uses the plugin view when the plugin provides one,
// otherwise a host window with the plugin parameters. On close, params holds
// the values left by the user. holdMs > 0 closes the window automatically.
bool runPluginEditor(Steinberg::Vst::IEditController* controller, const std::string& title, int holdMs, std::string& mode, std::string& error);
