plugins {
    id("rc.android.feature")
}

dependencies {
    testImplementation(libs.mockk)
}

val repo = isolated.rootProject.projectDirectory.dir("../..")

// The tests read the recorded answers of the fixture mode where they are.
tasks.withType<Test>().configureEach {
    inputs.dir(repo.dir("packages/native-fixtures/scenarios")).withPropertyName("scenarios").withPathSensitivity(PathSensitivity.RELATIVE)
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
