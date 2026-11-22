package com.dotcell.demo

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.util.AttributeSet
import android.view.View
import kotlin.math.min

/** Canvas preview; drawn dot order is: 1/4, 2/5, 3/6. */
class BraillePreviewView @JvmOverloads constructor(
    context: Context, attrs: AttributeSet? = null
) : View(context, attrs) {
    var cells: List<Int> = listOf(0, 0, 0, 0)
        set(value) {
            field = value.take(4) + List((4 - value.size).coerceAtLeast(0)) { 0 }
            contentDescription = "점자: " + BrailleEngine.asUnicode(field)
            invalidate()
        }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val bg = Color.rgb(240, 246, 250)
    private val inactive = Color.rgb(205, 218, 225)
    private val active = Color.rgb(37, 91, 114)

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val cellGap = 9f * resources.displayMetrics.density
        val outer = 10f * resources.displayMetrics.density
        val w = (width - outer * 2 - cellGap * 3) / 4f
        val h = height - outer * 2
        val r = min(w * .115f, h * .095f)
        for (cell in 0..3) {
            val left = outer + cell * (w + cellGap)
            paint.color = bg
            canvas.drawRoundRect(RectF(left, outer, left + w, outer + h), 16f, 16f, paint)
            for (dot in 0..5) {
                val column = dot / 3
                val row = dot % 3
                val cx = left + w * (if (column == 0) .32f else .68f)
                val cy = outer + h * (.24f + row * .26f)
                paint.color = if (cells[cell] and (1 shl dot) != 0) active else inactive
                canvas.drawCircle(cx, cy, r, paint)
            }
        }
    }
}
