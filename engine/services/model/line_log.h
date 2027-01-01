#pragma once

#include <streambuf>
#include <string>
#include <vector>

namespace scx::services_model {

/**
 * What happened in a run, in order, one JSON object each: the steps of both threads, and what the
 * app and the engine write to stderr, whose buffer this is. It has no lock: Baton lets only one
 * thread move, and hands over under its own.
 */
class LineLog : public std::streambuf {
 public:
  void add(std::string json) { lines_.push_back(std::move(json)); }
  /** What was added since the last take, as a JSON list. */
  std::string take();

 protected:
  int_type overflow(int_type letter) override;

 private:
  std::vector<std::string> lines_;
  std::string line_;
};

}  // namespace scx::services_model
