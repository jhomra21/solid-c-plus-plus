#include <fstream>
#include <iostream>
#include <sstream>

#include "script.h"
#include "scx/tree/dump.h"

namespace scx::detail {

namespace {

/** The native host: a Driver, which does each step to the end (a headless run never pends). */
class DriverHost final : public script::ScriptHost {
 public:
  explicit DriverHost(const ScriptEnv& env) : env_(env) {}

  tree::Document& document() override { return *env_.document; }

  void layout() override {
    env_.document->update_layout(*env_.font, env_.size.width, env_.size.height);
  }

  float width() const override { return env_.size.width; }
  float height() const override { return env_.size.height; }
  std::uint32_t now_ms() const override { return env_.runtime->now_ms(); }

  script::StepResult input(std::span<const tree::PointerInput> inputs) override {
    return finished(env_.runtime->input(inputs));
  }

  script::StepResult wait(Millis ms) override {
    return finished(env_.runtime->advance_to(env_.runtime->now() + ms));
  }

  script::StepResult wait_idle() override { return finished(env_.runtime->run_until_idle()); }

  script::StepResult snap(const std::filesystem::path& path) override {
    return finished(env_.frames->snap(path));
  }

  script::StepResult write_tree(const std::filesystem::path& path) override {
    std::ofstream out(path, std::ios::binary);

    out << tree::dump_json(env_.document->tree());
    out.flush();

    if (!out) return std::unexpected("cannot write " + path.string());

    return script::Progress::kDone;
  }

 private:
  static script::StepResult finished(const Outcome& outcome) {
    if (!outcome) return std::unexpected(outcome.error());

    return script::Progress::kDone;
  }

  ScriptEnv env_;
};

}  // namespace

std::expected<ParsedScript, std::string> load_script(const std::filesystem::path& path) {
  const std::ifstream in(path, std::ios::binary);

  if (!in) return std::unexpected("--script " + path.string() + ": cannot read the file");
  std::ostringstream text;

  text << in.rdbuf();

  return script::parse_script(text.str(), "--script " + path.string());
}

Outcome run_script(const ParsedScript& script, const ScriptEnv& env) {
  DriverHost host(env);
  script::ScriptMachine machine(script, host, env.out);

  for (;;) {
    switch (machine.next()) {
      case script::ScriptMachine::State::kRan:
        break;
      case script::ScriptMachine::State::kFinished:
        return {};
      case script::ScriptMachine::State::kFailed:
        return std::unexpected(machine.error());
      case script::ScriptMachine::State::kPending:
        return std::unexpected("a step stayed pending in a run that finishes every step");
    }
  }
}

}  // namespace scx::detail
