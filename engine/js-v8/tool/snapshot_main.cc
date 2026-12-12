// scx-js-snapshot: builds the V8 startup images of the shared runtime script (D-46).
//
//   scx-js-snapshot snapshot   --script FILE --out FILE [--lazy] [--probe
//   unregistered-reference|native-buffer] scx-js-snapshot code-cache --script FILE --out FILE
//
// One JSON line on stdout when it worked; a message on stderr and exit status 1 when it did not,
// and then no output file is written (a file that exists is left as it was). The probes are test
// hooks: they put something unsafe in the context first
// (engine/js-v8/include/scx/js_v8/snapshot.h).

#include <cstdio>
#include <exception>
#include <filesystem>
#include <format>
#include <iostream>
#include <span>
#include <string>
#include <string_view>

#include "scx/core/nth.h"
#include "scx/js_v8/snapshot.h"

namespace {

struct Arguments {
  std::string command;
  std::filesystem::path script;
  std::filesystem::path out;
  bool eager = true;
  scx::js_v8::SnapshotProbe probe = scx::js_v8::SnapshotProbe::kNone;
};

bool parse_probe(std::string_view name, scx::js_v8::SnapshotProbe& probe) {
  if (name == "unregistered-reference") {
    probe = scx::js_v8::SnapshotProbe::kUnregisteredReference;
  } else if (name == "native-buffer") {
    probe = scx::js_v8::SnapshotProbe::kNativeBuffer;
  } else {
    return false;
  }

  return true;
}

bool parse_value(Arguments& arguments, std::string_view flag, std::string_view value) {
  if (flag == "--script") {
    arguments.script = value;
  } else if (flag == "--out") {
    arguments.out = value;
  } else if (flag == "--probe") {
    return parse_probe(value, arguments.probe);
  } else {
    return false;
  }

  return true;
}

bool parse(std::span<const char* const> args, Arguments& arguments) {
  if (args.empty()) return false;
  arguments.command = scx::nth(args, 0);

  for (std::size_t at = 1; at < args.size(); ++at) {
    const std::string_view flag = scx::nth(args, at);

    if (flag == "--lazy") {
      arguments.eager = false;
    } else if (at + 1 < args.size() && parse_value(arguments, flag, scx::nth(args, at + 1))) {
      ++at;
    } else {
      return false;
    }
  }

  return !arguments.script.empty() && !arguments.out.empty();
}

int run(std::span<const char* const> args) {
  Arguments arguments;

  if (!parse(args, arguments) ||
      (arguments.command != "snapshot" && arguments.command != "code-cache")) {
    std::cerr << "usage: scx-js-snapshot snapshot|code-cache --script FILE --out FILE [--lazy] "
                 "[--probe unregistered-reference|native-buffer]\n";

    return 2;
  }

  const bool snapshot = arguments.command == "snapshot";

  const auto report = snapshot ? scx::js_v8::build_snapshot({
                                     .script = arguments.script,
                                     .out = arguments.out,
                                     .eager = arguments.eager,
                                     .probe = arguments.probe,
                                 })
                               : scx::js_v8::build_code_cache(arguments.script, arguments.out);

  if (!report) {
    std::cerr << "scx-js-snapshot: " << report.error().message << '\n';

    return 1;
  }

  std::cout
      << std::format(
             R"({{"type":"{}","ok":true,"file_bytes":{},"payload_bytes":{},"eval_ms":{:.2f},"create_ms":{:.2f},"eager":{},"probe_aliased":{},"probe_copied":{}}})",
             arguments.command, report->file_bytes, report->payload_bytes, report->eval_ms,
             report->create_ms, arguments.eager, report->probe_aliased, report->probe_copied)
      << '\n';

  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  try {
    // SAFETY: argv is an array of argc C strings; it is only viewed, never written.
    const std::span<const char* const> args(argv + 1, static_cast<std::size_t>(argc - 1));

    return run(args);
  } catch (const std::exception& error) {
    std::fputs(error.what(), stderr);
    std::fputs("\n", stderr);

    return 1;
  }
}
