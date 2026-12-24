# The chess engine for Android, and for any other CMake build.
#
# In an app module (src/main/cpp/CMakeLists.txt):
#
#   add_subdirectory(<repo>/packages/native-engine rc_engine)
#   add_library(rcengine SHARED rc_jni.c)
#   target_link_libraries(rcengine PRIVATE rc_engine)
#
# `rc_engine` is a static library that carries its include folder, libm and the linker flag for 16 KB memory pages to
# whatever links it. ABIs: arm64-v8a, armeabi-v7a, x86_64.
#
# Built on its own (scripts/android.sh, or cmake -S . -B build/cmake) it also makes the command line tools
# `rc-uci` and `rc-engine-test`, which run on a device from adb shell.

cmake_minimum_required(VERSION 3.22)
project(rc_engine C)

option(RC_ENGINE_TOOLS "Build rc-uci and rc-engine-test" ${PROJECT_IS_TOP_LEVEL})

if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

find_package(Threads REQUIRED)

# C11 with GNU extensions: vector types, posix_memalign and clock_gettime.
function(rc_engine_options target)
  set_target_properties(${target} PROPERTIES C_STANDARD 11 C_STANDARD_REQUIRED ON C_EXTENSIONS ON)
  target_compile_options(${target} PRIVATE -Wall -Wextra)
endfunction()

add_library(rc_engine STATIC engine/rc_engine.c)
rc_engine_options(rc_engine)
set_target_properties(rc_engine PROPERTIES POSITION_INDEPENDENT_CODE ON C_VISIBILITY_PRESET hidden)
target_include_directories(rc_engine PUBLIC engine/include)
target_link_libraries(rc_engine PUBLIC m Threads::Threads)
# The engine is hot code: optimise it in debug builds of the app too, or a debug build plays slowly on a phone.
target_compile_options(rc_engine PRIVATE $<$<CONFIG:Debug>:-O2>)

if(ANDROID)
  # Google Play refuses updates without support for 16 KB pages from 1 February 2027. NDK 28 does it by default; the
  # flag keeps it true for any NDK.
  target_link_options(rc_engine INTERFACE "-Wl,-z,max-page-size=16384" "-Wl,-z,common-page-size=16384")
endif()

if(RC_ENGINE_TOOLS)
  add_executable(rc-uci uci/main.c)
  rc_engine_options(rc-uci)
  target_link_libraries(rc-uci PRIVATE rc_engine)

  add_executable(rc-engine-test test/engine_test.c) # compiles the engine into itself
  rc_engine_options(rc-engine-test)
  target_include_directories(rc-engine-test PRIVATE engine/include)
  target_link_libraries(rc-engine-test PRIVATE m Threads::Threads)
  if(ANDROID)
    target_link_options(rc-engine-test PRIVATE "-Wl,-z,max-page-size=16384")
  endif()
endif()
