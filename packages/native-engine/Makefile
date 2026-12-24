# Host builds of the engine (macOS or Linux, any C11 compiler): the UCI program, the tests and the sanitizer runs.
# The apps do not use this file: iOS builds through Package.swift, Android through CMakeLists.txt.
#
#   make            build/rc-uci
#   make test       unit tests
#   make sanitize   the same tests and the fuzz run under Address + UB Sanitizer, and the thread tests under TSan
#   make fuzz       2,000 random positions with assertions on
#   make bench      check the signature
#   make android    the three Android ABIs with the NDK; scripts/android.sh <serial> also runs the tests on a device

CC       ?= clang
BUILD    ?= build
STD       = -std=gnu11
WARN      = -Wall -Wextra -Wpedantic -Wshadow -Wconversion -Wno-sign-conversion -Werror
CFLAGS   ?= -O3
SAN       = -O1 -g -fno-omit-frame-pointer -fno-sanitize-recover=all
ENGINE    = engine/rc_engine.c
HEADERS   = $(wildcard engine/*.h engine/include/*.h test/*.h)
LIBS      = -lm -lpthread

.PHONY: all test fuzz bench sanitize android clean

all: $(BUILD)/rc-uci

$(BUILD):
	mkdir -p $@

$(BUILD)/rc-uci: uci/main.c $(ENGINE) $(HEADERS) | $(BUILD)
	$(CC) $(STD) $(WARN) $(CFLAGS) uci/main.c $(ENGINE) -o $@ $(LIBS)

$(BUILD)/test: test/engine_test.c $(ENGINE) $(HEADERS) | $(BUILD)
	$(CC) $(STD) $(WARN) $(CFLAGS) test/engine_test.c -o $@ $(LIBS)

$(BUILD)/test-asan: test/engine_test.c $(ENGINE) $(HEADERS) | $(BUILD)
	$(CC) $(STD) $(WARN) $(SAN) -fsanitize=address,undefined test/engine_test.c -o $@ $(LIBS)

$(BUILD)/test-tsan: test/engine_test.c $(ENGINE) $(HEADERS) | $(BUILD)
	$(CC) $(STD) $(WARN) $(SAN) -fsanitize=thread test/engine_test.c -o $@ $(LIBS)

test: $(BUILD)/test
	$(BUILD)/test

fuzz: $(BUILD)/test
	$(BUILD)/test fuzz 2000

bench: $(BUILD)/rc-uci
	$(BUILD)/rc-uci bench

sanitize: $(BUILD)/test-asan $(BUILD)/test-tsan
	$(BUILD)/test-asan
	$(BUILD)/test-asan fuzz 2000
	$(BUILD)/test-tsan threads

android: | $(BUILD)
	scripts/android.sh

clean:
	rm -rf $(BUILD) .build
