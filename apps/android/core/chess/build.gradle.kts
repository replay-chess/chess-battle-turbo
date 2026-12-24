plugins {
    id("rc.jvm.library")
    id("rc.serialization")
}

dependencies {
    api(libs.kotlinx.coroutines.core)
}

val repo = isolated.rootProject.projectDirectory.dir("../..")

// The bot ladder belongs to the engine and is measured there. The app reads that one file, so the two cannot drift apart.
tasks.processResources {
    from(repo.file("packages/native-engine/ladder/ladder-native.json")) { into("rc") }
}

// The tests read the fixtures of the web packages and the golden vectors where they are.
tasks.test {
    val fixtures = listOf(
        repo.dir("packages/chess-fixtures"),
        repo.dir("docs/native/analysis"),
        repo.dir("packages/game-core/test/fixtures"),
        repo.dir("apps/web/public/openings"),
        repo.dir("apps/web/content/openings/notes"),
    )
    for ((index, dir) in fixtures.withIndex()) {
        // Without what pnpm and turbo put there: it differs between worktrees, and the test would never come from the cache.
        val files = fileTree(dir) { exclude("node_modules", ".turbo") }
        inputs.files(files).withPropertyName("fixtures$index").withPathSensitivity(PathSensitivity.RELATIVE)
    }
    jvmArgumentProviders += objects.newInstance<RepoPath>().apply { path = repo.asFile.canonicalPath }
}
