package tech.playchess.replaychess.feature.settings

import tech.playchess.replaychess.feature.settings.legal.Licence
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Everything the modules use has its licence in the app (compliance L7). */
class LicencesTest {
    private val root = generateSequence(File("").absoluteFile) { it.parentFile }.first { File(it, "settings.gradle.kts").exists() }

    /** `androidx-core-ktx` to `androidx.core:core-ktx`. */
    private val catalogue = Regex("""^([\w-]+) = \{ module = "([^"]+)"""", RegexOption.MULTILINE)
        .findAll(File(root, "gradle/libs.versions.toml").readText())
        .associate { it.groupValues[1] to it.groupValues[2] }

    private val used = Regex("""^\s*(?:implementation|api)\((?:platform\()?libs\.([\w.]+)\)""", RegexOption.MULTILINE)

    @Test
    fun `every library of every module is in the list`() {
        val files = listOf("app", "core", "feature").flatMap { folder ->
            File(root, folder).walk().maxDepth(2).filter { it.name == "build.gradle.kts" }
        }
        assertTrue(files.size > 15)
        val aliases = files.flatMap { file -> used.findAll(file.readText()).map { it.groupValues[1].replace('.', '-') } }.toSet()
        assertTrue(aliases.size > 15)
        val groups = Licence.entries.flatMap { it.groups }
        val missing = aliases.filterNot { it.startsWith("bundles-") }.map { alias -> catalogue.getValue(alias) }
            .filter { module -> groups.none { module.substringBefore(':') == it || module.startsWith("$it.") } }
        assertEquals(emptyList(), missing, "Add an entry to Licence")
    }

    @Test
    fun `every entry has a full text`() {
        for (licence in Licence.entries) {
            val text = File("src/main/assets/licences/${licence.file}.txt").readText()
            assertTrue(text.length > 200, licence.name)
        }
        val kept = Licence.entries.map { "${it.file}.txt" }.toSet()
        assertEquals(kept, File("src/main/assets/licences").list().orEmpty().toSet())
        assertTrue("Naman Thanki" in File("src/main/assets/licences/chal.txt").readText())
    }
}
