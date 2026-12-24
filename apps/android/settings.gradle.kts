// Every module of docs/native/ARCHITECTURE.md section 2.1 is listed here already. You do not need to edit this file to
// add code to one of them.
pluginManagement {
    includeBuild("build-logic")
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
    }
}

// The build runs on JDK 21 (docs/native/analysis/12, section 2.2). Newer JDKs are outside the tested range of AGP 9.4.
check(JavaVersion.current() == JavaVersion.VERSION_21) {
    "Build with JDK 21, not ${JavaVersion.current()}. On this project's Mac: " +
        "export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home"
}

rootProject.name = "ReplayChess"

include(":app")

include(":core:chess")
include(":core:engine")
include(":core:data")
include(":core:realtime")
include(":core:designsystem")
include(":core:board")

include(":feature:auth")
include(":feature:home")
include(":feature:play")
include(":feature:game")
include(":feature:train")
include(":feature:review")
include(":feature:coach")
include(":feature:learn")
include(":feature:profile")
include(":feature:settings")
include(":feature:tournaments")
include(":feature:membership")
