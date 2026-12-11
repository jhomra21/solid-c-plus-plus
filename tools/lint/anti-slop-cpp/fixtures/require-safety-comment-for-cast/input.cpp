struct Base { int v; };
struct Derived : Base {};
using P = int*;

void cases(void* p, Base& b, Derived& d, const int* ci) {
  char* a1 = reinterpret_cast<char*>(p);
  // SAFETY: p points at a byte buffer owned by this function.
  char* a2 = reinterpret_cast<char*>(p);
  char* a3 = reinterpret_cast<char*>(p);  // SAFETY: same line justification
  int* a4 = const_cast<int*>(ci);
  int a5 = static_cast<int>(3.5);
  int* a6 = static_cast<int*>(p);
  Base& a7 = static_cast<Base&>(d);
  const Base& a8 = static_cast<const Base&>(d);
  void* a9 = static_cast<void*>(a1);
  int&& a10 = static_cast<int&&>(a5);
  P a18 = static_cast<P>(p);
  auto* a19 = dynamic_cast<Derived*>(&b);
  /* SAFETY: block comment form */
  char* a11 = reinterpret_cast<char*>(p);
  // SAFETY: first line of a multi-line comment
  // continues here
  char* a12 = reinterpret_cast<char*>(p);
  // SAFETY the colon is missing
  char* a13 = reinterpret_cast<char*>(p);
  // SAFETY:
  char* a14 = reinterpret_cast<char*>(p);
  // UNSAFETY: wrong marker word
  char* a15 = reinterpret_cast<char*>(p);
  // SAFETY: belongs to the next statement only
  int a16 = 1;
  char* a17 = reinterpret_cast<char*>(p);
}

char* in_return(void* p) {
  // SAFETY: caller guarantees byte storage.
  return reinterpret_cast<char*>(p);
}

char* in_return_bad(void* p) {
  return reinterpret_cast<char*>(p);
}

int in_if(void* p) {
  // SAFETY: p is a Derived* by construction.
  if (static_cast<Derived*>(p) != nullptr) {
    return 1;
  }

  return 0;
}

void two_casts(void* p) {
  // SAFETY: both casts view the same allocation.
  use(reinterpret_cast<char*>(p), reinterpret_cast<int*>(p));
}

void lambda_owner(void* p) {
  // SAFETY: this comment covers only the declaration statement.
  auto f = [p]() {
    return reinterpret_cast<char*>(p);
  };
}

template <typename T>
T* typed(void* p) {
  // SAFETY: caller passes storage created for T.
  return static_cast<T*>(p);
}

template <typename T>
T* typed_bad(void* p) {
  return static_cast<T*>(p);
}

void in_call(int* p) {
  check(reinterpret_cast<long>(p) != 0);
}

const char* text = "reinterpret_cast<char*>(p) in a string";
// reinterpret_cast<char*>(p) in a comment

struct Holder {
  int* member = reinterpret_cast<int*>(0);
  // SAFETY: documented member initializer.
  int* documented = reinterpret_cast<int*>(0);
};
