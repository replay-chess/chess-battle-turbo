plugins {
    id("rc.android.feature")
}

// The tests draw the screens and run the view models with the answers of packages/native-fixtures.
val repo = isolated.rootProject.projectDirectory.dir("../..")
tasks.withType<Test>().configureEach {
    inputs.dir(repo.dir("packages/native-fixtures/scenarios")).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE)
    // The pictures are drawn like on a phone, with shadows.
    systemProperty("robolectric.pixelCopyRenderMode", "hardware")
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
