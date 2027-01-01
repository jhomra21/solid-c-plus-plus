#include <cstdio>
#include <cstdlib>
#include <exception>
#include <fstream>
#include <iterator>
#include <string>

#include "gen_spec.h"
#include "scx/image/sha256.h"
#include "scx/scx.h"

namespace {

/**
 * scx-gen: the generated app of tools/tear (tear T2) as a C++ app. It reads the spec the gen-app
 * bundle reads (SCX_GEN_SPEC names the file) and builds each tree with the C++ builder, `Cx<State>`
 * and the Reconciler; an edit is a timer (`cx.after`) that shows the next tree, so the reconciler
 * turns one tree into the next the way a handler's state change does. It uses the app API only: no
 * Document, no OpWriter. `scx-gen --sha256 FILE` prints the SHA-256 of a file, the check of the
 * hash behind the drive `snap` step.
 */
struct State {
  scx::gen::Spec spec;
  std::size_t shown = 0;
};

scx::tree::Element build(const scx::gen::Tree& tree, std::size_t index, const scx::Cx<State>& cx) {
  const scx::gen::Node& node = tree.at(index);

  scx::tree::Element element =
      node.kind == scx::gen::Kind::kText ? scx::tree::text(node.text) : scx::tree::el();

  // The builder has no function for a text_input before Phase 3 M8.
  if (node.kind == scx::gen::Kind::kTextInput)
    element = scx::tree::Element(scx::tree::ElementType::kTextInput);

  if (node.key) element = std::move(element).key(*node.key);

  for (const auto& [prop, bits] : node.props) element = std::move(element).prop_bits(prop, bits);

  if (node.kind == scx::gen::Kind::kPressable)
    element = std::move(element).on_press(cx.handler([](State&) {}));

  for (const std::size_t child : node.children)
    element = std::move(element).child(build(tree, child, cx));

  return element;
}

scx::tree::Element view(const State& state, const scx::Cx<State>& cx) {
  return build(state.spec.states.at(state.shown), 0, cx);
}

void start(const State& state, const scx::Cx<State>& cx) {
  for (std::size_t edit = 1; edit < state.spec.states.size(); ++edit) {
    cx.after(static_cast<scx::Millis>(edit), [edit](State& next) { next.shown = edit; });
  }
}

std::string read_file(const char* path, bool& ok) {
  std::ifstream in(path, std::ios::binary);

  ok = static_cast<bool>(in);

  return {std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
}

int print_sha256(const char* path) {
  bool ok = false;
  const std::string bytes = read_file(path, ok);

  if (!ok) {
    std::fputs("scx-gen: cannot read ", stderr);
    std::fputs(path, stderr);
    std::fputs("\n", stderr);

    return 2;
  }

  // SAFETY: a std::string's chars are read as the bytes they hold.
  const auto* data = reinterpret_cast<const std::uint8_t*>(bytes.data());

  std::puts(scx::image::sha256_hex({data, bytes.size()}).c_str());

  return 0;
}

int fail(const char* message) {
  std::fputs("scx-gen: ", stderr);
  std::fputs(message, stderr);
  std::fputs("\n", stderr);

  return 2;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    if (argc == 3 && std::string(argv[1]) == "--sha256") return print_sha256(argv[2]);
    const char* path = std::getenv("SCX_GEN_SPEC");  // NOLINT(concurrency-mt-unsafe)

    if (path == nullptr) return fail("SCX_GEN_SPEC does not name a spec file");
    bool ok = false;
    const std::string text = read_file(path, ok);

    if (!ok) return fail((std::string("cannot read ") + path).c_str());
    auto spec = scx::gen::parse_spec(text);

    if (!spec) return fail((std::string(path) + ": " + spec.error()).c_str());
    State initial;

    initial.spec = std::move(*spec);

    return scx::run(scx::AppSpec<State>("scx-gen", std::move(initial))
                        .title("scx-gen")
                        .size(420, 400)
                        .background(scx::unpack_rgba8(0x121314ff))
                        .font("Inter-Regular.ttf", 400)
                        .font("Inter-SemiBold.ttf", 600)
                        .view(view)
                        .on_start(start),
                    argc, argv);
  } catch (const std::exception& error) {
    return fail(error.what());
  }
}
