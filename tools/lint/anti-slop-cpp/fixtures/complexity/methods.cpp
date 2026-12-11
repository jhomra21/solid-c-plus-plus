struct Widget {
  Widget(int a) : value_(a ? 1 : 2) {
    if (a == 1) ++n;
    if (a == 2) ++n;
    if (a == 3) ++n;
    if (a == 4) ++n;
    if (a == 5) ++n;
    if (a == 6) ++n;
    if (a == 7) ++n;
    if (a == 8) ++n;
    if (a == 9) ++n;
  }

  ~Widget() {
    if (a == 1) ++n;
    if (a == 2) ++n;
    if (a == 3) ++n;
    if (a == 4) ++n;
    if (a == 5) ++n;
    if (a == 6) ++n;
    if (a == 7) ++n;
    if (a == 8) ++n;
    if (a == 9) ++n;
    if (a == 10) ++n;
  }

  int get(int a) const {
    int n = 0;
    if (a == 1) ++n;
    if (a == 2) ++n;
    if (a == 3) ++n;
    if (a == 4) ++n;
    if (a == 5) ++n;
    if (a == 6) ++n;
    if (a == 7) ++n;
    if (a == 8) ++n;
    if (a == 9) ++n;
    if (a == 10) ++n;
    return n;
  }

  bool operator==(const Widget& o) const {
    int n = 0;
    if (o.value_ == 1) ++n;
    if (o.value_ == 2) ++n;
    if (o.value_ == 3) ++n;
    if (o.value_ == 4) ++n;
    if (o.value_ == 5) ++n;
    if (o.value_ == 6) ++n;
    if (o.value_ == 7) ++n;
    if (o.value_ == 8) ++n;
    if (o.value_ == 9) ++n;
    if (o.value_ == 10) ++n;
    return n;
  }

  int ok(int a) {
    int n = 0;
    if (a == 1) ++n;
    if (a == 2) ++n;
    if (a == 3) ++n;
    if (a == 4) ++n;
    if (a == 5) ++n;
    if (a == 6) ++n;
    if (a == 7) ++n;
    if (a == 8) ++n;
    if (a == 9) ++n;
    return n;
  }

  int value_ = 0;
};

int Widget::outside(int a) {
  int n = 0;
  if (a == 1) ++n;
  if (a == 2) ++n;
  if (a == 3) ++n;
  if (a == 4) ++n;
  if (a == 5) ++n;
  if (a == 6) ++n;
  if (a == 7) ++n;
  if (a == 8) ++n;
  if (a == 9) ++n;
  if (a == 10) ++n;
  return n;
}
