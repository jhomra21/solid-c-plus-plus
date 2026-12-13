void ok_void(void);
void ok_ptr(int* p, char** pp, const char* s);
void bad_param(void* p);
void bad_const(const void* p, void* const q);
void bad_double(void** pp);
void bad_space(void *p, void * q);
void* bad_return();
const void* bad_return_const();
auto trailing() -> void*;
using Handle = void*;
typedef void* Handle2;
typedef const void* Handle3;
using Any = std::any;
void any_param(std::any a);
void any_ref(const std::any& a);
std::any any_return();
std::map<int, void*> m1;
std::unordered_map<int, std::any> m2;
std::flat_map<int, const void*> m3;
std::map<void*, int> ok_key;
std::vector<void*> ok_vector;
std::function<void(void*)> callback;
void ok_function_pointer(void (*cb)(int), int (*other)(char*));
void bad_function_pointer(void (*cb)(void*));

template <typename T>
void ok_template(T* p, std::vector<void*> v);

template <typename T>
void* bad_template_return(T* p);

struct Holder {
  void set(void* p);
  virtual void* get() const;
  void* data_;
  std::any slot_;
};

void* Holder::raw() { return nullptr; }

int ok_body(int a) {
  void* local = nullptr;
  std::any local_any;
  return a;
}

void* operator new(std::size_t size);
void* operator new[](std::size_t size);
void operator delete(void* block) noexcept;
void operator delete[](void* block, std::size_t size) noexcept;
void* operator()(void* p);
void* operator+(void* p);
void* new_helper(void* p);

void* operator new(std::size_t size) { return nullptr; }
