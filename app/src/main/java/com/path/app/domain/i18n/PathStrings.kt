package com.path.app.domain.i18n

import com.path.app.domain.model.AppLanguage
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

fun AppLanguage.tx(en: String, ar: String, fr: String = en): String = when (this) {
    AppLanguage.AR -> ar
    AppLanguage.FR -> fr
    AppLanguage.EN -> en
}

fun AppLanguage.toJavaLocale(): Locale = when (this) {
    AppLanguage.AR -> Locale("ar")
    AppLanguage.FR -> Locale("fr")
    AppLanguage.EN -> Locale.ENGLISH
}

object PathStrings {
    fun roleLabel(role: String, lang: AppLanguage): String = when (role.lowercase()) {
        "student" -> lang.tx("Student", "طالب", "Étudiant")
        "teacher" -> lang.tx("Teacher", "معلم", "Enseignant")
        "parent" -> lang.tx("Parent", "ولي أمر", "Parent")
        else -> role
    }

    fun goalLabel(goalId: String, lang: AppLanguage): String = when (goalId) {
        "reduce_scrolling" -> lang.tx("Reduce mindless scrolling", "تقليل التصفح العشوائي", "Réduire le défilement")
        "study_teaching_productivity" -> lang.tx("Improve study & teaching productivity", "رفع إنتاجية الدراسة والتعليم", "Productivité scolaire")
        "focus_concentration" -> lang.tx("Build deep focus & concentration", "تعزيز التركيز العميق", "Concentration profonde")
        "better_habits" -> lang.tx("Build better daily habits", "بناء عادات يومية أفضل", "Meilleures habitudes")
        "time_management" -> lang.tx("Master time management", "إتقان إدارة الوقت", "Gestion du temps")
        "all" -> lang.tx("All of the above", "كل ما سبق", "Tout ce qui précède")
        else -> goalId
    }

    fun discoveryLabel(id: String, lang: AppLanguage): String = when (id) {
        "tiktok" -> "TikTok"
        "instagram" -> "Instagram"
        "youtube" -> "YouTube"
        "friend" -> lang.tx("Friend or classmate", "صديق أو زميل", "Ami ou camarade")
        "teacher_school" -> lang.tx("Teacher or school", "معلم أو مدرسة", "Enseignant ou école")
        "search" -> lang.tx("Search engine", "محرك بحث", "Moteur de recherche")
        "other" -> lang.tx("Other", "أخرى", "Autre")
        else -> id
    }

    fun plannerCategoryLabel(cat: String, lang: AppLanguage): String = when (cat.lowercase()) {
        "study" -> lang.tx("Study", "دراسة", "Étude")
        "homework" -> lang.tx("Homework", "واجب", "Devoir")
        "exam" -> lang.tx("Exam Prep", "تحضير اختبار", "Préparation examen")
        "habit" -> lang.tx("Habit", "عادة", "Habitude")
        "personal" -> lang.tx("Personal", "شخصي", "Personnel")
        else -> cat
    }

    fun assignmentStatusLabel(status: String, lang: AppLanguage): String = when (status.lowercase()) {
        "pending" -> lang.tx("Pending", "قيد الانتظار", "En attente")
        "processing" -> lang.tx("Processing", "جارٍ التحليل", "En cours")
        "ai_graded" -> lang.tx("AI Draft", "مسودة الذكاء", "Brouillon IA")
        "teacher_reviewed" -> lang.tx("Reviewed", "تمت المراجعة", "Vérifié")
        "released" -> lang.tx("Released", "منشور", "Publié")
        else -> status
    }

    fun activityStatusLabel(online: Boolean, pendingSync: Int, lang: AppLanguage): String = when {
        online && pendingSync == 0 -> lang.tx("Synced online", "متصل ومُزامَن", "Synchronisé")
        online -> lang.tx("Syncing ($pendingSync)", "جارٍ المزامنة ($pendingSync)", "Synchro ($pendingSync)")
        else -> lang.tx("Offline ($pendingSync queued)", "غير متصل ($pendingSync محفوظ)", "Hors ligne ($pendingSync)")
    }

    fun formatDuration(minutes: Int, lang: AppLanguage): String {
        val h = minutes / 60
        val m = minutes % 60
        return when {
            h > 0 && m > 0 -> lang.tx("${h}h ${m}m", "$h س $m د", "${h} h ${m} min")
            h > 0 -> lang.tx("${h}h", "$h س", "${h} h")
            else -> lang.tx("${m}m", "$m د", "${m} min")
        }
    }

    fun formatDateTime(epochMs: Long, lang: AppLanguage): String {
        val fmt = SimpleDateFormat("MMM d, HH:mm", lang.toJavaLocale())
        return fmt.format(Date(epochMs))
    }

    /** Exact localized key coverage registry verified by JVM unit tests. */
    val CORE_I18N_KEYS: List<String> = listOf(
        "student", "teacher", "parent",
        "reduce_scrolling", "study_teaching_productivity", "focus_concentration", "better_habits", "time_management", "all",
        "friend", "teacher_school", "search", "other",
        "study", "homework", "exam", "habit", "personal",
        "pending", "processing", "ai_graded", "teacher_reviewed", "released",
    )
}
