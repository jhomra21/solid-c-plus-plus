#include <functional>
#include <list>
#include <map>
#include <memory>
#include <set>

struct Cache {
  std::list<int> bare;
  std::map<int, int> same_line;  // PERF: ordered iteration is needed by the eviction walk
  // PERF: the LRU keeps stable iterators, so a list is the only choice.
  std::list<int> above;
  /*
   * PERF: a multi-line block comment directly above counts.
   */
  std::set<int> block_above;
  // PERF: a comment that stops at a blank line does not count.

  std::set<int> after_blank;
  // PERF:
  std::set<int> empty_reason;
  // NOTPERF: not the marker
  std::set<int> wrong_word;
  // PERF a missing colon
  std::set<int> no_colon;
  int code_between = 0;  // PERF: belongs to the line it trails, not the next one
  std::list<int> after_code;
  const char* quoted = "std::list<int> in a string";
  // std::map<int, int> in a comment
  int unrelated_names = 0;
};

using Callback = std::function<void()>;

void use(std::shared_ptr<int> shared, const std::function<void(int)>& cb) {
  // PERF: the callback outlives the call and is shared with the GPU map.
  auto made = std::make_shared<int>(1);
  auto fine = std::make_unique<int>(2);
  auto copy = std::set_difference;
  std::map_range<int> not_a_map;
  std :: list<int> spaced;
}
