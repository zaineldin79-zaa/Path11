package com.path.app.data.android

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.graphics.PathParser
import com.path.app.ui.components.PATH_MAIN_MARK_D
import com.path.app.ui.components.PATH_TOP_FIN_D

/**
 * Full-screen opaque blocking overlay rendered via TYPE_ACCESSIBILITY_OVERLAY.
 * Requires NO SYSTEM_ALERT_WINDOW permission.
 * Styled to match PATH's exact black background, yellow (#FFD600) accent,
 * PATH lightning/P vector mark, and yellow padlock symbol.
 */
class PathLockOverlayView(
    context: Context,
    private val onBackToPath: () -> Unit,
    private val onGoBack: () -> Unit,
    private val onLeaveApp: () -> Unit,
) : FrameLayout(context) {

    private val subtitleView: TextView
    private val platformBadgeView: TextView
    private val noticeView: TextView

    init {
        setBackgroundColor(Color.parseColor("#080808"))
        isClickable = true
        isFocusable = true
        isFocusableInTouchMode = true

        val container = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(28), dp(48), dp(28), dp(48))
        }

        val badgeRow = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            val bg = GradientDrawable().apply {
                setColor(Color.parseColor("#1A1604"))
                setStroke(dp(1), Color.parseColor("#4DFFD600"))
                cornerRadius = dp(999).toFloat()
            }
            background = bg
            setPadding(dp(14), dp(6), dp(14), dp(6))
        }
        platformBadgeView = TextView(context).apply {
            text = "PATH LOCK"
            setTextColor(Color.parseColor("#FFD600"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            typeface = Typeface.DEFAULT_BOLD
            letterSpacing = 0.08f
        }
        badgeRow.addView(platformBadgeView)

        val logoView = PathOverlayBrandMarkView(context).apply {
            contentDescription = "PATH logo and lock symbol"
            layoutParams = LinearLayout.LayoutParams(dp(148), dp(148)).apply {
                topMargin = dp(24)
                bottomMargin = dp(20)
            }
        }

        val titleView = TextView(context).apply {
            text = "Blocked by PATH LOCK"
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 26f)
            typeface = Typeface.create("sans-serif-black", Typeface.BOLD)
            gravity = Gravity.CENTER
        }

        val accentRule = View(context).apply {
            setBackgroundColor(Color.parseColor("#FFD600"))
            layoutParams = LinearLayout.LayoutParams(dp(56), dp(3)).apply {
                topMargin = dp(12)
                bottomMargin = dp(16)
            }
        }

        subtitleView = TextView(context).apply {
            text = "Distracting public content is paused.\nPrivate messages and your uploads remain available."
            setTextColor(Color.parseColor("#B5B5B5"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            gravity = Gravity.CENTER
            setLineSpacing(dp(4).toFloat(), 1.0f)
        }

        val backToPathBtn = Button(context).apply {
            text = "Back to PATH"
            isAllCaps = false
            setTextColor(Color.BLACK)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = dp(52)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#FFD600"))
                cornerRadius = dp(14).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(52),
            ).apply {
                topMargin = dp(32)
            }
            setOnClickListener { onBackToPath() }
        }

        val goBackBtn = Button(context).apply {
            text = "Go Back"
            isAllCaps = false
            setTextColor(Color.parseColor("#FFD600"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = dp(48)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#141414"))
                setStroke(dp(1), Color.parseColor("#FFD600"))
                cornerRadius = dp(14).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(48),
            ).apply {
                topMargin = dp(12)
            }
            setOnClickListener { onGoBack() }
        }

        noticeView = TextView(context).apply {
            visibility = View.GONE
            setTextColor(Color.parseColor("#FFD600"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#1A1604"))
                setStroke(dp(1), Color.parseColor("#4DFFD600"))
                cornerRadius = dp(12).toFloat()
            }
            setPadding(dp(14), dp(10), dp(14), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(14)
            }
        }

        val leaveAppBtn = Button(context).apply {
            text = "Leave App"
            isAllCaps = false
            setTextColor(Color.parseColor("#D4D4D4"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14.5f)
            typeface = Typeface.DEFAULT_BOLD
            minHeight = dp(48)
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#111111"))
                setStroke(dp(1), Color.parseColor("#333333"))
                cornerRadius = dp(14).toFloat()
            }
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                dp(48),
            ).apply {
                topMargin = dp(10)
            }
            setOnClickListener { onLeaveApp() }
        }

        val noteView = TextView(context).apply {
            text = "Processed privately on your device. No message content is read or stored."
            setTextColor(Color.parseColor("#6E6E6E"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT,
                LinearLayout.LayoutParams.WRAP_CONTENT,
            ).apply {
                topMargin = dp(20)
            }
        }

        container.addView(badgeRow)
        container.addView(logoView)
        container.addView(titleView)
        container.addView(accentRule)
        container.addView(subtitleView)
        container.addView(noticeView)
        container.addView(backToPathBtn)
        container.addView(goBackBtn)
        container.addView(leaveAppBtn)
        container.addView(noteView)

        val params = LayoutParams(
            LayoutParams.MATCH_PARENT,
            LayoutParams.WRAP_CONTENT,
            Gravity.CENTER,
        )
        addView(container, params)
    }

    fun showNavigationNotice(message: String?) {
        if (message.isNullOrBlank()) {
            noticeView.visibility = View.GONE
            noticeView.text = ""
        } else {
            noticeView.text = message
            noticeView.visibility = View.VISIBLE
        }
    }

    fun updateReason(platformName: String?, category: String?) {
        val cleanCategory = when (category) {
            "reels" -> "Reels"
            "shorts" -> "Shorts"
            "spotlight" -> "Spotlight"
            "for_you_feed" -> "For You feed"
            "following_feed" -> "Following feed"
            else -> "Short-video feed"
        }
        val label = if (!platformName.isNullOrBlank()) "$platformName · $cleanCategory" else "PATH LOCK"
        platformBadgeView.text = label.uppercase()
        val detail = if (!platformName.isNullOrBlank()) {
            "$platformName $cleanCategory is paused during your focus session.\nNormal feeds, private messages, and uploads remain available."
        } else {
            "Short-form video feeds are paused.\nNormal feeds, private messages, and uploads remain available."
        }
        subtitleView.text = detail
    }

    override fun onTouchEvent(event: MotionEvent?): Boolean {
        // Fully intercept touches so underlying blocked feeds cannot be scrolled or clicked.
        return true
    }

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            context.resources.displayMetrics,
        ).toInt()
}

/**
 * Draws PATH's exact P/lightning vector mark (from PathVectors.kt) paired with a yellow lock badge.
 */
private class PathOverlayBrandMarkView(context: Context) : View(context) {
    private val topFinPath: Path = PathParser.createPathFromPathData(PATH_TOP_FIN_D) ?: Path()
    private val mainMarkPath: Path = PathParser.createPathFromPathData(PATH_MAIN_MARK_D) ?: Path()

    private val circleFillPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#121212")
        style = Paint.Style.FILL
    }
    private val circleStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#FFD600")
        style = Paint.Style.STROKE
        strokeWidth = 6f
    }
    private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#33FFD600")
        style = Paint.Style.STROKE
        strokeJoin = Paint.Join.ROUND
        strokeWidth = 34f
    }
    private val logoPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.FILL
    }
    private val lockBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#FFD600")
        style = Paint.Style.FILL
    }
    private val lockBgStrokePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#080808")
        style = Paint.Style.STROKE
    }
    private val lockSymbolPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#080808")
        style = Paint.Style.FILL
    }
    private val lockShacklePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.parseColor("#080808")
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val w = width.toFloat()
        val h = height.toFloat()
        val size = minOf(w, h)
        val cx = w / 2f
        val cy = h / 2f
        val radius = size * 0.44f

        circleStrokePaint.strokeWidth = size * 0.022f
        canvas.drawCircle(cx, cy, radius, circleFillPaint)
        canvas.drawCircle(cx, cy, radius, circleStrokePaint)

        // Exact PATH P/lightning logo scaled inside the shield circle
        val logoSize = size * 0.64f
        val sx = logoSize / 1024f
        val sy = logoSize / 1024f
        val left = cx - logoSize / 2f
        val top = cy - logoSize / 2f - size * 0.02f

        canvas.save()
        canvas.translate(left, top)
        canvas.scale(sx, sy)

        logoPaint.shader = LinearGradient(
            280f, 62f, 780f, 918f,
            intArrayOf(
                Color.parseColor("#FFE548"),
                Color.parseColor("#FFD600"),
                Color.parseColor("#FFC400"),
            ),
            null,
            Shader.TileMode.CLAMP,
        )
        canvas.drawPath(topFinPath, glowPaint)
        canvas.drawPath(mainMarkPath, glowPaint)
        canvas.drawPath(topFinPath, logoPaint)
        canvas.drawPath(mainMarkPath, logoPaint)
        canvas.restore()

        // Yellow padlock badge at bottom-right corner
        val lockR = size * 0.165f
        val lx = cx + radius * 0.66f
        val ly = cy + radius * 0.66f
        lockBgStrokePaint.strokeWidth = size * 0.024f
        canvas.drawCircle(lx, ly, lockR, lockBgPaint)
        canvas.drawCircle(lx, ly, lockR, lockBgStrokePaint)

        // Shackle
        val shackleW = lockR * 0.56f
        val shackleTop = ly - lockR * 0.56f
        val bodyTop = ly - lockR * 0.06f
        lockShacklePaint.strokeWidth = lockR * 0.18f
        val shacklePath = Path().apply {
            moveTo(lx - shackleW / 2f, bodyTop)
            lineTo(lx - shackleW / 2f, shackleTop + shackleW / 2f)
            arcTo(
                RectF(lx - shackleW / 2f, shackleTop, lx + shackleW / 2f, shackleTop + shackleW),
                180f, 180f, false,
            )
            lineTo(lx + shackleW / 2f, bodyTop)
        }
        canvas.drawPath(shacklePath, lockShacklePaint)

        // Lock body
        val bodyHalfW = lockR * 0.48f
        val bodyH = lockR * 0.62f
        val bodyRect = RectF(lx - bodyHalfW, bodyTop, lx + bodyHalfW, bodyTop + bodyH)
        canvas.drawRoundRect(bodyRect, lockR * 0.14f, lockR * 0.14f, lockSymbolPaint)

        // Yellow keyhole inside lock body
        val holePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.parseColor("#FFD600")
            style = Paint.Style.FILL
        }
        canvas.drawCircle(lx, bodyTop + bodyH * 0.44f, lockR * 0.11f, holePaint)
        canvas.drawRect(
            lx - lockR * 0.055f,
            bodyTop + bodyH * 0.46f,
            lx + lockR * 0.055f,
            bodyTop + bodyH * 0.78f,
            holePaint,
        )
    }
}
