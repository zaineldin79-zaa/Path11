package com.path.app.ui.components

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.path.app.domain.model.VoltMood
import com.path.app.ui.theme.ArchivoFontFamily
import com.path.app.ui.theme.PathPalette
import com.path.app.ui.theme.PathThemeTokens

// Exact SVG path data from src/components/PathIcon.tsx
const val PATH_TOP_FIN_D = "M 360 302 L 762 62 L 584 288 L 712 288 L 698 302 Z"
const val PATH_MAIN_MARK_D =
    "M 326 320 L 732 320 C 844 320 888 370 880 436 C 874 508 812 572 722 572 L 536 572 L 500 666 L 622 666 L 260 918 L 440 486 L 694 486 C 740 486 760 468 760 444 C 760 416 738 402 694 402 L 436 402 L 356 612 L 192 674 Z"

enum class PathIconShape { ROUNDED, SQUARE, CIRCLE }
enum class PathIconLayer { FULL, BASE, BOLT, LETTER }

@Composable
fun PathIcon(
    modifier: Modifier = Modifier,
    size: Dp = 64.dp,
    shape: PathIconShape = PathIconShape.ROUNDED,
    layer: PathIconLayer = PathIconLayer.FULL,
    transparent: Boolean = false,
    subtleGlow: Boolean = false,
    solidFill: Color? = null,
    contentDesc: String = "PATH logo",
) {
    val topFinPath = remember { PathParser().parsePathString(PATH_TOP_FIN_D).toPath() }
    val mainMarkPath = remember { PathParser().parsePathString(PATH_MAIN_MARK_D).toPath() }

    val clipShape = when (shape) {
        PathIconShape.CIRCLE -> CircleShape
        PathIconShape.ROUNDED -> RoundedCornerShape(size * 0.22f)
        PathIconShape.SQUARE -> RoundedCornerShape(0.dp)
    }

    Box(
        modifier = modifier
            .size(size)
            .then(if (!transparent) Modifier.clip(clipShape) else Modifier)
            .semantics { contentDescription = contentDesc }
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val sx = this.size.width / 1024f
            val sy = this.size.height / 1024f
            scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
                if (!transparent) {
                    drawRect(color = Color.Black, size = Size(1024f, 1024f))
                }
                if (layer != PathIconLayer.BASE && !transparent && solidFill == null) {
                    drawRect(
                        brush = Brush.radialGradient(
                            0.0f to Color(0x24FFD600),
                            0.55f to Color(0x0AFFAA00),
                            1.0f to Color.Transparent,
                            center = Offset(553f, 512f),
                            radius = 491f,
                        ),
                        size = Size(1024f, 1024f),
                    )
                }

                val glowAlpha = if (subtleGlow) 0.14f else 0.28f
                val showTop = layer == PathIconLayer.FULL || layer == PathIconLayer.BOLT
                val showMain = layer == PathIconLayer.FULL || layer == PathIconLayer.LETTER

                val topBrush = Brush.linearGradient(
                    colors = listOf(Color(0xFFFFE548), PathPalette.Yellow, Color(0xFFFFC700)),
                    start = Offset(360f, 62f),
                    end = Offset(762f, 302f),
                )
                val mainBrush = Brush.linearGradient(
                    colors = listOf(Color(0xFFFFE548), PathPalette.Yellow, Color(0xFFFFC400)),
                    start = Offset(280f, 320f),
                    end = Offset(780f, 918f),
                )

                if (solidFill == null) {
                    val glowColor = PathPalette.Yellow.copy(alpha = glowAlpha)
                    if (showTop) {
                        drawPath(topFinPath, color = glowColor, style = Stroke(width = 36f, join = StrokeJoin.Round))
                    }
                    if (showMain) {
                        drawPath(mainMarkPath, color = glowColor, style = Stroke(width = 36f, join = StrokeJoin.Round))
                    }
                }

                if (showTop) {
                    if (solidFill != null) drawPath(topFinPath, color = solidFill)
                    else drawPath(topFinPath, brush = topBrush)
                }
                if (showMain) {
                    if (solidFill != null) drawPath(mainMarkPath, color = solidFill)
                    else drawPath(mainMarkPath, brush = mainBrush)
                }
            }
        }
    }
}

@Composable
fun PathElectricArcs(
    modifier: Modifier = Modifier,
    surge: Boolean = false,
) {
    val reduced = PathThemeTokens.reducedMotion
    val infinite = rememberInfiniteTransition(label = "path_arcs")
    val pulseA by infinite.animateFloat(
        initialValue = 0.42f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(tween(1700, easing = LinearEasing), RepeatMode.Reverse),
        label = "arcA",
    )
    val pulseB by infinite.animateFloat(
        initialValue = 0.36f,
        targetValue = 0.94f,
        animationSpec = infiniteRepeatable(tween(2050, easing = LinearEasing), RepeatMode.Reverse),
        label = "arcB",
    )
    val pulseSparks by infinite.animateFloat(
        initialValue = 0.5f,
        targetValue = 1.0f,
        animationSpec = infiniteRepeatable(tween(1450, easing = LinearEasing), RepeatMode.Reverse),
        label = "sparks",
    )

    val arcPaths = remember {
        listOf(
            "M 754 78 L 792 44 L 784 68 L 832 34 L 822 58 L 866 28",
            "M 898 358 L 932 384 L 916 406 L 948 446 L 920 478 L 938 518 L 892 552",
            "M 278 898 L 244 934 L 254 912 L 204 958 L 214 938 L 166 980",
            "M 294 316 L 264 282 L 284 268 L 250 232",
            "M 192 612 L 154 634 L 166 654 L 122 686",
            "M 652 678 L 690 704 L 676 720 L 724 750",
        ).map { PathParser().parsePathString(it).toPath() }
    }
    val glints = remember {
        listOf(
            "M 832 6 Q 832 34 860 34 Q 832 34 832 62 Q 832 34 804 34 Q 832 34 832 6 Z",
            "M 948 420 Q 948 446 974 446 Q 948 446 948 472 Q 948 446 922 446 Q 948 446 948 420 Z",
            "M 206 926 Q 206 956 236 956 Q 206 956 206 986 Q 206 956 176 956 Q 206 956 206 926 Z",
            "M 264 264 Q 264 282 282 282 Q 264 282 264 300 Q 264 282 246 282 Q 264 282 264 264 Z",
        ).map { PathParser().parsePathString(it).toPath() }
    }
    val sparkPoints = remember {
        listOf(
            Offset(888f, 116f) to 5.5f,
            Offset(964f, 316f) to 4.5f,
            Offset(904f, 614f) to 5.0f,
            Offset(152f, 540f) to 4.5f,
            Offset(212f, 256f) to 4.0f,
            Offset(436f, 900f) to 5.0f,
            Offset(748f, 792f) to 4.5f,
            Offset(624f, 108f) to 4.5f,
        )
    }

    Canvas(modifier = modifier) {
        val sx = size.width / 1024f
        val sy = size.height / 1024f
        val alphaA = if (surge || reduced) 1f else pulseA
        val alphaB = if (surge || reduced) 1f else pulseB
        val alphaS = if (surge || reduced) 1f else pulseSparks

        scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
            arcPaths.forEachIndexed { idx, p ->
                val a = if (idx % 2 == 0) alphaA else alphaB
                drawPath(
                    p,
                    color = PathPalette.Yellow.copy(alpha = a),
                    style = Stroke(width = 6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawPath(
                    p,
                    color = Color(0xFFFFF5A3).copy(alpha = a),
                    style = Stroke(width = 2.6f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
                drawPath(
                    p,
                    color = Color.White.copy(alpha = a * 0.9f),
                    style = Stroke(width = 1.2f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }
            sparkPoints.forEach { (pt, r) ->
                drawCircle(PathPalette.Yellow.copy(alpha = alphaS), radius = r, center = pt)
                drawCircle(Color.White.copy(alpha = alphaS), radius = r * 0.45f, center = pt)
            }
            glints.forEachIndexed { idx, g ->
                val ga = if (idx % 2 == 0) alphaA else alphaB
                drawPath(g, color = if (idx % 2 == 0) Color.White.copy(alpha = ga) else Color(0xFFFFFBE0).copy(alpha = ga))
            }
        }
    }
}

@Composable
fun PathWordmark(
    modifier: Modifier = Modifier,
    fontSize: TextUnit = 28.sp,
    letterSpacing: TextUnit = 4.sp,
    color: Color = PathThemeTokens.colors.textPrimary,
) {
    Text(
        text = "PATH",
        modifier = modifier,
        fontFamily = ArchivoFontFamily,
        fontWeight = FontWeight.Black,
        fontSize = fontSize,
        letterSpacing = letterSpacing,
        color = color,
        maxLines = 1,
    )
}

@Composable
fun PathLockup(
    modifier: Modifier = Modifier,
    iconSize: Dp = 32.dp,
    fontSize: TextUnit = 16.sp,
    transparentIcon: Boolean = true,
) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        PathIcon(size = iconSize, transparent = transparentIcon, subtleGlow = true)
        PathWordmark(fontSize = fontSize, letterSpacing = 2.6.sp)
    }
}

// Exact center PATH Lock button from src/components/PathLockButton.tsx
@Composable
fun PathLockButton(
    selected: Boolean,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(
        modifier = modifier
            .offset(y = (-14).dp)
            .size(82.dp)
            .clip(CircleShape)
            .clickable(onClick = onClick)
            .testTag("nav_path_lock_button")
            .semantics { contentDescription = "PATH Lock" },
        contentAlignment = Alignment.Center,
    ) {
        // Thick glossy yellow U-shaped lower half-circle arc
        Canvas(modifier = Modifier.fillMaxSize()) {
            val sx = size.width / 100f
            val sy = size.height / 100f
            scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
                val glowAlpha = if (selected) 0.36f else 0.22f
                drawCircle(
                    brush = Brush.radialGradient(
                        colors = listOf(PathPalette.Yellow.copy(alpha = glowAlpha), Color.Transparent),
                        center = Offset(50f, 62f),
                        radius = 44f,
                    ),
                    radius = 44f,
                    center = Offset(50f, 62f),
                )
                val arcBrush = Brush.linearGradient(
                    colors = listOf(Color(0xFFFFE866), PathPalette.Yellow, Color(0xFFFFB800), Color(0xFFFFE866)),
                )
                drawArc(
                    brush = arcBrush,
                    startAngle = 4f,
                    sweepAngle = 172f,
                    useCenter = false,
                    topLeft = Offset(6.5f, 8.5f),
                    size = Size(87f, 87f),
                    style = Stroke(width = 6.2f, cap = StrokeCap.Round),
                )
                drawArc(
                    color = Color(0xCCFFFDE0),
                    startAngle = 6f,
                    sweepAngle = 168f,
                    useCenter = false,
                    topLeft = Offset(8.5f, 10.5f),
                    size = Size(83f, 83f),
                    style = Stroke(width = 1.5f, cap = StrokeCap.Round),
                )
            }
        }

        // Inner circular black button with visible gap from yellow U-arc
        Box(
            modifier = Modifier
                .size(56.dp)
                .clip(CircleShape)
                .background(if (selected) Color(0xFF111009) else Color(0xFF0A0A0A))
                .border(
                    width = 1.dp,
                    color = if (selected) PathPalette.Yellow.copy(alpha = 0.5f) else Color(0xFF222222),
                    shape = CircleShape,
                ),
            contentAlignment = Alignment.Center,
        ) {
            // Subtle yellow PATH P emblem behind padlock
            PathIcon(
                size = 38.dp,
                layer = PathIconLayer.LETTER,
                transparent = true,
                solidFill = PathPalette.Yellow.copy(alpha = 0.26f),
                contentDesc = "",
            )
            // Prominent foreground yellow padlock
            Canvas(modifier = Modifier.size(26.dp)) {
                val sx = size.width / 28f
                val sy = size.height / 28f
                scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
                    val lockBrush = Brush.verticalGradient(
                        colors = listOf(Color(0xFFFFE866), PathPalette.Yellow, Color(0xFFE6B800)),
                    )
                    val shackle = Path().apply {
                        moveTo(9.2f, 12.2f)
                        lineTo(9.2f, 8.8f)
                        cubicTo(9.2f, 6.0f, 11.35f, 3.8f, 14f, 3.8f)
                        cubicTo(16.65f, 3.8f, 18.8f, 6.0f, 18.8f, 8.8f)
                        lineTo(18.8f, 12.2f)
                    }
                    drawPath(
                        shackle,
                        brush = lockBrush,
                        style = Stroke(width = 2.55f, cap = StrokeCap.Round),
                    )
                    drawRoundRect(
                        brush = lockBrush,
                        topLeft = Offset(5.8f, 11.6f),
                        size = Size(16.4f, 12.6f),
                        cornerRadius = CornerRadius(3.4f, 3.4f),
                    )
                    drawCircle(color = Color(0xFF0A0A0A), radius = 1.55f, center = Offset(14f, 17.1f))
                    val keyhole = Path().apply {
                        moveTo(13.3f, 17.6f)
                        lineTo(13f, 20.6f)
                        lineTo(15f, 20.6f)
                        lineTo(14.7f, 17.6f)
                        close()
                    }
                    drawPath(keyhole, color = Color(0xFF0A0A0A))
                }
            }
        }
    }
}

// Exact 2D VOLT robot mascot from src/components/volt/VoltMascot.tsx
@Composable
fun VoltMascot(
    mood: VoltMood = VoltMood.IDLE,
    size: Dp = 44.dp,
    modifier: Modifier = Modifier,
    contentDesc: String = "VOLT robot mascot",
) {
    val reduced = PathThemeTokens.reducedMotion
    val isLight = PathThemeTokens.colors.isLight
    val infinite = rememberInfiniteTransition(label = "volt_mascot")
    val bob by infinite.animateFloat(
        initialValue = 0f,
        targetValue = when (mood) {
            VoltMood.CELEBRATING -> -5.5f
            VoltMood.EXCITED -> -4.2f
            VoltMood.GREETING -> -3.2f
            VoltMood.THINKING, VoltMood.RESPONDING -> -2f
            VoltMood.IDLE -> -2.2f
        },
        animationSpec = infiniteRepeatable(
            tween(if (mood == VoltMood.RESPONDING) 375 else 1500),
            RepeatMode.Reverse,
        ),
        label = "voltBob",
    )
    val blink by infinite.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(4200), RepeatMode.Restart),
        label = "voltBlink",
    )

    val antennaBolt = remember {
        PathParser().parsePathString("M42.8 4 L34.8 14.5 H39.6 L37.2 21.8 L45.6 10.8 H40.8 Z").toPath()
    }
    val chestBolt = remember {
        PathParser().parsePathString("M41 62.5 L37.7 66.4 H39.8 L39 69.5 L42.4 65.5 H40.3 Z").toPath()
    }

    Box(
        modifier = modifier
            .size(size)
            .semantics { contentDescription = contentDesc },
    ) {
        Canvas(modifier = Modifier.fillMaxSize()) {
            val sx = this.size.width / 80f
            val sy = this.size.height / 80f
            val dy = if (reduced) 0f else bob
            val isBlinking = !reduced && (blink in 0.45f..0.48f || blink in 0.93f..0.96f)

            scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) {
                translate(top = dy) {
                    // Sparks for excited / celebrating / thinking
                    if (mood == VoltMood.CELEBRATING) {
                        drawCircle(PathPalette.Yellow, 2.8f, Offset(14f, 18f))
                        drawCircle(Color.White, 2.4f, Offset(66f, 16f))
                        drawLine(PathPalette.Yellow, Offset(9f, 32f), Offset(13f, 30f), strokeWidth = 2.2f, cap = StrokeCap.Round)
                        drawLine(PathPalette.Yellow, Offset(71f, 29f), Offset(67f, 27f), strokeWidth = 2.2f, cap = StrokeCap.Round)
                    } else if (mood == VoltMood.EXCITED) {
                        drawCircle(PathPalette.Yellow, 2.2f, Offset(16f, 20f))
                        drawCircle(PathPalette.Yellow, 2.2f, Offset(64f, 20f))
                    } else if (mood == VoltMood.THINKING) {
                        drawCircle(PathPalette.Yellow, 2.2f, Offset(62f, 16f))
                        drawCircle(Color.White, 1.6f, Offset(68f, 10f))
                    }

                    // Antenna stem + lightning symbol
                    drawLine(
                        color = if (isLight) Color(0xFF18181B) else Color.White,
                        start = Offset(40f, 23f),
                        end = Offset(40f, 16f),
                        strokeWidth = 3f,
                        cap = StrokeCap.Round,
                    )
                    drawPath(antennaBolt, color = PathPalette.Yellow)
                    drawPath(antennaBolt, color = PathPalette.BgDark, style = Stroke(width = 1.6f, join = StrokeJoin.Round))

                    // Ear caps
                    drawRoundRect(PathPalette.Yellow, Offset(10.5f, 35f), Size(8f, 14f), CornerRadius(4f, 4f))
                    drawRoundRect(PathPalette.BgDark, Offset(10.5f, 35f), Size(8f, 14f), CornerRadius(4f, 4f), style = Stroke(2.4f))
                    drawRoundRect(PathPalette.Yellow, Offset(61.5f, 35f), Size(8f, 14f), CornerRadius(4f, 4f))
                    drawRoundRect(PathPalette.BgDark, Offset(61.5f, 35f), Size(8f, 14f), CornerRadius(4f, 4f), style = Stroke(2.4f))

                    // Optional waving arm for greeting / celebrating
                    if (mood == VoltMood.GREETING || mood == VoltMood.CELEBRATING) {
                        withTransform({ rotate(-28f, Offset(66f, 64f)) }) {
                            drawRoundRect(Color.White, Offset(64f, 52f), Size(8.5f, 16f), CornerRadius(4.25f, 4.25f))
                            drawRoundRect(PathPalette.BgDark, Offset(64f, 52f), Size(8.5f, 16f), CornerRadius(4.25f, 4.25f), style = Stroke(2.4f))
                        }
                        drawCircle(PathPalette.Yellow, 3.6f, Offset(71.5f, 51.5f))
                        drawCircle(PathPalette.BgDark, 3.6f, Offset(71.5f, 51.5f), style = Stroke(2f))
                    }

                    // Shoulders / torso + chest bolt
                    drawRoundRect(Color.White, Offset(23f, 58f), Size(34f, 16f), CornerRadius(8f, 8f))
                    drawRoundRect(PathPalette.BgDark, Offset(23f, 58f), Size(34f, 16f), CornerRadius(8f, 8f), style = Stroke(2.6f))
                    drawCircle(Color(0xFF0B0B0B), 5.2f, Offset(40f, 66f))
                    drawPath(chestBolt, color = PathPalette.Yellow)

                    // Rounded 2D robot head
                    drawRoundRect(Color.White, Offset(16f, 23f), Size(48f, 37f), CornerRadius(16f, 16f))
                    drawRoundRect(PathPalette.BgDark, Offset(16f, 23f), Size(48f, 37f), CornerRadius(16f, 16f), style = Stroke(2.8f))
                    drawRoundRect(Color(0xFFE5E5E5), Offset(32f, 26.5f), Size(16f, 2.8f), CornerRadius(1.4f, 1.4f))

                    // Obsidian visor
                    drawRoundRect(Color(0xFF0B0B0B), Offset(22f, 31.5f), Size(36f, 22f), CornerRadius(9.5f, 9.5f))

                    // Facial expressions
                    when (mood) {
                        VoltMood.THINKING -> {
                            drawCircle(PathPalette.Yellow, 3.1f, Offset(32.5f, 40.5f))
                            drawCircle(PathPalette.Yellow, 3.1f, Offset(48.5f, 40.5f))
                            val mouth = Path().apply {
                                moveTo(36f, 47.5f)
                                quadraticTo(40f, 46f, 44f, 47.5f)
                            }
                            drawPath(mouth, Color.White, style = Stroke(2.2f, cap = StrokeCap.Round))
                        }
                        VoltMood.EXCITED, VoltMood.CELEBRATING -> {
                            val leftEye = Path().apply {
                                moveTo(28.5f, 41.5f)
                                quadraticTo(32f, 36.2f, 35.5f, 41.5f)
                            }
                            val rightEye = Path().apply {
                                moveTo(44.5f, 41.5f)
                                quadraticTo(48f, 36.2f, 51.5f, 41.5f)
                            }
                            drawPath(leftEye, PathPalette.Yellow, style = Stroke(3f, cap = StrokeCap.Round))
                            drawPath(rightEye, PathPalette.Yellow, style = Stroke(3f, cap = StrokeCap.Round))
                            drawCircle(PathPalette.Yellow.copy(alpha = 0.6f), 1.9f, Offset(27.2f, 45.2f))
                            drawCircle(PathPalette.Yellow.copy(alpha = 0.6f), 1.9f, Offset(52.8f, 45.2f))
                            val smile = Path().apply {
                                moveTo(34.5f, 45.8f)
                                quadraticTo(40f, 50.8f, 45.5f, 45.8f)
                            }
                            drawPath(smile, Color.White, style = Stroke(2.4f, cap = StrokeCap.Round))
                        }
                        VoltMood.GREETING -> {
                            drawOval(PathPalette.Yellow, Offset(28.6f, 36.4f), Size(6.8f, 8.2f))
                            drawCircle(Color.White, 1.1f, Offset(33.1f, 39.2f))
                            drawOval(PathPalette.Yellow, Offset(44.6f, 36.4f), Size(6.8f, 8.2f))
                            drawCircle(Color.White, 1.1f, Offset(49.1f, 39.2f))
                            val smile = Path().apply {
                                moveTo(35.5f, 46.2f)
                                quadraticTo(40f, 49.8f, 44.5f, 46.2f)
                            }
                            drawPath(smile, Color.White, style = Stroke(2.3f, cap = StrokeCap.Round))
                        }
                        VoltMood.RESPONDING -> {
                            val eyeH = if (isBlinking) 1.2f else 7.4f
                            val eyeY = if (isBlinking) 39.9f else 36.8f
                            drawRoundRect(PathPalette.Yellow, Offset(28.6f, eyeY), Size(6.8f, eyeH), CornerRadius(3.2f, 3.2f))
                            drawRoundRect(PathPalette.Yellow, Offset(44.6f, eyeY), Size(6.8f, eyeH), CornerRadius(3.2f, 3.2f))
                            if (!isBlinking) {
                                drawCircle(Color.White, 1.1f, Offset(33f, 39f))
                                drawCircle(Color.White, 1.1f, Offset(49f, 39f))
                            }
                            drawRoundRect(Color.White, Offset(36f, 46.2f), Size(8f, 3.4f), CornerRadius(1.7f, 1.7f))
                        }
                        VoltMood.IDLE -> {
                            val eyeH = if (isBlinking) 1.2f else 7.2f
                            val eyeY = if (isBlinking) 40f else 37f
                            drawRoundRect(PathPalette.Yellow, Offset(28.8f, eyeY), Size(6.4f, eyeH), CornerRadius(3.2f, 3.2f))
                            drawRoundRect(PathPalette.Yellow, Offset(44.8f, eyeY), Size(6.4f, eyeH), CornerRadius(3.2f, 3.2f))
                            if (!isBlinking) {
                                drawCircle(Color.White, 1f, Offset(33f, 39.2f))
                                drawCircle(Color.White, 1f, Offset(49f, 39.2f))
                            }
                            val smile = Path().apply {
                                moveTo(36f, 46.6f)
                                quadraticTo(40f, 49.4f, 44f, 46.6f)
                            }
                            drawPath(smile, Color.White, style = Stroke(2.2f, cap = StrokeCap.Round))
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun PathBackButton(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    contentDesc: String = "Go back",
    label: String? = null,
) {
    val colors = PathThemeTokens.colors
    if (label != null) {
        Row(
            modifier = modifier
                .minimumInteractiveComponentSize()
                .clip(RoundedCornerShape(12.dp))
                .clickable(onClick = onClick)
                .padding(horizontal = 8.dp, vertical = 10.dp)
                .testTag("back_button"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                contentDescription = contentDesc,
                tint = colors.textMuted,
                modifier = Modifier.size(18.dp),
            )
            Text(text = label, color = colors.textMuted, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        }
    } else {
        IconButton(
            onClick = onClick,
            modifier = modifier.testTag("back_button"),
        ) {
            Icon(
                imageVector = Icons.AutoMirrored.Filled.ArrowBack,
                contentDescription = contentDesc,
                tint = colors.textMuted,
                modifier = Modifier.size(20.dp),
            )
        }
    }
}
