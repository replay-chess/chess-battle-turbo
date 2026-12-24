plugins {
    id("rc.android.library")
    id("rc.android.compose.runtime")
    id("rc.android.hilt")
    id("rc.serialization")
}

dependencies {
    api(project(":core:chess"))
    api(libs.kotlinx.serialization.json)
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.work.runtime)
    implementation(libs.kotlinx.coroutines.android)
    implementation(libs.okhttp)
    implementation(libs.clerk.api)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    androidTestImplementation(libs.bundles.android.test)
}

/** Lays the scenarios and the pictures of `packages/native-fixtures` out as assets, under `fixtures/`. */
abstract class FixtureAssets : DefaultTask() {
    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val scenarios: DirectoryProperty

    @get:InputDirectory
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val images: DirectoryProperty

    @get:OutputDirectory
    abstract val assets: DirectoryProperty

    @get:Inject
    abstract val files: FileSystemOperations

    @TaskAction
    fun copy() {
        files.sync {
            from(scenarios)
            into(assets.dir("fixtures"))
            into("images") { from(images) }
        }
    }
}

val fixtureAssets = tasks.register<FixtureAssets>("fixtureAssets") {
    val fixtures = rootProject.layout.projectDirectory.dir("../../packages/native-fixtures")
    scenarios = fixtures.dir("scenarios")
    images = fixtures.dir("images")
    assets = layout.buildDirectory.dir("generated/fixtureAssets")
}

// The files and the code that reads them are only in the debug build.
androidComponents {
    onVariants(selector().withBuildType("debug")) { variant ->
        variant.sources.assets?.addGeneratedSourceDirectory(fixtureAssets, FixtureAssets::assets)
    }
}
