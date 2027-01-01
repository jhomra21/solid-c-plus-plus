#include "scx/services/fixture.h"

#include <algorithm>
#include <format>
#include <fstream>
#include <iterator>
#include <limits>
#include <utility>

#include "scx/core/json.h"

namespace scx::services {

namespace {

template <typename T>
using Read = std::expected<T, std::string>;

std::unexpected<std::string> wrong(std::string_view where, std::string_view what) {
  return std::unexpected(std::format("{}: {}", where, what));
}

Read<std::string> text_of(const Value& value, std::string_view where) {
  auto text = json::print(value, kMaxTextBytes);

  if (!text) return wrong(where, "a value that is not UTF-8, or is larger than 1 MiB");

  return std::move(*text);
}

Read<std::string> read_failure(const Value& value, std::string_view where) {
  const auto* members = std::get_if<json::Object>(&value.data);
  const Value* code = json::member(value, "code");
  const Value* message = json::member(value, "message");

  const bool complete = members != nullptr && members->size() == 2 && code != nullptr &&
                        std::holds_alternative<std::string>(code->data) && message != nullptr &&
                        std::holds_alternative<std::string>(message->data);

  if (!complete) return wrong(where, R"("error" must be {"code": TEXT, "message": TEXT})");

  return text_of(value, where);
}

/** Checks that the entry has one of the two kinds of answer and nothing that no one reads. */
Read<void> check_members(const json::Object& members, std::string_view where) {
  int answers = 0;

  for (const json::Member& member : members) {
    if (member.key == "answer" || member.key == "error") {
      ++answers;
    } else if (member.key != "arguments") {
      return wrong(where, std::format("unknown member \"{}\"", member.key));
    }
  }

  if (answers != 1) return wrong(where, R"(needs one "answer" or one "error")");

  return {};
}

Read<FixtureAnswer> read_answer(const Value& value, std::string_view where) {
  const auto* members = std::get_if<json::Object>(&value.data);

  if (members == nullptr) return wrong(where, "an answer must be an object");

  if (auto checked = check_members(*members, where); !checked) {
    return std::unexpected(std::move(checked.error()));
  }

  FixtureAnswer answer;

  if (const Value* arguments = json::member(value, "arguments"); arguments != nullptr) {
    if (!std::holds_alternative<json::Array>(arguments->data)) {
      return wrong(where, R"("arguments" must be a list)");
    }

    auto text = text_of(*arguments, where);

    if (!text) return std::unexpected(std::move(text.error()));
    answer.arguments = std::move(*text);
  }

  const Value* given = json::member(value, "answer");

  answer.ok = given != nullptr;

  auto text =
      answer.ok ? text_of(*given, where) : read_failure(*json::member(value, "error"), where);

  if (!text) return std::unexpected(std::move(text.error()));
  answer.text = std::move(*text);

  return answer;
}

Read<std::vector<FixtureAnswer>> read_answers(const Value& value, std::string_view where) {
  const auto* list = std::get_if<json::Array>(&value.data);
  std::vector<FixtureAnswer> answers;

  if (list == nullptr) {
    auto one = read_answer(value, where);

    if (!one) return std::unexpected(std::move(one.error()));
    answers.push_back(std::move(*one));

    return answers;
  }

  for (const Value& entry : *list) {
    auto one = read_answer(entry, std::format("{}, answer {}", where, answers.size() + 1));

    if (!one) return std::unexpected(std::move(one.error()));
    answers.push_back(std::move(*one));
  }

  return answers;
}

/** The text as print() writes it, so the file may space its arguments as it likes. */
std::optional<std::string> printed(std::string_view text) {
  const auto parsed = json::parse(text);

  if (!parsed) return std::nullopt;
  // The size was checked when the call was made, on the text that JS wrote.
  auto again = json::print(*parsed, std::numeric_limits<std::size_t>::max());

  return again ? std::optional(std::move(*again)) : std::nullopt;
}

Item answer_to(const Request& request, const std::vector<FixtureAnswer>& answers) {
  const std::optional<std::string> arguments = printed(request.arguments);

  if (!arguments) {
    return {
        .key = request.key,
        .text = failure_text({.code = "bad_arguments", .message = "the arguments are not JSON"}),
    };
  }

  const auto found = std::ranges::find_if(answers, [&arguments](const FixtureAnswer& answer) {
    return !answer.arguments || answer.arguments == arguments;
  });

  if (found != answers.end()) return {.key = request.key, .ok = found->ok, .text = found->text};

  return {
      .key = request.key,
      .text = failure_text({
          .code = "no_fixture",
          .message = "the --services file has no answer for these arguments",
      }),
  };
}

}  // namespace

std::expected<std::unique_ptr<Fixture>, std::string> Fixture::load(
    const std::filesystem::path& path) {
  std::ifstream file(path, std::ios::binary);

  if (!file) return std::unexpected("cannot read the file");

  const std::string text{std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
  const auto parsed = json::parse(text);

  if (!parsed) {
    return std::unexpected(std::format("line {}, column {}: {}", parsed.error().line,
                                       parsed.error().column, parsed.error().message));
  }

  const auto* services = std::get_if<json::Object>(&parsed->data);

  if (services == nullptr) return std::unexpected("the file must be an object of services");
  auto fixture = std::make_unique<Fixture>();

  fixture->services_.emplace();

  for (const json::Member& service : *services) {
    const auto* methods = std::get_if<json::Object>(&service.value.data);

    if (methods == nullptr) return wrong(service.key, "a service must be an object of methods");

    auto& answers_of = (*fixture->services_)[service.key];

    for (const json::Member& method : *methods) {
      auto answers = read_answers(method.value, std::format("{}.{}", service.key, method.key));

      if (!answers) return std::unexpected(std::move(answers.error()));
      answers_of[method.key] = std::move(*answers);
    }
  }

  return fixture;
}

Refusal Fixture::call(const Request& request) {
  if (!services_) return Refusal::kUnavailable;

  if (request.arguments.size() > kMaxTextBytes) return Refusal::kArgumentsTooLarge;
  const auto service = services_->find(request.service);

  if (service == services_->end()) return Refusal::kUnknownService;
  const auto method = service->second.find(request.method);

  if (method == service->second.end()) return Refusal::kUnknownMethod;

  if (waiting_.size() >= kMaxWaitingCalls) return Refusal::kTooManyCalls;

  waiting_.add(answer_to(request, method->second));

  return Refusal::kNone;
}

void Fixture::cancel(CallKey key) {
  waiting_.remove_if([key](const CallKey& each) { return each == key; });
}

void Fixture::close_session(SessionId session) {
  waiting_.remove_if([session](const CallKey& key) { return key.session == session; });
}

std::vector<Item> Fixture::take() { return waiting_.take(); }

}  // namespace scx::services
