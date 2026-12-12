#pragma once

#include <JavaScriptCore/JavaScript.h>

#include <string>
#include <string_view>

#include "scx/js/runtime.h"

namespace scx::js_jsc {

/** A JSStringRef released when this goes away. */
class OwnedString {
 public:
  explicit OwnedString(JSStringRef string) : string_(string) {}
  OwnedString(const OwnedString&) = delete;
  OwnedString& operator=(const OwnedString&) = delete;
  OwnedString(OwnedString&&) = delete;
  OwnedString& operator=(OwnedString&&) = delete;
  ~OwnedString() {
    if (string_ != nullptr) JSStringRelease(string_);
  }

  JSStringRef get() const { return string_; }

 private:
  JSStringRef string_;
};

/**
 * UTF-8 to a UTF-16 JSStringRef, by our own conversion: JSStringCreateWithUTF8CString stops at the
 * first NUL. An Error when the text is not valid UTF-8. The caller releases the string
 * (OwnedString).
 */
js::Result<JSStringRef> make_js_string(std::string_view utf8);

/** A JSStringRef as UTF-8. A lone surrogate becomes U+FFFD, as V8 does. */
std::string to_utf8(JSStringRef string);

/** The conversions behind the two above, on plain UTF-16 text. */
std::u16string utf8_to_utf16(std::string_view valid_utf8);
std::string utf16_to_utf8(std::u16string_view utf16);

}  // namespace scx::js_jsc
