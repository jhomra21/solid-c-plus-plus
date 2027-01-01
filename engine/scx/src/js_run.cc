#include <utility>

#include "driver.h"
#include "js_driver.h"
#include "scx/js_app.h"

namespace scx {

int run(const JsAppSpec& spec, int argc, char** argv) {
  detail::AppConfig config{
      .name = spec.name,
      .title = spec.title.empty() ? spec.name : spec.title,
      .snap_size = spec.snap_size,
      .window_size = spec.window_size,
      .background = spec.background,
      .fonts = spec.fonts,
      .scenes = spec.scenes,
  };

  config.js = true;
  config.atlas_side = spec.atlas_side;
  config.op_words = spec.op_words;
  config.string_bytes = spec.string_bytes;
  config.update_function = spec.update_function;
  config.bundle = spec.bundle;
  config.services = spec.services;
  config.make_driver = [&spec, &config](const detail::DriverContext& context) {
    std::vector<std::pair<std::string, js::Value>> launch;

    if (spec.launch) launch = spec.launch(context.scene);

    return detail::make_js_driver(config, context, std::move(launch));
  };

  return detail::run_config(config, argc, argv);
}

}  // namespace scx
