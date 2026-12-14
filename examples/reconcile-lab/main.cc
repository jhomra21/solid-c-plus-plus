#include <cstdint>
#include <cstdio>
#include <exception>
#include <string>
#include <utility>

#include "scx/scx.h"

namespace {

/**
 * One scene per way a reconciler can go wrong (engine/tree/README.md, "State, the reconciler and
 * events"). Scene `name` is step 1 of that case and `name@N` is step N: the "go" button (key
 * "go", at (10, 10), 100 by 30) moves the state to the next step, so a tap on it from `name` must
 * give the tree of a fresh `name@2`.
 */
enum class Lab : std::uint8_t {
  kDupKeys,
  kRetype,
  kReorderKeyed,
  kReorderUnkeyed,
  kMoved,
  kText,
  kUnset,
  kStaleHandler,
  kInView,
  kTwice,
  kIds,
  kRefused,
  kTicker,
  kSpin,
  kInvisible,
  kCovered,
};

struct State {
  Lab lab = Lab::kText;
  int step = 1;
  int count = 0;
  int hits_a = 0;
  int hits_b = 0;
};

constexpr scx::Color kPage = scx::unpack_rgba8(0x121314ff);
constexpr scx::Color kInk = scx::unpack_rgba8(0xeff0f2ff);
constexpr scx::Color kBlue = scx::unpack_rgba8(0x4392f7ff);
constexpr scx::Color kGrey = scx::unpack_rgba8(0x808080ff);
constexpr int kBigCount = 300000;

/** Where every case draws, clear of the "go" button above it. */
scx::tree::Element body() { return scx::tree::col().key("body").absolute(10, 50).size(300, 140); }

scx::tree::Element label(const std::string& key, const std::string& content) {
  return scx::tree::text(content).key(key).font_size(13).color(kInk);
}

scx::tree::Element tile(const std::string& key) {
  return scx::tree::el().key(key).size(40, 20).fill(kBlue);
}

scx::tree::Element keyed_labels(std::initializer_list<const char*> order) {
  auto content = body();

  for (const char* name : order) content = std::move(content).child(label(name, name));

  return content;
}

scx::tree::Element reorder_unkeyed(bool second) {
  auto content = body();

  if (second) {
    return std::move(content)
        .child(scx::tree::text("B"))
        .child(scx::tree::text("A"))
        .child(scx::tree::text("C"));
  }

  return std::move(content)
      .child(scx::tree::text("A"))
      .child(scx::tree::text("B"))
      .child(scx::tree::el().size(40, 20).fill(kGrey));
}

scx::tree::Element moved(bool second) {
  auto first = scx::tree::col().key("p1").size(100, 40);
  auto other = scx::tree::col().key("p2").size(100, 40);

  if (second) {
    other = std::move(other).child(label("m", "moved"));
  } else {
    first = std::move(first).child(label("m", "moved"));
  }

  return body().child(std::move(first)).child(std::move(other));
}

scx::tree::Element unset(bool second) {
  auto box = scx::tree::el().key("box").size(60, 30);

  if (!second) box = std::move(box).fill(kBlue).radius(8).opacity(0.5F);

  return body().child(std::move(box));
}

scx::tree::Element stale_handler(const State& state, const scx::Cx<State>& cx, bool second) {
  const std::string hits =
      "a=" + std::to_string(state.hits_a) + " b=" + std::to_string(state.hits_b);

  auto target = scx::tree::el().key(second ? "b" : "a").absolute(0, 10).size(100, 40).fill(kBlue);

  target = std::move(target).on_press(
      cx.handler([second](State& next) { ++(second ? next.hits_b : next.hits_a); }));

  return body().child(label("hits", hits)).child(std::move(target));
}

scx::tree::Element in_view(const scx::Cx<State>& cx, bool second) {
  if (second) cx.handler([](State& next) { next.count = 99; })();

  return body().child(label("label", "in view"));
}

scx::tree::Element ids(int step) {
  auto content = body();

  if (step != 2) return std::move(content).child(label("label", "step " + std::to_string(step)));

  for (int index = 0; index < kBigCount; ++index) {
    content = std::move(content).child(scx::tree::el().size(1, 1));
  }

  return content;
}

scx::tree::Element refused(int step) {
  if (step == 2) {
    return body().child(scx::tree::text("bad").key("bad").child(scx::tree::el().size(4, 4)));
  }

  return body().child(label("label", "step " + std::to_string(step)));
}

scx::tree::Element covered() {
  return body()
      .child(scx::tree::el().key("under").size(100, 40).fill(kBlue))
      .child(scx::tree::el().key("over").absolute(0, 0).size(100, 40).fill(kGrey))
      .child(scx::tree::el().key("far").absolute(1000, 0).size(10, 10));
}

/**
 * A box whose gap alternates, and it has no children to space: a prop op that draws nothing
 * different, so the frame it asks for has no damage.
 */
scx::tree::Element invisible(int count) {
  const auto gap = static_cast<float>(count % 2 == 0 ? 0 : 6);

  return body().child(scx::tree::el().key("same").size(100, 40).fill(kBlue).gap(gap));
}

scx::tree::Element body_for(const State& state, const scx::Cx<State>& cx) {
  const bool second = state.step == 2;

  switch (state.lab) {
    case Lab::kDupKeys:
      return second ? keyed_labels({"a", "a"}) : keyed_labels({"a", "b"});
    case Lab::kRetype:
      return body().child(second ? label("x", "x") : tile("x"));
    case Lab::kReorderKeyed:
      return second ? keyed_labels({"c", "a", "b"}) : keyed_labels({"a", "b", "c"});
    case Lab::kReorderUnkeyed:
      return reorder_unkeyed(second);
    case Lab::kMoved:
      return moved(second);
    case Lab::kText:
      return body().child(label("label", second ? "two" : "one"));
    case Lab::kUnset:
      return unset(second);
    case Lab::kStaleHandler:
      return stale_handler(state, cx, second);
    case Lab::kInView:
      return in_view(cx, second);
    case Lab::kTwice:
    case Lab::kTicker:
    case Lab::kSpin:
      return body().child(label("count", "count=" + std::to_string(state.count)));
    case Lab::kIds:
      return ids(state.step);
    case Lab::kInvisible:
      return invisible(state.count);
    case Lab::kCovered:
      return covered();
    case Lab::kRefused:
      return refused(state.step);
  }

  return scx::tree::el();
}

/** How often the invisible scene changes its token. */
constexpr scx::Millis kInvisibleMs = 100;

/** Counts up every `delay` milliseconds, for ever. A delay of 0 is always due, so the clock never
 * idles. */
void arm(scx::Cx<State> cx, scx::Millis delay) {
  cx.after(delay, [cx, delay](State& next) {
    ++next.count;
    arm(cx, delay);
  });
}

void start(const State& state, const scx::Cx<State>& cx) {
  if (state.lab == Lab::kTicker) arm(cx, 1000);

  if (state.lab == Lab::kSpin) arm(cx, 0);

  if (state.lab == Lab::kInvisible) arm(cx, kInvisibleMs);
}

scx::tree::Element view(const State& state, const scx::Cx<State>& cx) {
  const Lab lab = state.lab;

  auto go = scx::tree::el().key("go").absolute(10, 10).size(100, 30).fill(kGrey).on_press(
      cx.handler([lab](State& next) {
        ++next.step;
        ++next.count;

        if (lab == Lab::kTwice) ++next.count;
      }));

  return scx::tree::col()
      .key("page")
      .w_full()
      .h_full()
      .fill(kPage)
      .child(std::move(go))
      .child(body_for(state, cx));
}

struct CaseName {
  const char* name;
  Lab lab;
  int last_step;
};

constexpr CaseName kCases[] = {
    {.name = "dup-keys", .lab = Lab::kDupKeys, .last_step = 2},
    {.name = "retype", .lab = Lab::kRetype, .last_step = 2},
    {.name = "reorder-keyed", .lab = Lab::kReorderKeyed, .last_step = 2},
    {.name = "reorder-unkeyed", .lab = Lab::kReorderUnkeyed, .last_step = 2},
    {.name = "moved", .lab = Lab::kMoved, .last_step = 2},
    {.name = "text", .lab = Lab::kText, .last_step = 2},
    {.name = "unset", .lab = Lab::kUnset, .last_step = 2},
    {.name = "stale-handler", .lab = Lab::kStaleHandler, .last_step = 2},
    {.name = "in-view", .lab = Lab::kInView, .last_step = 2},
    {.name = "twice", .lab = Lab::kTwice, .last_step = 2},
    {.name = "ids", .lab = Lab::kIds, .last_step = 3},
    {.name = "refused", .lab = Lab::kRefused, .last_step = 3},
    {.name = "ticker", .lab = Lab::kTicker, .last_step = 1},
    {.name = "spin", .lab = Lab::kSpin, .last_step = 1},
    {.name = "covered", .lab = Lab::kCovered, .last_step = 1},
    {.name = "invisible", .lab = Lab::kInvisible, .last_step = 1},
};

}  // namespace

int main(int argc, char** argv) {
  try {
    auto spec = scx::AppSpec<State>("scx-reconcile-lab")
                    .title("scx reconcile lab")
                    .size(320, 200)
                    .background(kPage)
                    .font("Inter-SemiBold.ttf", 600)
                    .view(view)
                    .on_start(start);

    for (const CaseName& entry : kCases) {
      const Lab lab = entry.lab;

      for (int step = 1; step <= entry.last_step; ++step) {
        const std::string name =
            step == 1 ? entry.name : std::string(entry.name) + "@" + std::to_string(step);

        spec.scene(name, [lab, step](State& state) {
          state.lab = lab;
          state.step = step;
        });
      }
    }

    return scx::run(spec, argc, argv);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
