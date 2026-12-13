#pragma once

#include <list>

// PERF: LRU order with O(1) splice; the lookup tables keep iterators into it.
using Lines = std::list<int>;
using Unjustified = std::list<long>;
