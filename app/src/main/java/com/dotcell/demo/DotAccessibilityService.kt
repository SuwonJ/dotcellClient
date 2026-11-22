package com.dotcell.demo

import android.accessibilityservice.AccessibilityService
import android.view.accessibility.AccessibilityEvent

/** Reads only the currently focused UI node; never traverses the full screen. */
class DotAccessibilityService : AccessibilityService() {
    private var lastText = ""
    private var lastTime = 0L

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        event ?: return
        if (event.packageName?.toString() == packageName) return
        if (event.eventType != AccessibilityEvent.TYPE_VIEW_ACCESSIBILITY_FOCUSED &&
            event.eventType != AccessibilityEvent.TYPE_VIEW_FOCUSED) return
        val node = event.source ?: return
        if (node.isPassword || !node.isVisibleToUser) return
        val text = node.contentDescription?.toString()?.takeIf { it.isNotBlank() }
            ?: node.text?.toString()?.takeIf { it.isNotBlank() }
            ?: event.text.joinToString(" ")
        if (text.isBlank()) return
        val now = android.os.SystemClock.elapsedRealtime()
        if (text == lastText && now - lastTime < 1000) return
        lastText = text
        lastTime = now
        DemoRouter.onIncoming(this, "화면 · ${event.packageName}", text)
    }

    override fun onInterrupt() = Unit
}
