import com.android.build.api.dsl.CommonExtension

plugins {
    id("rc.android.feature")
}

dependencies {
    implementation(libs.zxing.core)
    testImplementation(libs.mockk)
}

// The tests draw the screens and run the view models with the answers of packages/native-fixtures. :feature:play and
// :feature:tournaments share their doubles.
extensions.getByType<CommonExtension>().sourceSets.named("test") { kotlin.directories += "src/testSupport/kotlin" }

val repo = isolated.rootProject.projectDirectory.dir("../..")
tasks.withType<Test>().configureEach {
    inputs.dir(repo.dir("packages/native-fixtures/scenarios")).withPropertyName("fixtures").withPathSensitivity(PathSensitivity.RELATIVE)
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
