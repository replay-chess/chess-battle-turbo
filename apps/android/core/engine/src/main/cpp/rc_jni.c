/* The calls of EngineLibrary.kt to rc_engine.h. A jlong holds the pointer of an engine; Kotlin guards its lifetime. */

#include <jni.h>
#include <stddef.h>
#include <stdint.h>

#include "rc_engine.h"
#include "rc_engine_diag.h"

#define CALL(type, name) JNIEXPORT type JNICALL Java_tech_playchess_replaychess_core_engine_EngineLibrary_##name

#define MAX_LINES 4
#define NUMBERS_PER_LINE 4

static rc_engine *engine_of(jlong handle) {
    return (rc_engine *)(intptr_t)handle;
}

/* The compiler and ABI of the library. */
CALL(jstring, buildInfo)(JNIEnv *env, jobject self) {
    (void)self;
#if defined(__aarch64__)
    const char *info = "arm64-v8a clang " __clang_version__;
#elif defined(__arm__)
    const char *info = "armeabi-v7a clang " __clang_version__;
#elif defined(__x86_64__)
    const char *info = "x86_64 clang " __clang_version__;
#else
#error "unsupported ABI"
#endif
    return (*env)->NewStringUTF(env, info);
}

CALL(jstring, version)(JNIEnv *env, jobject self) {
    (void)self;
    return (*env)->NewStringUTF(env, rc_engine_version());
}

CALL(jlong, create)(JNIEnv *env, jobject self, jint hash_mb) {
    (void)env;
    (void)self;
    return (jlong)(intptr_t)rc_engine_new(hash_mb);
}

CALL(void, destroy)(JNIEnv *env, jobject self, jlong handle) {
    (void)env;
    (void)self;
    rc_engine_free(engine_of(handle));
}

CALL(void, newGame)(JNIEnv *env, jobject self, jlong handle) {
    (void)env;
    (void)self;
    rc_engine_new_game(engine_of(handle));
}

CALL(void, stop)(JNIEnv *env, jobject self, jlong handle) {
    (void)env;
    (void)self;
    rc_engine_stop(engine_of(handle));
}

/* Writes the moves to `ucis` and has_mate, mate, cp, depth of each line to `numbers`. Returns what rc_engine_search
   returns. A pending Java exception (no memory) makes the result meaningless. */
CALL(jint, search)(JNIEnv *env, jobject self, jlong handle, jstring start_fen, jstring moves, jlong nodes, jint millis,
                   jint lines, jobjectArray ucis, jintArray numbers) {
    (void)self;
    const char *fen_text = (*env)->GetStringUTFChars(env, start_fen, NULL);
    if (!fen_text) return 0;
    const char *moves_text = (*env)->GetStringUTFChars(env, moves, NULL);
    if (!moves_text) {
        (*env)->ReleaseStringUTFChars(env, start_fen, fen_text);
        return 0;
    }

    rc_line out[MAX_LINES];
    int count = rc_engine_search(engine_of(handle), fen_text, moves_text, (uint64_t)nodes, millis, lines, out);
    (*env)->ReleaseStringUTFChars(env, moves, moves_text);
    (*env)->ReleaseStringUTFChars(env, start_fen, fen_text);

    for (int i = 0; i < count; i++) {
        jstring uci = (*env)->NewStringUTF(env, out[i].uci);
        if (!uci) return 0;
        (*env)->SetObjectArrayElement(env, ucis, i, uci);
        (*env)->DeleteLocalRef(env, uci);
        const jint values[NUMBERS_PER_LINE] = {out[i].has_mate, out[i].mate, out[i].cp, out[i].depth};
        (*env)->SetIntArrayRegion(env, numbers, i * NUMBERS_PER_LINE, NUMBERS_PER_LINE, values);
    }
    return count;
}

/* Self-tests */

CALL(jlong, lastNodes)(JNIEnv *env, jobject self, jlong handle) {
    (void)env;
    (void)self;
    return (jlong)rc_engine_last_nodes(engine_of(handle));
}

CALL(jlong, perft)(JNIEnv *env, jobject self, jlong handle, jstring fen, jint depth) {
    (void)self;
    const char *fen_text = (*env)->GetStringUTFChars(env, fen, NULL);
    if (!fen_text) return 0;
    uint64_t leaves = rc_engine_perft(engine_of(handle), fen_text, depth);
    (*env)->ReleaseStringUTFChars(env, fen, fen_text);
    return (jlong)leaves;
}

/* Runs the bench: true when this build plays the moves that every other build plays. */
CALL(jboolean, isBenchRight)(JNIEnv *env, jobject self) {
    (void)env;
    (void)self;
    uint64_t nodes = 0;
    uint64_t signature = rc_engine_bench(&nodes);
    return signature == RC_BENCH_SIGNATURE && nodes == RC_BENCH_NODES;
}
