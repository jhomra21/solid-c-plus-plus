#include "scx/script_machine.h"

#include <cmath>
#include <format>
#include <ostream>

#include "scx/core/nth.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/query.h"

namespace scx::script {

namespace {

const char* action_name(PointerStep::Action action) {
  if (action == PointerStep::Action::kDown) return "down";

  return action == PointerStep::Action::kUp ? "up" : "tap";
}

std::string describe_pointer(const PointerStep& pointer) {
  const Point at = pointer.at.value_or(Point{});

  const std::string target =
      pointer.key ? tree::json_string(*pointer.key) : std::format("({}, {})", at.x, at.y);

  return std::format("pointer {} {}", action_name(pointer.action), target);
}

/** The step as a person reads it in a message: `pointer tap "switch"`. */
std::string describe(const Step& step) {
  if (const auto* pointer = std::get_if<PointerStep>(&step.body)) {
    return describe_pointer(*pointer);
  }

  if (const auto* wait = std::get_if<WaitStep>(&step.body)) {
    return wait->idle ? "wait idle" : std::format("wait {} ms", wait->ms.value_or(0));
  }

  if (const auto* assertion = std::get_if<AssertStep>(&step.body)) {
    return "assert " + tree::json_string(assertion->key);
  }

  return std::holds_alternative<SnapStep>(step.body) ? "snap" : "tree";
}

/** Why a point is not on the node: what is there instead, as the message says it. */
std::string describe_cover(const tree::Tree& tree, const std::optional<tree::HitResult>& hit) {
  if (!hit) return "nothing";
  const tree::Node* other = tree.node(hit->index);
  const std::string* name = other != nullptr ? other->props.str(tree::PropId::kKey) : nullptr;

  return name != nullptr ? "\"" + *name + "\"" : "a node with no key";
}

StepResult done() { return Progress::kDone; }

/** A step that fails when the app's own check says so, as the pointer's expect_error asks. */
StepResult judge(const PointerStep& step, const std::optional<std::string>& error) {
  const std::string wanted = step.expect_error.value_or(std::string());

  if (!error) {
    return std::unexpected(
        std::format("expected a failure containing \"{}\", but the step succeeded", wanted));
  }

  if (!error->contains(wanted)) {
    return std::unexpected(
        std::format("expected a failure containing \"{}\", got: {}", wanted, *error));
  }

  return done();
}

std::optional<std::string> problem_of(const StepResult& result) {
  if (result) return std::nullopt;

  return result.error();
}

StepResult check_rect(const tree::Found& found, const tree::Node& node, const RectCheck& check,
                      double tolerance) {
  const Rect& have = check.window ? found.window_rect : node.rect;
  const Rect& want = check.rect;

  const bool same = std::abs(have.x - want.x) <= tolerance &&
                    std::abs(have.y - want.y) <= tolerance &&
                    std::abs(have.width - want.width) <= tolerance &&
                    std::abs(have.height - want.height) <= tolerance;

  if (same) return done();

  return std::unexpected(std::format(
      "{} is ({}, {}, {}, {}), not ({}, {}, {}, {})", check.window ? "window_rect" : "rect", have.x,
      have.y, have.width, have.height, want.x, want.y, want.width, want.height));
}

StepResult check_prop(const tree::Node& node, const PropCheck& check, double tolerance) {
  const tree::PropInfo& info = *check.info;

  if (!node.props.has(info.id))
    return std::unexpected(std::format("has no prop \"{}\" set", info.name));
  const std::string actual = tree::prop_text(node.props, info);
  const bool numeric = info.kind == tree::PropKind::kF32 || info.kind == tree::PropKind::kU32;

  if (const auto* number = std::get_if<double>(&check.equals)) {
    const double have = info.kind == tree::PropKind::kF32
                            ? static_cast<double>(node.props.f32(info.id))
                            : static_cast<double>(node.props.u32(info.id));

    if (!numeric)
      return std::unexpected(std::format("prop \"{}\" is {}, not a number", info.name, actual));

    if (std::abs(have - *number) <= tolerance) return done();

    return std::unexpected(std::format("prop \"{}\" is {}, not {}", info.name, actual, *number));
  }

  const auto& want = std::get<std::string>(check.equals);

  if (numeric || actual != want) {
    return std::unexpected(std::format(R"(prop "{}" is {}, not "{}")", info.name, actual, want));
  }

  return done();
}

}  // namespace

ScriptMachine::ScriptMachine(const ParsedScript& script, ScriptHost& host, std::ostream* out)
    : script_(&script), host_(&host), out_(out) {}

ScriptMachine::State ScriptMachine::next() {
  if (failed_) return State::kFailed;

  if (pending_) return resume(std::nullopt);

  if (index_ >= script_->steps.size()) return State::kFinished;
  const Step& step = nth(script_->steps, index_);
  const StepResult result = run_step(step);

  if (!result) return fail(step, result.error());

  if (*result == Progress::kPending) {
    pending_ = true;

    return State::kPending;
  }

  return complete(step);
}

ScriptMachine::State ScriptMachine::resume(const std::optional<std::string>& error) {
  if (failed_) return State::kFailed;

  if (!pending_) return next();
  pending_ = false;
  const Step& step = nth(script_->steps, index_);
  std::optional<std::string> problem = error;

  if (const auto* pointer = std::get_if<PointerStep>(&step.body);
      pointer && pointer->expect_error) {
    problem = problem_of(judge(*pointer, error));
  }

  if (problem) return fail(step, *problem);

  return complete(step);
}

ScriptMachine::State ScriptMachine::fail(const Step& step, const std::string& message) {
  failed_ = true;
  pending_ = false;
  error_ = std::format("script step {} ({}): {}", step.number, describe(step), message);

  return State::kFailed;
}

ScriptMachine::State ScriptMachine::complete(const Step& step) {
  if (out_ != nullptr) {
    *out_ << std::format(R"({{"type":"step","n":{},"step":{},"ok":true}})", step.number,
                         tree::json_string(describe(step)))
          << '\n';
  }

  ++index_;

  return State::kRan;
}

StepResult ScriptMachine::run_step(const Step& step) {
  return std::visit([&](const auto& body) { return run_body(body); }, step.body);
}

/** Where a tap on the node would land, or why it would not land on the node. */
std::expected<Point, std::string> ScriptMachine::centre_of(const std::string& key) const {
  host_->layout();
  const tree::Document& document = host_->document();
  const tree::Tree& tree = document.tree();
  const auto found = tree::find_by_key(tree, document.live_slots(), key);

  if (!found) return std::unexpected(std::format("no node has the key \"{}\"", key));
  const Rect& box = found->window_rect;

  if (box.width <= 0 || box.height <= 0) {
    return std::unexpected(std::format("\"{}\" has no area (a size or a scale of 0)", key));
  }

  const Point centre{.x = box.x + (box.width / 2), .y = box.y + (box.height / 2)};

  const bool inside =
      centre.x >= 0 && centre.y >= 0 && centre.x < host_->width() && centre.y < host_->height();

  if (!inside) {
    return std::unexpected(
        std::format("\"{}\" is culled: its centre ({}, {}) is outside the {}x{} window", key,
                    centre.x, centre.y, host_->width(), host_->height()));
  }

  const auto hit = tree::hit_test(tree, document.live_slots(), centre.x, centre.y);

  if (!hit || !tree.contains(found->index, hit->index)) {
    return std::unexpected(std::format("\"{}\" is clipped away or covered: at ({}, {}) there is {}",
                                       key, centre.x, centre.y, describe_cover(tree, hit)));
  }

  return centre;
}

StepResult ScriptMachine::press(const PointerStep& step) {
  Point at = step.at.value_or(Point{});

  if (step.key) {
    auto centre = centre_of(*step.key);

    if (!centre) return std::unexpected(centre.error());
    at = *centre;
  }

  std::vector<tree::PointerInput> inputs;
  const std::uint32_t time = host_->now_ms();

  const auto make = [&](tree::PointerInput::Kind kind) {
    return tree::PointerInput{.kind = kind, .x = at.x, .y = at.y, .time_ms = time};
  };

  for (std::uint32_t at_burst = 0; at_burst < step.burst; ++at_burst) {
    if (step.action != PointerStep::Action::kUp)
      inputs.push_back(make(tree::PointerInput::Kind::kDown));

    if (step.action != PointerStep::Action::kDown)
      inputs.push_back(make(tree::PointerInput::Kind::kUp));
  }

  return host_->input(inputs);
}

StepResult ScriptMachine::run_body(const PointerStep& step) {
  const StepResult result = press(step);

  if (!step.expect_error) return result;

  // A pending step is judged when the page resumes it with what the app reported.
  if (result && *result == Progress::kPending) return result;

  return judge(step, problem_of(result));
}

StepResult ScriptMachine::run_body(const WaitStep& step) {
  if (step.idle) return host_->wait_idle();

  return host_->wait(step.ms.value_or(0));
}

StepResult ScriptMachine::run_body(const SnapStep& step) {
  host_->layout();

  return host_->snap(step.path);
}

StepResult ScriptMachine::run_body(const TreeStep& step) {
  host_->layout();

  return host_->write_tree(step.path);
}

StepResult ScriptMachine::run_body(const AssertStep& step) {
  host_->layout();
  const tree::Document& document = host_->document();
  const tree::Tree& tree = document.tree();
  const auto found = tree::find_by_key(tree, document.live_slots(), step.key);

  if (!found) return std::unexpected(std::format("no node has the key \"{}\"", step.key));
  const tree::Node& node = *tree.node(found->index);

  if (const auto* rect = std::get_if<RectCheck>(&step.check)) {
    return check_rect(*found, node, *rect, step.tolerance);
  }

  if (const auto* prop = std::get_if<PropCheck>(&step.check)) {
    return check_prop(node, *prop, step.tolerance);
  }

  const std::string have = tree::text_content(tree, node);
  const std::string& want = std::get<TextCheck>(step.check).text;

  if (have == want) return done();

  return std::unexpected(
      std::format("text is {}, not {}", tree::json_string(have), tree::json_string(want)));
}

}  // namespace scx::script
