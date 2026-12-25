plugins {
    id("rc.android.library")
    id("rc.android.hilt")
}

android {
    ndkVersion = RcApp.NDK
    defaultConfig {
        ndk {
            // Phones, old 32-bit phones, and emulators or Chromebooks. NDK 28 links with 16 KB pages.
            abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64")
        }
        externalNativeBuild {
            cmake {
                cFlags += listOf("-std=c11", "-Wall", "-Wextra", "-Werror", "-O3", "-fvisibility=hidden")
            }
        }
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = RcApp.CMAKE
        }
    }
}

dependencies {
    implementation(project(":core:chess"))
    androidTestImplementation(libs.bundles.android.test)
}
