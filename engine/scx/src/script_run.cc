#include <cmath>
#include <format>
#include <fstream>
#include <iostream>

#include "script.h"
#include "scx/tree/dump.h"
#include "scx/tree/hit_test.h"
#include "scx/tree/query.h"

namespace scx::detail {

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

class Runner {
 public:
  explicit Runner(const ScriptEnv& env) : env_(env) {}

  Outcome run(const ParsedScript& script) {
    for (const Step& step : script.steps) {
      Outcome outcome = run_step(step);

      if (!outcome) {
        return std::unexpected(
            std::format("script step {} ({}): {}", step.number, describe(step), outcome.error()));
      }

      *env_.out << std::format(R"({{"type":"step","n":{},"step":{},"ok":true}})", step.number,
                               tree::json_string(describe(step)))
                << '\n';
    }

    return {};
  }

 private:
  Outcome run_step(const Step& step) {
    return std::visit([&](const auto& body) { return run_body(body); }, step.body);
  }

  void layout() const {
    env_.document->update_layout(*env_.font, env_.size.width, env_.size.height);
  }

  /** Why a point is not on the node: what is there instead, as the message says it. */
  static std::string describe_cover(const tree::Tree& tree,
                                    const std::optional<tree::HitResult>& hit) {
    if (!hit) return "nothing";
    const tree::Node* other = tree.node(hit->index);
    const std::string* name = other != nullptr ? other->props.str(tree::PropId::kKey) : nullptr;

    return name != nullptr ? "\"" + *name + "\"" : "a node with no key";
  }

  /** Where a tap on the node would land, or why it would not land on the node. */
  std::expected<Point, std::string> centre_of(const std::string& key) const {
    layout();
    const tree::Tree& tree = env_.document->tree();
    const auto found = tree::find_by_key(tree, env_.document->live_slots(), key);

    if (!found) return std::unexpected(std::format("no node has the key \"{}\"", key));
    const Rect& box = found->window_rect;

    if (box.width <= 0 || box.height <= 0) {
      return std::unexpected(std::format("\"{}\" has no area (a size or a scale of 0)", key));
    }

    const Point centre{.x = box.x + (box.width / 2), .y = box.y + (box.height / 2)};

    if (!inside_window(centre)) {
      return std::unexpected(
          std::format("\"{}\" is culled: its centre ({}, {}) is outside the {}x{} window", key,
                      centre.x, centre.y, env_.size.width, env_.size.height));
    }

    const auto hit = tree::hit_test(tree, env_.document->live_slots(), centre.x, centre.y);

    if (!hit || !tree.contains(found->index, hit->index)) {
      return std::unexpected(
          std::format("\"{}\" is clipped away or covered: at ({}, {}) there is {}", key, centre.x,
                      centre.y, describe_cover(tree, hit)));
    }

    return centre;
  }

  bool inside_window(const Point& at) const {
    return at.x >= 0 && at.y >= 0 && at.x < env_.size.width && at.y < env_.size.height;
  }

  Outcome press(const PointerStep& step) {
    Point at = step.at.value_or(Point{});

    if (step.key) {
      auto centre = centre_of(*step.key);

      if (!centre) return std::unexpected(centre.error());
      at = *centre;
    }

    std::vector<tree::PointerInput> inputs;
    const std::uint32_t time = env_.runtime->now_ms();

    const auto make = [&](tree::PointerInput::Kind kind) {
      return tree::PointerInput{.kind = kind, .x = at.x, .y = at.y, .time_ms = time};
    };

    for (std::uint32_t at_burst = 0; at_burst < step.burst; ++at_burst) {
      if (step.action != PointerStep::Action::kUp)
        inputs.push_back(make(tree::PointerInput::Kind::kDown));

      if (step.action != PointerStep::Action::kDown)
        inputs.push_back(make(tree::PointerInput::Kind::kUp));
    }

    return env_.runtime->input(inputs);
  }

  Outcome run_body(const PointerStep& step) {
    Outcome outcome = press(step);

    if (!step.expect_error) return outcome;

    if (outcome) {
      return std::unexpected(std::format(
          "expected a failure containing \"{}\", but the step succeeded", *step.expect_error));
    }

    if (!outcome.error().contains(*step.expect_error)) {
      return std::unexpected(std::format("expected a failure containing \"{}\", got: {}",
                                         *step.expect_error, outcome.error()));
    }

    return {};
  }

  Outcome run_body(const WaitStep& step) const {
    if (step.idle) return env_.runtime->run_until_idle();

    return env_.runtime->advance_to(env_.runtime->now() + step.ms.value_or(0));
  }

  Outcome run_body(const SnapStep& step) {
    layout();

    return env_.frames->snap(step.path);
  }

  Outcome run_body(const TreeStep& step) {
    layout();
    std::ofstream out(step.path, std::ios::binary);

    out << tree::dump_json(env_.document->tree());
    out.flush();

    if (!out) return std::unexpected("cannot write " + step.path.string());

    return {};
  }

  static Outcome check_rect(const tree::Found& found, const tree::Node& node,
                            const RectCheck& check, double tolerance) {
    const Rect& have = check.window ? found.window_rect : node.rect;
    const Rect& want = check.rect;

    const bool same = std::abs(have.x - want.x) <= tolerance &&
                      std::abs(have.y - want.y) <= tolerance &&
                      std::abs(have.width - want.width) <= tolerance &&
                      std::abs(have.height - want.height) <= tolerance;

    if (same) return {};

    return std::unexpected(std::format(
        "{} is ({}, {}, {}, {}), not ({}, {}, {}, {})", check.window ? "window_rect" : "rect",
        have.x, have.y, have.width, have.height, want.x, want.y, want.width, want.height));
  }

  static Outcome check_prop(const tree::Node& node, const PropCheck& check, double tolerance) {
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

      if (std::abs(have - *number) <= tolerance) return {};

      return std::unexpected(std::format("prop \"{}\" is {}, not {}", info.name, actual, *number));
    }

    const auto& want = std::get<std::string>(check.equals);

    if (numeric || actual != want) {
      return std::unexpected(std::format(R"(prop "{}" is {}, not "{}")", info.name, actual, want));
    }

    return {};
  }

  Outcome run_body(const AssertStep& step) {
    layout();
    const tree::Tree& tree = env_.document->tree();
    const auto found = tree::find_by_key(tree, env_.document->live_slots(), step.key);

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

    if (have == want) return {};

    return std::unexpected(
        std::format("text is {}, not {}", tree::json_string(have), tree::json_string(want)));
  }

  ScriptEnv env_;
};

}  // namespace

Outcome run_script(const ParsedScript& script, const ScriptEnv& env) {
  return Runner(env).run(script);
}

}  // namespace scx::detail
