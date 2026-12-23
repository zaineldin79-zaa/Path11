package com.path.app

import com.path.app.data.android.DocumentTextExtractor
import com.path.app.data.local.LocalPathStore
import com.path.app.domain.i18n.PathStrings
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.PathConstants
import com.path.app.domain.model.PathSchemaRegistry
import com.path.app.domain.scoring.PathScoringEngine
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class PathSchemaAndParityTest {

    @Test
    fun all_66_original_database_tables_registered_and_unique() {
        val tables = PathSchemaRegistry.ALL_66_TABLES
        assertEquals(66, tables.size)
        assertEquals(66, tables.distinct().size)
        assertTrue(tables.contains("smartmark_scan_originals"))
        assertTrue(tables.contains("first_submission_bonuses"))
        assertTrue(tables.contains("classroom_rank_events"))
        assertTrue(tables.contains("parent_top_three_achievements"))
        assertTrue(tables.contains("volt_usage_events"))
        assertTrue(tables.contains("offline_sync_receipts"))
    }

    @Test
    fun docx_xml_extraction_reads_paragraphs_and_unescapes_entities() {
        val xml = """
            <w:document><w:body>
              <w:p><w:r><w:t>Newton&apos;s 2nd Law: F = m &amp; a</w:t></w:r></w:p>
              <w:p><w:r><w:t>Momentum = p</w:t></w:r></w:p>
            </w:body></w:document>
        """.trimIndent()
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { zos ->
            zos.putNextEntry(ZipEntry("word/document.xml"))
            zos.write(xml.toByteArray(Charsets.UTF_8))
            zos.closeEntry()
        }
        val text = DocumentTextExtractor.extractDocxText(out.toByteArray())
        assertTrue(text.contains("Newton's 2nd Law: F = m & a"))
        assertTrue(text.contains("Momentum = p"))
    }

    @Test
    fun sha256_checksum_is_deterministic_64_hex_chars() {
        val digest = LocalPathStore.sha256Hex("PATH_BACKUP_CHECK".toByteArray(Charsets.UTF_8))
        assertEquals(64, digest.length)
        assertEquals(digest, LocalPathStore.sha256Hex("PATH_BACKUP_CHECK".toByteArray(Charsets.UTF_8)))
    }

    @Test
    fun deactivation_paragraph_matches_across_en_ar_and_fr() {
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_EN, AppLanguage.EN))
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_AR, AppLanguage.AR))
        assertTrue(PathScoringEngine.validateDeactivationParagraph(PathConstants.DEACTIVATION_PARAGRAPH_FR, AppLanguage.FR))
        assertFalse(PathScoringEngine.validateDeactivationParagraph("unlock me", AppLanguage.EN))
    }

    @Test
    fun i18n_core_keys_localize_into_english_arabic_and_french() {
        AppLanguage.entries.forEach { lang ->
            assertTrue(PathStrings.formatDuration(95, lang).isNotBlank())
            assertTrue(PathStrings.activityStatusLabel(online = false, pendingSync = 3, lang = lang).contains("3"))
            assertTrue(PathStrings.roleLabel("teacher", lang).isNotBlank())
            assertTrue(PathStrings.plannerCategoryLabel("exam", lang).isNotBlank())
            assertTrue(PathStrings.assignmentStatusLabel("released", lang).isNotBlank())
        }
        assertNotEquals(PathStrings.roleLabel("teacher", AppLanguage.EN), PathStrings.roleLabel("teacher", AppLanguage.AR))
        assertNotEquals(PathStrings.roleLabel("teacher", AppLanguage.EN), PathStrings.roleLabel("teacher", AppLanguage.FR))
    }
}
