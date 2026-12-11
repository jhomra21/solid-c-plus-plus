#include <gmock/gmock.h>
#include "gmock/gmock-matchers.h"
#include <gtest/gtest.h>

class MockFoo : public Foo {
 public:
  MOCK_METHOD(int, Get, (), (const, override));
  MOCK_CONST_METHOD0(Name, std::string());
  MOCK_METHOD2(Set, void(int, int));
};

TEST(Foo, Calls) {
  MockFoo foo;
  EXPECT_CALL(foo, Get()).Times(1);
  ON_CALL(foo, Get()).WillByDefault(Return(1));
}

// MOCK_METHOD in a comment
const char* s = "EXPECT_CALL";
int MOCK_METHOD_COUNT = 0;
int EXPECT_CALLS = 1;
