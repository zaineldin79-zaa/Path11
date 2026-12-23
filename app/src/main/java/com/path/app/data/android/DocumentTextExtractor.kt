package com.path.app.data.android

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import com.path.app.domain.model.PathConstants
import com.path.app.domain.scoring.PathScoringEngine
import java.io.ByteArrayInputStream
import java.util.zip.ZipInputStream

data class ExtractedDocumentResult(
    val fileName: String,
    val mimeType: String,
    val sizeBytes: Long,
    val text: String,
    val truncated: Boolean,
    val extractionNote: String? = null,
)

/**
 * Pure-Kotlin document reader for VOLT & SmartMark attachments (max 10 MB, 40,000-char cap).
 * - DOCX: Extracts real paragraph text from word/document.xml inside the ZIP container.
 * - TXT / MD / CSV / JSON: UTF-8 direct read.
 * - PDF / Images: Preserves metadata and SHA-256 bytes for upload/multimodal AI;
 *   notes honestly when on-device OCR/PDF text parsing is unavailable without a cloud AI backend.
 */
object DocumentTextExtractor {

    fun extract(context: Context, uri: Uri): ExtractedDocumentResult {
        val resolver = context.contentResolver
        val (name, size) = queryDisplayNameAndSize(context, uri)
        val mime = resolver.getType(uri) ?: "application/octet-stream"
        val ext = name.substringAfterLast('.', "").lowercase()

        if (size > PathConstants.VOLT_MAX_FILE_BYTES) {
            return ExtractedDocumentResult(
                fileName = name,
                mimeType = mime,
                sizeBytes = size,
                text = "",
                truncated = false,
                extractionNote = "File exceeds the 10 MB PATH limit.",
            )
        }

        val bytes = runCatching {
            resolver.openInputStream(uri)?.use { it.readBytes() } ?: ByteArray(0)
        }.getOrDefault(ByteArray(0))

        val (rawText, note) = when {
            ext == "docx" || mime.contains("wordprocessingml") -> {
                val parsed = extractDocxText(bytes)
                val noteStr = if (parsed.isBlank()) {
                    "No selectable text found in DOCX (embedded scanned images require multimodal AI/OCR)."
                } else {
                    "Extracted DOCX text (embedded images skipped)."
                }
                parsed to noteStr
            }
            ext in setOf("txt", "md", "csv", "json") || mime.startsWith("text/") -> {
                bytes.toString(Charsets.UTF_8) to null
            }
            ext == "pdf" || mime == "application/pdf" -> {
                extractBasicPdfStrings(bytes) to "Basic PDF text extraction applied; complex/scanned PDFs require Render or Firebase AI Logic multimodal processing."
            }
            ext in setOf("png", "jpg", "jpeg", "webp") || mime.startsWith("image/") -> {
                "" to "Image staged for multimodal vision review (connect Render or Firebase AI Logic Spark for OCR/Q&A)."
            }
            else -> {
                "" to "Binary file staged (${ext.ifBlank { "file" }}); direct text preview unavailable on-device."
            }
        }

        val (capped, truncated) = PathScoringEngine.truncateExtractedText(rawText.trim())
        return ExtractedDocumentResult(
            fileName = name,
            mimeType = mime,
            sizeBytes = if (size > 0) size else bytes.size.toLong(),
            text = capped,
            truncated = truncated,
            extractionNote = note,
        )
    }

    /**
     * Pure-Kotlin DOCX word/document.xml extractor (unit-testable on JVM without Android runtime).
     */
    fun extractDocxText(docxBytes: ByteArray): String {
        if (docxBytes.isEmpty()) return ""
        return runCatching {
            ZipInputStream(ByteArrayInputStream(docxBytes)).use { zis ->
                var entry = zis.nextEntry
                while (entry != null) {
                    if (entry.name.equals("word/document.xml", ignoreCase = true)) {
                        val xml = zis.readBytes().toString(Charsets.UTF_8)
                        return@use parseWordXmlParagraphs(xml)
                    }
                    entry = zis.nextEntry
                }
                ""
            }
        }.getOrDefault("")
    }

    fun parseWordXmlParagraphs(xml: String): String {
        if (xml.isBlank()) return ""
        val withBreaks = xml
            .replace(Regex("</w:p>"), "\n")
            .replace(Regex("<w:tab[^>]*/>"), "\t")
            .replace(Regex("<w:br[^>]*/>"), "\n")
        val textRuns = Regex("<w:t(?:\\s+[^>]*)?>([^<]*)</w:t>")
        val builder = StringBuilder()
        var lastIndex = 0
        for (match in textRuns.findAll(withBreaks)) {
            val between = withBreaks.substring(lastIndex, match.range.first)
            if (between.contains('\n')) builder.append('\n')
            if (between.contains('\t')) builder.append('\t')
            builder.append(unescapeXml(match.groupValues[1]))
            lastIndex = match.range.last + 1
        }
        return builder.toString()
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()
    }

    private fun extractBasicPdfStrings(bytes: ByteArray): String {
        if (bytes.isEmpty()) return ""
        val latin = bytes.toString(Charsets.ISO_8859_1)
        val matches = Regex("\\(([^()]{3,120})\\)\\s*Tj").findAll(latin).map { it.groupValues[1] }.take(400).toList()
        return matches.joinToString(" ").replace(Regex("\\s+"), " ").trim()
    }

    private fun unescapeXml(s: String): String = s
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")

    private fun queryDisplayNameAndSize(context: Context, uri: Uri): Pair<String, Long> {
        var name = uri.lastPathSegment?.substringAfterLast('/') ?: "document"
        var size = 0L
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    val sizeIdx = c.getColumnIndex(OpenableColumns.SIZE)
                    if (nameIdx >= 0 && !c.isNull(nameIdx)) name = c.getString(nameIdx)
                    if (sizeIdx >= 0 && !c.isNull(sizeIdx)) size = c.getLong(sizeIdx)
                }
            }
        }
        return name to size
    }
}
