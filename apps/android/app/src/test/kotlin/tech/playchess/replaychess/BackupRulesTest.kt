package tech.playchess.replaychess

import tech.playchess.replaychess.core.data.model.DevicePreferences
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals

/** Both rule files let one file out and nothing else: no token, no queue, no answer of the API. */
class BackupRulesTest {
    @Test
    fun `only the settings of the phone are backed up`() {
        val allowed = """<include domain="file" path="datastore/${DevicePreferences.FILE}.preferences_pb" />"""
        for ((name, count) in mapOf("data_extraction_rules" to 2, "full_backup_content" to 1)) {
            val rules = File("src/main/res/xml/$name.xml").readText()
            assertEquals(List(count) { allowed }, Regex("<include[^>]*>").findAll(rules).map { it.value }.toList(), name)
        }
    }
}
