import org.gradle.api.tasks.PathSensitivity

plugins {
    id("rc.android.feature")
}

// The tests read the answers of the server from the shared fixtures.
val scenarios = isolated.rootProject.projectDirectory.dir("../../packages/native-fixtures/scenarios")
tasks.withType<Test>().configureEach { inputs.dir(scenarios).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE) }
