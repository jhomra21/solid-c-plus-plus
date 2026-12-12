#include "run.h"

namespace scx::stress_daw {

Run::Run(Stress& stress, const Options& options) : stress_(&stress) {
  if (!options.measures()) {
    total_ = options.snap || options.tree ? std::uint64_t{options.at_frame} + 1 : options.frames;

    return;
  }

  warmup_ = options.warmup_frames;
  measured_ = options.bench ? options.bench_frames : 0;
  total_ = warmup_ + measured_;

  if (options.stall_test) {
    stall_index_ = total_;
    total_ += 1 + kStallTail;
  }

  records_.reserve(total_);
}

std::expected<FrameResult, std::string> Run::step(const FrameGeometry& geometry, bool capture) {
  if (has_stall() && records_.size() == stall_index_) stress_->stall_at(stall_index_);
  auto result = stress_->frame(geometry, capture);

  if (result) records_.push_back(result->record);

  return result;
}

}  // namespace scx::stress_daw
