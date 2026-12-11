void inspect(Base* b, Base& r) {
  const auto& t1 = typeid(*b);
  const auto& t2 = typeid(int);
  auto* d1 = dynamic_cast<Derived*>(b);
  auto& d2 = dynamic_cast<Derived&>(r);
  bool same = typeid(r) == typeid(Derived);
  auto* ok = static_cast<Derived*>(b);
  // typeid(x) and dynamic_cast<T*>(x) in a comment
  const char* s = "typeid(x) dynamic_cast<T*>(x)";
}

template <typename T>
bool is_t(const Base& b) {
  return dynamic_cast<const T*>(&b) != nullptr;
}
