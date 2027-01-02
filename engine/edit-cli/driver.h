#pragma once

#include <expected>
#include <string>
#include <string_view>

#include "columns.h"
#include "reader.h"
#include "scx/core/json.h"
#include "scx/edit/edit_state.h"

namespace scx::edit_cli {

/** One text field, driven by the operations of README.md. */
class Driver {
 public:
  /** What the operation gave, or what is wrong with it. A wrong one does nothing. */
  std::expected<json::Value, std::string> run(const json::Value& operation);

 private:
  using Result = std::expected<json::Value, std::string>;

  Result open(Reader& reader);
  Result limits(Reader& reader);
  Result view(Reader& reader);
  Result insert(Reader& reader);
  Result command(Reader& reader);
  Result ime(Reader& reader);
  Result select(Reader& reader);
  Result value(Reader& reader);
  Result focus(Reader& reader);
  Result finish(Reader& reader);
  Result cancel(Reader& reader);
  static Result binding(Reader& reader);
  Result keys(Reader& reader);
  Result memory(Reader& reader);

  /** `given`, or the view of the field's own text that the member `from` names. */
  std::expected<std::string_view, std::string> source(Reader& reader, std::string_view given) const;

  json::Value state(const edit::Change& change) const;

  edit::EditState state_{edit::Limits{}};
  View view_;
  /** Leaves the text out of the answers, for texts of a megabyte. */
  bool quiet_ = false;
};

}  // namespace scx::edit_cli
