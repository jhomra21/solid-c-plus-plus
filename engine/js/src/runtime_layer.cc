#include "scx/js/runtime_layer.h"

#include <cstdlib>
#include <format>
#include <fstream>
#include <iostream>
#include <iterator>

#include "scx/core/startup_trace.h"

namespace scx::js {

namespace {

std::string environment(const char* name) {
  const char* value = std::getenv(name);

  return value == nullptr ? "" : value;
}

std::string_view kind_name(StartupImageKind kind) {
  switch (kind) {
    case StartupImageKind::kNone:
      return "none";
    case StartupImageKind::kSnapshot:
      return "snapshot";
    case StartupImageKind::kCodeCache:
      return "code-cache";
  }

  return "none";
}

std::string warning_json(std::string_view kind, std::string_view reason) {
  std::string escaped;

  for (const char letter : reason) {
    if (letter == '"' || letter == '\\') escaped += '\\';
    escaped += static_cast<unsigned char>(letter) < 0x20 ? ' ' : letter;
  }

  return std::format(
      R"({{"type":"warning","kind":"startup_image_refused","image":"{}","reason":"{}"}})", kind,
      escaped);
}

}  // namespace

Result<RuntimeLayer> open_runtime_layer(const RuntimeLayerFiles& files) {
  std::ifstream script(files.script, std::ios::binary);

  if (!script) {
    return std::unexpected(Error{.message = "cannot read " + files.script.string()});
  }

  RuntimeLayer layer;

  layer.source.assign(std::istreambuf_iterator<char>(script), std::istreambuf_iterator<char>());
  layer.name = files.script.filename().string();
  const std::string wanted = environment("SCX_JS_STARTUP");

  if (wanted == "none" || (wanted != "code-cache" && files.snapshot.empty())) return layer;

  const bool code_cache = wanted == "code-cache";

  layer.kind = code_cache ? StartupImageKind::kCodeCache : StartupImageKind::kSnapshot;
  layer.file = code_cache ? files.code_cache : files.snapshot;

  if (const std::string named = environment("SCX_JS_STARTUP_FILE"); !named.empty()) {
    layer.file = named;
  }

  return layer;
}

backend::Options with_layer(backend::Options options, const RuntimeLayer& layer) {
  options.startup_image = layer.kind;
  options.startup_file = layer.file;
  options.runtime_script = layer.source;

  return options;
}

namespace {

/** What the trace says became of the image: "none", "snapshot: used", "code-cache: refused", ... */
std::string describe_outcome(const StartupOutcome& outcome) {
  if (outcome.requested == StartupImageKind::kNone) return "none";

  std::string state = ": refused";

  if (outcome.used)
    state = ": used";
  else if (outcome.missing)
    state = ": missing";

  return std::string(kind_name(outcome.requested)) + state;
}

/** One warning line for an image that was there and was refused (a missing one is not a warning).
 */
void warn_if_refused(const StartupOutcome& outcome) {
  if (outcome.requested != StartupImageKind::kNone && !outcome.used && !outcome.missing) {
    std::cerr << warning_json(kind_name(outcome.requested), outcome.reason) << '\n';
  }
}

}  // namespace

Result<void> load_runtime_layer(Runtime& runtime, const RuntimeLayer& layer) {
  const StartupOutcome outcome = runtime.startup_outcome();

  startup::mark("js_runtime_layer_start");
  warn_if_refused(outcome);

  auto loaded = runtime.load_runtime_script(layer.source, layer.name);

  startup::mark("js_runtime_layer_done");

  // The code cache can be refused only while compiling, so the outcome is read again.
  const StartupOutcome after = runtime.startup_outcome();

  if (outcome.used && !after.used) warn_if_refused(after);

  const std::string how = describe_outcome(after);

  startup::tag("js_startup", how);

  if (startup::enabled()) {
    std::cerr << std::format(R"({{"type":"js_startup","image":"{}","how":"{}"}})",
                             kind_name(after.requested), how)
              << '\n';
  }

  if (!loaded) return std::unexpected(std::move(loaded.error()));

  return {};
}

}  // namespace scx::js
