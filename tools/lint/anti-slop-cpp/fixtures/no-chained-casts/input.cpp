void chains(Base* b, void* p, int x, long y) {
  auto* c1 = static_cast<Derived*>(static_cast<void*>(b));
  auto* c2 = reinterpret_cast<char*>((static_cast<void*>(p)));
  auto* c3 = static_cast<char*>(static_cast<void*>(reinterpret_cast<int*>(p)));
  auto* c4 = const_cast<int*>(static_cast<const int*>(p));
  auto* c5 = dynamic_cast<Derived*>(static_cast<Base*>(p));
  int n1 = static_cast<int>(wrap(static_cast<long>(x)));
  int n2 = static_cast<int>(static_cast<long>(x) + 1);
  int n3 = add(static_cast<int>(x), static_cast<int>(y));
  int n4 = static_cast<int>((long)x);
  int n5 = static_cast<int>(long(x));
  int n6 = static_cast<int>(x);
  auto* c6 = static_cast<int*>(((static_cast<void*>(p))));
  // static_cast<int>(static_cast<long>(x)) in a comment
  const char* s = "static_cast<int>(static_cast<long>(x))";
}
