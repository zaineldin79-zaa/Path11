package com.path.app.ui.theme

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.R
import com.path.app.domain.model.AppLanguage
import com.path.app.domain.model.AppearanceContrast
import com.path.app.domain.model.AppearanceDensity
import com.path.app.domain.model.AppearanceMotion
import com.path.app.domain.model.ThemeMode

// Exact PATH palette tokens mirrored 1:1 from src/index.css
object PathPalette {
    val BgDark = Color(0xFF080808)
    val Black = Color(0xFF000000)
    val Yellow = Color(0xFFFFD600)
    val YellowPressed = Color(0xFFE6C000)
    val YellowHover = Color(0xFFF5CE00)
    val YellowLightHighlight = Color(0xFFFFE548)
    val YellowWarmText = Color(0xFFFFE26A)
    val YellowGoldEnd = Color(0xFFFFB400)
    val White = Color(0xFFFFFFFF)
    val Grey = Color(0xFFA3A3A3)
    val NavInactive = Color(0xFF8C8C8C)
    val CardDark = Color(0xFF121212)
    val CardDarkAlt = Color(0xFF141414)
    val SurfaceDarkNav = Color(0xF20B0B0B)
    val SurfaceDarkElevated = Color(0xFF1B1B1B)
    val SurfaceDarkHover = Color(0xFF161616)
    val SurfaceDarkDisabled = Color(0xFF1F1F1F)
    val SelectedTintDark = Color(0xFF171406)
    val BorderDark = Color(0xFF242424)
    val BorderDarkNav = Color(0xFF1D1D1D)
    val BorderDarkStrong = Color(0xFF3A3A3A)
    val BorderYellowSubtle = Color(0xFF4A4114)
    val ErrorDarkBg = Color(0xFF221212)
    val ErrorDarkText = Color(0xFFFF7A7A)
    val ErrorDarkBorder = Color(0xFF4A2323)
    val DangerRed = Color(0xFFC62828)

    // Light Mode tokens (src/index.css lines 881-1161)
    val BgLight = Color(0xFFF3F4F6)
    val CardLight = Color(0xFFFFFFFF)
    val SurfaceLightNav = Color(0xF0FFFFFF)
    val SurfaceLightElevated = Color(0xFFECEEF1)
    val SurfaceLightHover = Color(0xFFE2E5EA)
    val SelectedTintLight = Color(0xFFFFFBEB)
    val TextPrimaryLight = Color(0xFF111111)
    val TextSecondaryLight = Color(0xFF374151)
    val TextMutedLight = Color(0xFF52525B)
    val YellowTextLight = Color(0xFF9A7400)
    val BorderLight = Color(0xFFE4E4E7)
    val BorderYellowLight = Color(0xFFEAB308)
    val ErrorLightBg = Color(0xFFFEF2F2)
    val ErrorLightText = Color(0xFFB91C1C)
    val ErrorLightBorder = Color(0xFFFECACA)
}

@Immutable
data class PathColors(
    val isLight: Boolean,
    val background: Color,
    val surface: Color,
    val surfaceElevated: Color,
    val surfaceHover: Color,
    val navSurface: Color,
    val selectedSurface: Color,
    val primary: Color,
    val primaryPressed: Color,
    val primaryText: Color,
    val onPrimary: Color,
    val textPrimary: Color,
    val textSecondary: Color,
    val textMuted: Color,
    val textDisabled: Color,
    val border: Color,
    val borderNav: Color,
    val borderStrong: Color,
    val borderAccent: Color,
    val errorBg: Color,
    val errorText: Color,
    val errorBorder: Color,
    val danger: Color,
    val success: Color,
    val successBg: Color,
    val info: Color,
    val scrim: Color,
)

private val DarkPathColors = PathColors(
    isLight = false,
    background = PathPalette.BgDark,
    surface = PathPalette.CardDark,
    surfaceElevated = PathPalette.SurfaceDarkElevated,
    surfaceHover = PathPalette.SurfaceDarkHover,
    navSurface = PathPalette.SurfaceDarkNav,
    selectedSurface = PathPalette.SelectedTintDark,
    primary = PathPalette.Yellow,
    primaryPressed = PathPalette.YellowPressed,
    primaryText = PathPalette.Yellow,
    onPrimary = PathPalette.Black,
    textPrimary = PathPalette.White,
    textSecondary = Color(0xFFD4D4D4),
    textMuted = PathPalette.Grey,
    textDisabled = Color(0xFF666666),
    border = PathPalette.BorderDark,
    borderNav = PathPalette.BorderDarkNav,
    borderStrong = PathPalette.BorderDarkStrong,
    borderAccent = PathPalette.BorderYellowSubtle,
    errorBg = PathPalette.ErrorDarkBg,
    errorText = PathPalette.ErrorDarkText,
    errorBorder = PathPalette.ErrorDarkBorder,
    danger = PathPalette.DangerRed,
    success = Color(0xFF4ADE80),
    successBg = Color(0xFF0F2417),
    info = Color(0xFF60A5FA),
    scrim = Color(0xCC000000),
)

private val HighContrastDarkPathColors = DarkPathColors.copy(
    background = PathPalette.Black,
    surface = Color(0xFF0B0B0B),
    border = Color(0xFF3A3A3A),
    borderStrong = Color(0xFF5A5A5A),
    textMuted = Color(0xFFC4C4C4),
)

private val LightPathColors = PathColors(
    isLight = true,
    background = PathPalette.BgLight,
    surface = PathPalette.CardLight,
    surfaceElevated = PathPalette.SurfaceLightElevated,
    surfaceHover = PathPalette.SurfaceLightHover,
    navSurface = PathPalette.SurfaceLightNav,
    selectedSurface = PathPalette.SelectedTintLight,
    primary = PathPalette.Yellow,
    primaryPressed = PathPalette.YellowPressed,
    primaryText = PathPalette.YellowTextLight,
    onPrimary = PathPalette.BgDark,
    textPrimary = PathPalette.TextPrimaryLight,
    textSecondary = PathPalette.TextSecondaryLight,
    textMuted = PathPalette.TextMutedLight,
    textDisabled = Color(0xFF9CA3AF),
    border = PathPalette.BorderLight,
    borderNav = PathPalette.BorderLight,
    borderStrong = Color(0xFFD4D4D8),
    borderAccent = PathPalette.BorderYellowLight,
    errorBg = PathPalette.ErrorLightBg,
    errorText = PathPalette.ErrorLightText,
    errorBorder = PathPalette.ErrorLightBorder,
    danger = PathPalette.DangerRed,
    success = Color(0xFF15803D),
    successBg = Color(0xFFF0FDF4),
    info = Color(0xFF1D4ED8),
    scrim = Color(0x6B111111),
)

// Exact local Google Fonts downloaded via font-util
val ArchivoFontFamily = FontFamily(Font(R.font.archivo, FontWeight.Normal), Font(R.font.archivo, FontWeight.Bold), Font(R.font.archivo, FontWeight.Black))
val ManropeFontFamily = FontFamily(Font(R.font.manrope, FontWeight.Normal), Font(R.font.manrope, FontWeight.Medium), Font(R.font.manrope, FontWeight.SemiBold), Font(R.font.manrope, FontWeight.Bold))
val CairoFontFamily = FontFamily(Font(R.font.cairo, FontWeight.Normal), Font(R.font.cairo, FontWeight.Bold), Font(R.font.cairo, FontWeight.Black))
val IbmPlexArabicFontFamily = FontFamily(Font(R.font.ibm_plex_sans_arabic, FontWeight.Normal), Font(R.font.ibm_plex_sans_arabic, FontWeight.Medium), Font(R.font.ibm_plex_sans_arabic, FontWeight.SemiBold), Font(R.font.ibm_plex_sans_arabic, FontWeight.Bold))

val LocalPathColors = staticCompositionLocalOf { DarkPathColors }
val LocalPathDisplayFont = staticCompositionLocalOf { ArchivoFontFamily }
val LocalPathReducedMotion = staticCompositionLocalOf { false }
val LocalPathCompact = staticCompositionLocalOf { false }

private fun buildTypography(display: FontFamily, body: FontFamily, scale: Float): Typography = Typography(
    displayLarge = TextStyle(fontFamily = display, fontWeight = FontWeight.Black, fontSize = (36f * scale).sp, lineHeight = (40f * scale).sp),
    displayMedium = TextStyle(fontFamily = display, fontWeight = FontWeight.Bold, fontSize = (28f * scale).sp, lineHeight = (34f * scale).sp),
    headlineMedium = TextStyle(fontFamily = display, fontWeight = FontWeight.Bold, fontSize = (22f * scale).sp, lineHeight = (28f * scale).sp),
    titleLarge = TextStyle(fontFamily = display, fontWeight = FontWeight.Bold, fontSize = (19f * scale).sp, lineHeight = (25f * scale).sp),
    titleMedium = TextStyle(fontFamily = display, fontWeight = FontWeight.SemiBold, fontSize = (16f * scale).sp, lineHeight = (22f * scale).sp),
    bodyLarge = TextStyle(fontFamily = body, fontWeight = FontWeight.Normal, fontSize = (15f * scale).sp, lineHeight = (22f * scale).sp),
    bodyMedium = TextStyle(fontFamily = body, fontWeight = FontWeight.Normal, fontSize = (14f * scale).sp, lineHeight = (20f * scale).sp),
    bodySmall = TextStyle(fontFamily = body, fontWeight = FontWeight.Normal, fontSize = (12.5f * scale).sp, lineHeight = (18f * scale).sp),
    labelLarge = TextStyle(fontFamily = display, fontWeight = FontWeight.Bold, fontSize = (14f * scale).sp, lineHeight = (18f * scale).sp),
    labelMedium = TextStyle(fontFamily = body, fontWeight = FontWeight.Medium, fontSize = (12f * scale).sp, lineHeight = (16f * scale).sp),
    labelSmall = TextStyle(fontFamily = body, fontWeight = FontWeight.Medium, fontSize = (10.5f * scale).sp, lineHeight = (13f * scale).sp),
)

private val PathShapes = Shapes(
    small = RoundedCornerShape(10.dp),
    medium = RoundedCornerShape(16.dp),
    large = RoundedCornerShape(24.dp),
)

@Composable
fun PathTheme(
    themeMode: ThemeMode = ThemeMode.DARK,
    contrast: AppearanceContrast = AppearanceContrast.STANDARD,
    density: AppearanceDensity = AppearanceDensity.COMFORTABLE,
    motion: AppearanceMotion = AppearanceMotion.FULL,
    language: AppLanguage = AppLanguage.EN,
    systemDark: Boolean = true,
    content: @Composable () -> Unit,
) {
    val useLight = when (themeMode) {
        ThemeMode.LIGHT -> true
        ThemeMode.DARK -> false
        ThemeMode.SYSTEM -> !systemDark
    }
    val colors = when {
        useLight -> LightPathColors
        contrast == AppearanceContrast.HIGH_CONTRAST -> HighContrastDarkPathColors
        else -> DarkPathColors
    }
    val displayFont = if (language == AppLanguage.AR) CairoFontFamily else ArchivoFontFamily
    val bodyFont = if (language == AppLanguage.AR) IbmPlexArabicFontFamily else ManropeFontFamily
    val scale = if (density == AppearanceDensity.COMPACT) 0.94f else 1f
    val layoutDir = if (language == AppLanguage.AR) LayoutDirection.Rtl else LayoutDirection.Ltr

    val m3Scheme = if (useLight) {
        lightColorScheme(
            primary = colors.primary,
            onPrimary = colors.onPrimary,
            background = colors.background,
            onBackground = colors.textPrimary,
            surface = colors.surface,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.surfaceElevated,
            onSurfaceVariant = colors.textMuted,
            outline = colors.border,
            error = colors.errorText,
        )
    } else {
        darkColorScheme(
            primary = colors.primary,
            onPrimary = colors.onPrimary,
            background = colors.background,
            onBackground = colors.textPrimary,
            surface = colors.surface,
            onSurface = colors.textPrimary,
            surfaceVariant = colors.surfaceElevated,
            onSurfaceVariant = colors.textMuted,
            outline = colors.border,
            error = colors.errorText,
        )
    }

    CompositionLocalProvider(
        LocalPathColors provides colors,
        LocalPathDisplayFont provides displayFont,
        LocalPathReducedMotion provides (motion == AppearanceMotion.REDUCE),
        LocalPathCompact provides (density == AppearanceDensity.COMPACT),
        LocalLayoutDirection provides layoutDir,
    ) {
        MaterialTheme(
            colorScheme = m3Scheme,
            typography = buildTypography(displayFont, bodyFont, scale),
            shapes = PathShapes,
            content = content,
        )
    }
}

object PathThemeTokens {
    val colors: PathColors
        @Composable get() = LocalPathColors.current
    val displayFont: FontFamily
        @Composable get() = LocalPathDisplayFont.current
    val reducedMotion: Boolean
        @Composable get() = LocalPathReducedMotion.current
    val compact: Boolean
        @Composable get() = LocalPathCompact.current
}
