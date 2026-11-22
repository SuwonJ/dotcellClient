package com.dotcell.demo

import android.content.Context

/**
 * Routes incoming data while the app process (and its Bluetooth socket) is alive.
 * A foreground service would be required for dependable long-running connections.
 */
object DemoRouter {
    private const val PREFS = "dotcell_prefs"
    private const val AUTO_OUTPUT = "auto_output"

    fun isAutoOutputEnabled(context: Context): Boolean =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(AUTO_OUTPUT, false)

    fun setAutoOutputEnabled(context: Context, value: Boolean) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(AUTO_OUTPUT, value).apply()
    }

    fun onIncoming(context: Context, source: String, text: String) {
        IncomingBus.publish(source, text)
        if (isAutoOutputEnabled(context) && BluetoothLink.isConnected) {
            val firstPage = BrailleEngine.translate(text.take(400)).pages.first()
            BluetoothLink.send(firstPage) { /* UI need not be visible to send the first page. */ }
        }
    }
}
