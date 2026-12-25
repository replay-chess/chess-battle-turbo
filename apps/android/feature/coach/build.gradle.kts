plugins {
    id("rc.android.feature")
}

dependencies {
    testImplementation(libs.mockk)
}

// The view models run with the answers of packages/native-fixtures.
val repo = isolated.rootProject.projectDirectory.dir("../..")
tasks.withType<Test>().configureEach {
    inputs.dir(repo.dir("packages/native-fixtures/scenarios")).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE)
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
