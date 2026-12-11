int exactly_ten(int a) {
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

int eleven(int a) {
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

int else_if_chain_ten(int a) {
  if (a == 1) return 1;
  else if (a == 2) return 2;
  else if (a == 3) return 3;
  else if (a == 4) return 4;
  else if (a == 5) return 5;
  else if (a == 6) return 6;
  else if (a == 7) return 7;
  else if (a == 8) return 8;
  else if (a == 9) return 9;
  else return 0;
}

int else_if_chain_eleven(int a) {
  if (a == 1) return 1;
  else if (a == 2) return 2;
  else if (a == 3) return 3;
  else if (a == 4) return 4;
  else if (a == 5) return 5;
  else if (a == 6) return 6;
  else if (a == 7) return 7;
  else if (a == 8) return 8;
  else if (a == 9) return 9;
  else if (a == 10) return 10;
  return 0;
}

int switch_fifteen_cases_plus_nine(int a) {
  int n = 0;
  switch (a) {
    case 0: ++n; break;
    case 1: ++n; break;
    case 2: ++n; break;
    case 3: ++n; break;
    case 4: ++n; break;
    case 5: ++n; break;
    case 6: ++n; break;
    case 7: ++n; break;
    case 8: ++n; break;
    case 9: ++n; break;
    case 10: ++n; break;
    case 11: ++n; break;
    case 12: ++n; break;
    case 13: ++n; break;
    case 14: ++n; break;
    default: break;
  }
  if (n == 1) ++n;
  if (n == 2) ++n;
  if (n == 3) ++n;
  if (n == 4) ++n;
  if (n == 5) ++n;
  if (n == 6) ++n;
  if (n == 7) ++n;
  if (n == 8) ++n;
  if (n == 99) ++n;
  return n;
}

int switch_fifteen_cases_plus_eight(int a) {
  int n = 0;
  switch (a) {
    case 0: ++n; break;
    case 1: ++n; break;
    case 2: ++n; break;
    case 3: ++n; break;
    case 4: ++n; break;
    case 5: ++n; break;
    case 6: ++n; break;
    case 7: ++n; break;
    case 8: ++n; break;
    case 9: ++n; break;
    case 10: ++n; break;
    case 11: ++n; break;
    case 12: ++n; break;
    case 13: ++n; break;
    case 14: ++n; break;
    default: break;
  }
  if (n == 1) ++n;
  if (n == 2) ++n;
  if (n == 3) ++n;
  if (n == 4) ++n;
  if (n == 5) ++n;
  if (n == 6) ++n;
  if (n == 7) ++n;
  if (n == 8) ++n;
  return n;
}

int all_constructs(int a, int b, Range& r) {
  int n = 0;
  if (a) ++n;
  for (int i = 0; i < a; ++i) ++n;
  for (int x : r) n += x;
  while (b) --b;
  do { ++n; } while (n < 3);
  try { ++n; } catch (...) { --n; }
  n += a ? 1 : 2;
  if (a && b) ++n;
  if (a || b) ++n;
  if (a and b) ++n;
  return n;
}

int outer_with_lambda(int a) {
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
  auto f = [&](int x) {
    if (x == 1) ++n;
    if (x == 2) ++n;
    if (x == 3) ++n;
    if (x == 4) ++n;
    if (x == 5) ++n;
    if (x == 6) ++n;
    if (x == 7) ++n;
    if (x == 8) ++n;
    if (x == 9) ++n;
    if (x == 10) ++n;
    return n;
  };
  return f(1);
}

int outer_calls_with_lambda(int a) {
  return call([](int x) {
    int n = 0;
    if (x == 1) ++n;
    if (x == 2) ++n;
    if (x == 3) ++n;
    if (x == 4) ++n;
    if (x == 5) ++n;
    if (x == 6) ++n;
    if (x == 7) ++n;
    if (x == 8) ++n;
    if (x == 9) ++n;
    if (x == 10) ++n;
    return n;
  });
}

int nested_lambda_only_inner_counts(int a) {
  auto outer = [&] {
    int n = 0;
    if (a == 1) ++n;
    if (a == 2) ++n;
    if (a == 3) ++n;
    if (a == 4) ++n;
    if (a == 5) ++n;
    if (a == 6) ++n;
    if (a == 7) ++n;
    if (a == 8) ++n;
    auto inner = [&](int x) {
      int m = 0;
      if (x == 1) ++m;
      if (x == 2) ++m;
      if (x == 3) ++m;
      if (x == 4) ++m;
      if (x == 5) ++m;
      if (x == 6) ++m;
      return m;
    };
    return inner(n);
  };
  return outer();
}

int boundary_noise(int a = (1 ? 2 : 3), int b = 1 && 2) {
  int n = 0;
  // if (a && b) || while for ?: catch
  const char* s = "if (a && b) || c ? d : e";
#define BRANCH(x) if (x) ++n
  BRANCH(a);
  BRANCH(b);
  if (a == 1) { ++n; } else { --n; }
  if (a == 2) { ++n; } else { --n; }
  if (a == 3) { ++n; } else { --n; }
  if (a == 4) { ++n; } else { --n; }
  if (a == 5) { ++n; } else { --n; }
  if (a == 6) { ++n; } else { --n; }
  if (a == 7) { ++n; } else { --n; }
  if (a == 8) { ++n; } else { --n; }
  if (a == 9) { ++n; } else { --n; }
  goto done;
done:
  return n;
}

template <typename T>
int templated(T a) {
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
