cmake_minimum_required(VERSION 3.31.6)
project(rcengine C)

# The engine: packages/native-engine makes the static library `rc_engine`. It brings its include folder, libm and the
# linker flags for 16 KB memory pages, and is optimised in debug builds too.
get_filename_component(RC_REPO "${CMAKE_CURRENT_LIST_DIR}/../../../../../../.." ABSOLUTE)
add_subdirectory("${RC_REPO}/packages/native-engine" rc_engine)

# The JNI bridge.
add_library(rcengine SHARED rc_jni.c)
target_link_libraries(rcengine PRIVATE rc_engine)
target_link_options(rcengine PRIVATE "-Wl,--gc-sections" "-Wl,-z,max-page-size=16384")
