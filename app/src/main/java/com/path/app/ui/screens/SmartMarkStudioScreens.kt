package com.path.app.ui.screens

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.data.android.DocumentTextExtractor
import com.path.app.domain.i18n.tx
import com.path.app.domain.model.*
import com.path.app.domain.repository.PathResult
import com.path.app.ui.components.*
import com.path.app.ui.state.PathViewModel
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * Modular Teacher-operated SmartMark editors:
 * - Mark-scheme rubric builder (per-question prompt / expected answer / marks)
 * - 10 MB file attachment manager (PDF/PNG/JPG/JPEG/DOC/DOCX) using real DocumentTextExtractor
 */
@Composable
fun SmartMarkMarkSchemeEditor(
    assignment: SmartMarkAssignment,
    lang: AppLanguage,
    vm: PathViewModel,
    onSaved: (String) -> Unit,
) {
    val colors = PathThemeTokens.colors
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var qPrompt by remember { mutableStateOf("") }
    var qExpected by remember { mutableStateOf("") }
    var qMarks by remember { mutableStateOf("10") }
    var qIsMcq by remember { mutableStateOf(assignment.type == SmartMarkAssignmentType.MCQ) }
    var summary by remember(assignment.id) { mutableStateOf(assignment.markSchemeSummary) }
    var extractedHint by remember { mutableStateOf<String?>(null) }

    val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            scope.launch {
                val res = DocumentTextExtractor.extract(context, uri)
                when (val attach = vm.repository.attachSmartMarkFile(assignment.id, "mark_scheme", res.fileName, res.mimeType, res.sizeBytes)) {
                    is PathResult.Success -> {
                        extractedHint = "Attached ${res.fileName} (${res.text.length} chars extracted)."
                        if (res.text.isNotBlank() && summary.isBlank()) summary = res.text.take(600)
                    }
                    is PathResult.Error -> extractedHint = attach.message
                }
            }
        }
    }

    PathCard(accentBorder = true) {
        Text(lang.tx("Mark Scheme & Files (Teacher)", "نموذج الإجابة والملفات", "Barème et fichiers"), color = PathPalette.Yellow, fontWeight = FontWeight.Bold, fontSize = 13.sp)
        Spacer(Modifier.height(6.dp))
        PathTextField(summary, { summary = it }, lang.tx("Rubric Summary", "ملخص نموذج الإجابة", "Résumé du barème"), singleLine = false, minLines = 2)
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PathSecondaryButton(lang.tx("Attach File (10 MB)", "إرفاق ملف", "Joindre fichier"), modifier = Modifier.weight(1f), onClick = { filePicker.launch(arrayOf("*/*")) })
            PathBadge(if (qIsMcq) "MCQ" else "Theory", tone = PathPalette.Yellow, modifier = Modifier.align(Alignment.CenterVertically).clickable { qIsMcq = !qIsMcq })
        }
        extractedHint?.let { Spacer(Modifier.height(4.dp)); Text(it, color = colors.textMuted, fontSize = 11.5.sp) }
        if (assignment.attachedFileNames.isNotEmpty()) {
            Spacer(Modifier.height(4.dp))
            Text("Files: ${assignment.attachedFileNames.joinToString(", ")}", color = colors.textSecondary, fontSize = 11.5.sp)
        }
        Spacer(Modifier.height(8.dp))
        PathTextField(qPrompt, { qPrompt = it }, lang.tx("Question Prompt", "نص السؤال", "Question"), placeholder = "Explain Newton's 2nd law")
        Spacer(Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PathTextField(qExpected, { qExpected = it }, lang.tx("Expected Answer", "الإجابة النموذجية", "Réponse attendue"), modifier = Modifier.weight(1f))
            PathTextField(qMarks, { qMarks = it.filter { c -> c.isDigit() || c == '.' } }, "Pts", modifier = Modifier.width(74.dp))
        }
        Spacer(Modifier.height(8.dp))
        PathSecondaryButton(
            text = lang.tx("Add Question to Mark Scheme", "إضافة سؤال لنموذج الإجابة", "Ajouter la question"),
            enabled = qPrompt.isNotBlank(),
            onClick = {
                scope.launch {
                    val nextQ = SmartMarkQuestion(
                        id = "smq_${UUID.randomUUID().toString().take(6)}",
                        number = assignment.questions.size + 1,
                        prompt = qPrompt.trim(),
                        expectedAnswer = qExpected.trim(),
                        maxMarks = qMarks.toDoubleOrNull()?.coerceAtLeast(0.5) ?: 10.0,
                        isMcq = qIsMcq,
                    )
                    when (val r = vm.repository.saveSmartMarkMarkScheme(assignment.id, assignment.questions + nextQ, summary)) {
                        is PathResult.Success -> { qPrompt = ""; qExpected = ""; onSaved("Saved rubric (${r.value.questions.size} questions, ${r.value.totalMarks} pts).") }
                        is PathResult.Error -> onSaved(r.message)
                    }
                }
            },
        )
        if (assignment.questions.isNotEmpty()) {
            Spacer(Modifier.height(6.dp))
            assignment.questions.forEach { q ->
                Text("Q${q.number} (${q.maxMarks} pts): ${q.prompt}", color = colors.textSecondary, fontSize = 11.5.sp)
            }
        }
    }
}
