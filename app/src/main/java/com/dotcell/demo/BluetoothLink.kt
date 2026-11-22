package com.dotcell.demo

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket
import android.os.Handler
import android.os.Looper
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Classic Bluetooth SPP (HC-05 / HC-06), not BLE. */
object BluetoothLink {
    private val sppUuid = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val seq = AtomicInteger(0)
    private val acks = LinkedBlockingQueue<String>()
    @Volatile private var socket: BluetoothSocket? = null
    @Volatile var deviceName: String? = null
        private set

    val isConnected: Boolean get() = socket?.isConnected == true

    @SuppressLint("MissingPermission") // Caller verifies BLUETOOTH_CONNECT on API 31+.
    fun connect(device: BluetoothDevice, done: (Result<String>) -> Unit) {
        worker.execute {
            disconnectInternal()
            try {
                val candidate = device.createRfcommSocketToServiceRecord(sppUuid)
                candidate.connect()
                socket = candidate
                deviceName = device.name ?: device.address
                val active = candidate
                Thread({
                    try {
                        BufferedReader(InputStreamReader(active.inputStream, Charsets.US_ASCII)).use { reader ->
                            reader.forEachLine { line ->
                                if (line.startsWith("ACK,")) acks.offer(line)
                            }
                        }
                    } catch (_: Exception) { /* Socket closed or connection lost. */ }
                    if (socket === active) disconnectInternal()
                }, "dotcell-bt-reader").apply { isDaemon = true }.start()
                main.post { done(Result.success(deviceName ?: "Bluetooth")) }
            } catch (e: Exception) {
                disconnectInternal()
                main.post { done(Result.failure(e)) }
            }
        }
    }

    fun disconnect() { worker.execute { disconnectInternal() } }

    private fun disconnectInternal() {
        val old = socket
        socket = null
        deviceName = null
        acks.clear()
        try { old?.close() } catch (_: Exception) { }
    }

    /** ACK is emitted only after a firmware frame has been applied and settling delay elapsed. */
    fun send(cells: List<Int>, done: (Result<String>) -> Unit) {
        val bits = BrailleEngine.frameBits(cells)
        val id = seq.updateAndGet { (it + 1) % 10000 }
        worker.execute {
            try {
                val active = socket ?: error("먼저 블루투스를 연결하세요.")
                val frame = "F,$id,$bits\n".toByteArray(Charsets.US_ASCII)
                acks.clear()
                var ack: String? = null
                repeat(2) {
                    if (ack == null) {
                        active.outputStream.write(frame)
                        active.outputStream.flush()
                        // Ignore stale/other acknowledgements, with bounded wait.
                        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(2200)
                        while (System.nanoTime() < deadline && ack == null) {
                            val remaining = deadline - System.nanoTime()
                            val line = acks.poll(remaining.coerceAtLeast(1), TimeUnit.NANOSECONDS) ?: break
                            if (line.split(',').getOrNull(1) == id.toString()) ack = line
                        }
                    }
                }
                if (ack == null) error("ACK 시간 초과: Arduino 펌웨어/연결을 확인하세요.")
                main.post { done(Result.success(ack!!)) }
            } catch (e: Exception) {
                main.post { done(Result.failure(e)) }
            }
        }
    }
}
