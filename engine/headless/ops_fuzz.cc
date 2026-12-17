// scx-ops-fuzz: feeds the decoder broken buffers until it fails or the batches run out (Phase 2 M1,
// D-61).
//
//   scx-ops-fuzz --seed N --batches N [--report file.json|-] [--layout-every N] [--repro-dir DIR]
//                [--self-test-crash BATCH] [--font file]
//
// Three generators make the batches (fuzz_gen.h): random words, well-framed ops with random
// arguments, and a model writer's valid batch with a few words changed, chunks and lying headers
// included. One batch in 2,500 is a chunk flood (fuzz_flood.h) and every fourth batch also feeds
// EventBuffer::drain. After every batch the tree is checked: sound when it was applied, unchanged
// when it was not. Every --layout-every batches (1,000) the tree is laid out and painted to a Scene
// with no GPU, with the damage checking mode on (SCX_DAMAGE_CHECK=0 turns it off). The run depends
// on the seed alone, so a failure is repeated by the command it prints.
//
// Exit 0: all held, the report is written. Exit 1: a failure, printed as "scx-ops-fuzz: failure:
// ... (seed S, batch B)", with the batch as an scx-ops-replay script, the tree before it and a note
// under --repro-dir. Exit 2: the command line was not understood.

#include <charconv>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <exception>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <optional>
#include <span>
#include <string>
#include <string_view>

#include "fuzz_run.h"
#include "scx/text/font_engine.h"

namespace {

struct Cli {
  scx::fuzz::Options run;
  std::string report = "-";
  std::optional<std::filesystem::path> repro_dir;
  std::filesystem::path font = SCX_DEFAULT_FONT_PATH;
  bool have_seed = false;
  bool have_batches = false;
};

std::optional<std::uint64_t> parse_number(std::string_view text) {
  std::uint64_t value = 0;
  const auto done = std::from_chars(text.data(), text.data() + text.size(), value);

  if (text.empty() || done.ec != std::errc() || done.ptr != text.data() + text.size())
    return std::nullopt;

  return value;
}

bool apply_number(std::string_view flag, std::uint64_t value, Cli& cli) {
  if (flag == "--seed") {
    cli.run.seed = value;
    cli.have_seed = true;
  } else if (flag == "--batches") {
    cli.run.batches = value;
    cli.have_batches = value > 0;
  } else if (flag == "--layout-every") {
    cli.run.layout_every = static_cast<std::uint32_t>(value);

    return value > 0 && value <= UINT32_MAX;
  } else if (flag == "--self-test-crash") {
    cli.run.crash_at = value;
  } else {
    return false;
  }

  return true;
}

bool apply_flag(std::string_view flag, std::string_view value, Cli& cli) {
  if (flag == "--report") {
    cli.report = value;

    return true;
  }

  if (flag == "--repro-dir") {
    cli.repro_dir = value;

    return true;
  }

  if (flag == "--font") {
    cli.font = value;

    return true;
  }

  const auto number = parse_number(value);

  return number && apply_number(flag, *number, cli);
}

std::optional<Cli> parse(std::span<const char* const> args) {
  Cli cli;
  const char* named = std::getenv("SCX_DAMAGE_CHECK");

  cli.run.damage_check = named == nullptr || std::string_view(named) != "0";

  for (auto arg = args.begin(); arg != args.end(); arg += 2) {
    if (std::next(arg) == args.end() || !apply_flag(*arg, *std::next(arg), cli))
      return std::nullopt;
  }

  if (!cli.have_seed || !cli.have_batches) return std::nullopt;

  return cli;
}

std::string escape(std::string_view text) {
  std::string out;

  for (const char letter : text) {
    if (letter == '"' || letter == '\\') out += '\\';
    out += letter < ' ' ? ' ' : letter;
  }

  return out;
}

void write_file(const std::filesystem::path& path, std::string_view bytes) {
  std::ofstream(path, std::ios::binary)
      .write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
}

/** The files a failure leaves: the batch as a replay script, the tree before it, and the command
 * that reaches it again. */
void write_repro(const Cli& cli, scx::text::FontEngine& font, const scx::fuzz::Fuzzer& failed,
                 const std::string& what) {
  if (!cli.repro_dir) return;
  std::filesystem::create_directories(*cli.repro_dir);
  const std::uint64_t batch = failed.failed_batch();
  const std::string stem = "fuzz-" + std::to_string(cli.run.seed) + "-" + std::to_string(batch);
  const std::filesystem::path base = *cli.repro_dir / stem;
  const auto script = scx::fuzz::replay_script(failed.last_batch());

  // SAFETY: the script is bytes; viewing them as chars is always valid and the view is only read.
  write_file(base.string() + ".bin",
             std::string_view(reinterpret_cast<const char*>(script.data()), script.size()));

  scx::fuzz::Options before = cli.run;

  before.crash_at.reset();
  scx::fuzz::Fuzzer earlier(before, font);

  earlier.run(batch);
  write_file(base.string() + ".tree.json", earlier.tree_json());

  const std::string command = "scx-ops-fuzz --seed " + std::to_string(cli.run.seed) +
                              " --batches " + std::to_string(batch + 1);

  const std::string note = R"({"seed":)" + std::to_string(cli.run.seed) + R"(,"batch":)" +
                           std::to_string(batch) + R"(,"failure":")" + escape(what) +
                           R"(","command":")" + command + "\"}\n";

  write_file(base.string() + ".json", note);
}

int fail(const Cli& cli, scx::text::FontEngine& font, const scx::fuzz::Fuzzer& fuzzer,
         const std::string& what) {
  const std::uint64_t batch = fuzzer.failed_batch();

  std::cerr << "scx-ops-fuzz: failure: " << what << " (seed " << cli.run.seed << ", batch " << batch
            << ")\n";
  std::cerr << "scx-ops-fuzz: repeat with: scx-ops-fuzz --seed " << cli.run.seed << " --batches "
            << (batch + 1) << '\n';
  write_repro(cli, font, fuzzer, what);

  return 1;
}

bool write_report(const Cli& cli, const std::string& json) {
  if (cli.report == "-") {
    std::cout << json << std::flush;

    return true;
  }

  std::ofstream file(cli.report, std::ios::binary);

  file << json;

  return static_cast<bool>(file);
}

int run(std::span<const char* const> args) {
  const auto cli = parse(args);

  if (!cli) {
    std::cerr << "usage: scx-ops-fuzz --seed N --batches N [--report file.json|-] [--layout-every "
                 "N] [--repro-dir DIR] "
                 "[--self-test-crash BATCH] [--font file]\n";

    return 2;
  }

  auto font = scx::text::FontEngine::load(cli->font);

  if (!font) {
    std::cerr << "scx-ops-fuzz: " << font.error() << '\n';

    return 1;
  }

  const auto started = std::chrono::steady_clock::now();
  scx::fuzz::Fuzzer fuzzer(cli->run, *font);

  if (const std::string what = fuzzer.run(cli->run.batches); !what.empty())
    return fail(*cli, *font, fuzzer, what);

  scx::fuzz::RunInfo info{
      .seed = cli->run.seed,
      .batches = cli->run.batches,
      .layout_every = cli->run.layout_every,
      .damage_check = cli->run.damage_check,
      .final_nodes = fuzzer.node_count(),
      .final_hash = fuzzer.final_hash(),
  };

  info.layout_hash = fuzzer.layout_hash();
  info.wall_ms = static_cast<std::uint64_t>(std::chrono::duration_cast<std::chrono::milliseconds>(
                                                std::chrono::steady_clock::now() - started)
                                                .count());

  if (!write_report(*cli, scx::fuzz::report_json(info, fuzzer.stats()))) {
    std::cerr << "scx-ops-fuzz: cannot write " << cli->report << '\n';

    return 1;
  }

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
