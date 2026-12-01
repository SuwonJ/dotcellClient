package com.dotcell.demo

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothSocket
import android.os.Handler
import android.os.Looper
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** Classic Bluetooth SPP (HC-05 / HC-06), not BLE. */
object BluetoothLink {
    const val MAX_DOCUMENT_CELLS = 512
    private const val DOCUMENT_CHUNK_CELLS = 16
    private const val RESPONSE_TIMEOUT_MS = 2200L

    private val sppUuid = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
    private val worker = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())
    private val seq = AtomicInteger(0)
    private val responses = LinkedBlockingQueue<String>()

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
                                val clean = line.trim()
                                if (clean.isNotEmpty()) responses.offer(clean)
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
        responses.clear()
        try { old?.close() } catch (_: Exception) { }
    }

    private fun nextId(): Int = seq.updateAndGet { (it + 1) % 10000 }

    /**
     * Sends one command and waits for its matching ACK. The firmware makes B/D/E commands
     * idempotent, so one retransmission is safe if an ACK is lost.
     */
    private fun exchange(
        active: BluetoothSocket,
        command: String,
        id: Int,
        accept: (List<String>) -> Boolean
    ): String {
        var lastError: String? = null
        repeat(2) {
            active.outputStream.write((command + "\n").toByteArray(Charsets.US_ASCII))
            active.outputStream.flush()

            val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(RESPONSE_TIMEOUT_MS)
            while (System.nanoTime() < deadline) {
                val remaining = deadline - System.nanoTime()
                val line = responses.poll(remaining.coerceAtLeast(1), TimeUnit.NANOSECONDS) ?: break
                val parts = line.split(',')

                if (parts.firstOrNull() == "ERR") {
                    val errorId = parts.getOrNull(1)?.toIntOrNull()
                    if (errorId == null || errorId == id) {
                        lastError = line
                        break
                    }
                }
                if (parts.firstOrNull() == "ACK" && parts.getOrNull(1) == id.toString() && accept(parts)) {
                    return line
                }
                // PAGE/PONG/ACK for another transaction is intentionally ignored here.
            }
        }
        error(lastError ?: "ACK 시간 초과: Arduino 펌웨어/연결을 확인하세요.")
    }

    /** Legacy/manual 4-cell frame. Kept for bench testing and backwards compatibility. */
    fun send(cells: List<Int>, done: (Result<String>) -> Unit) {
        val bits = BrailleEngine.frameBits(cells)
        val id = nextId()
        worker.execute {
            try {
                val active = socket ?: error("먼저 블루투스를 연결하세요.")
                responses.clear()
                val ack = exchange(active, "F,$id,$bits", id) { parts ->
                    parts.size >= 3 && parts[2].toIntOrNull() != null
                }
                main.post { done(Result.success(ack)) }
            } catch (e: Exception) {
                main.post { done(Result.failure(e)) }
            }
        }
    }

    /**
     * Uploads the complete translated braille document once. Arduino stores it locally and
     * handles physical page advancement from its IR sensor, four cells at a time.
     *
     * Protocol:
     *   B,<id>,<cell-count>
     *   D,<id>,<offset>,<hex cell bytes>   (16 cells per chunk)
     *   E,<id>
     */
    fun sendDocument(cells: List<Int>, done: (Result<String>) -> Unit) {
        val payload = cells.toList()
        val id = nextId()
        worker.execute {
            try {
                require(payload.size <= MAX_DOCUMENT_CELLS) {
                    "문서가 ${payload.size}셀입니다. 현재 프로토타입 한도는 ${MAX_DOCUMENT_CELLS}셀입니다."
                }
                require(payload.all { it in 0..0x3F }) { "잘못된 6점 점자 셀 값이 있습니다." }

                val active = socket ?: error("먼저 블루투스를 연결하세요.")
                responses.clear()

                exchange(active, "B,$id,${payload.size}", id) { parts ->
                    parts.getOrNull(2) == "B"
                }

                payload.chunked(DOCUMENT_CHUNK_CELLS).forEachIndexed { chunkIndex, chunk ->
                    val offset = chunkIndex * DOCUMENT_CHUNK_CELLS
                    val hex = chunk.joinToString("") {
                        String.format(Locale.US, "%02X", it and 0x3F)
                    }
                    exchange(active, "D,$id,$offset,$hex", id) { parts ->
                        parts.getOrNull(2) == "D" && parts.getOrNull(3)?.toIntOrNull() != null
                    }
                }

                val ack = exchange(active, "E,$id", id) { parts ->
                    parts.getOrNull(2) == "E"
                }
                main.post { done(Result.success(ack)) }
            } catch (e: Exception) {
                main.post { done(Result.failure(e)) }
            }
        }
    }
}
