package com.dotcell.demo

import android.os.Handler
import android.os.Looper
import java.util.concurrent.CopyOnWriteArraySet

/** In-memory only. Keeps no notification history or screen-content database. */
object IncomingBus {
    data class Item(val source: String, val text: String)
    private val main = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArraySet<(Item) -> Unit>()

    fun subscribe(listener: (Item) -> Unit) { listeners.add(listener) }
    fun unsubscribe(listener: (Item) -> Unit) { listeners.remove(listener) }
    fun publish(source: String, text: String) {
        val normalized = text.trim().replace(Regex("[\\t ]+"), " ").take(400)
        if (normalized.isEmpty()) return
        main.post { listeners.forEach { it(Item(source, normalized)) } }
    }
}
