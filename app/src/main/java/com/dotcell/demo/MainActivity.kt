package com.dotcell.demo

import android.Manifest
import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.widget.ArrayAdapter
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.google.android.material.button.MaterialButton
import com.google.android.material.materialswitch.MaterialSwitch
import com.google.android.material.textfield.MaterialAutoCompleteTextView
import com.google.android.material.textfield.TextInputEditText
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.korean.KoreanTextRecognizerOptions

class MainActivity : AppCompatActivity() {
    private lateinit var deviceDropdown: MaterialAutoCompleteTextView
    private lateinit var connectionStatus: TextView
    private lateinit var transportStatus: TextView
    private lateinit var sourceStatus: TextView
    private lateinit var pageCounter: TextView
    private lateinit var brailleUnicode: TextView
    private lateinit var translationNotice: TextView
    private lateinit var preview: BraillePreviewView
    private lateinit var textInput: TextInputEditText
    private lateinit var autoOutput: MaterialSwitch
    private lateinit var prevButton: MaterialButton
    private lateinit var nextButton: MaterialButton
    private lateinit var connectButton: MaterialButton

    private var devices = listOf<BluetoothDevice>()
    private var selectedDevice: BluetoothDevice? = null
    private var pages = listOf(listOf(0, 0, 0, 0))
    private var page = 0
    private var pendingBtAction: (() -> Unit)? = null
    private val recognizer = TextRecognition.getClient(KoreanTextRecognizerOptions.Builder().build())

    private val requestBluetooth = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { granted ->
        val action = pendingBtAction
        pendingBtAction = null
        if (granted) action?.invoke() else toast("블루투스 연결 권한이 필요합니다.")
    }

    private val selectImage = registerForActivityResult(ActivityResultContracts.GetContent()) { uri ->
        if (uri != null) {
            transportStatus.text = "이미지에서 한국어 텍스트 인식 중…"
            try {
                recognizer.process(InputImage.fromFilePath(this, uri))
                    .addOnSuccessListener { result ->
                        val output = result.text.trim()
                        if (output.isBlank()) {
                            transportStatus.text = "OCR: 인식된 텍스트가 없습니다."
                        } else {
                            sourceStatus.text = "마지막 입력: 이미지 OCR"
                            textInput.setText(output)
                            convertText(output, shouldSend = false)
                            transportStatus.text = "OCR 완료 · ${output.length}자 · 출력 버튼을 누르세요."
                        }
                    }
                    .addOnFailureListener { e -> transportStatus.text = "OCR 오류: ${e.message}" }
            } catch (e: Exception) {
                transportStatus.text = "이미지를 읽을 수 없음: ${e.message}"
            }
        }
    }

    private val receiveListener: (IncomingBus.Item) -> Unit = { item ->
        sourceStatus.text = "마지막 외부 입력: ${item.source}"
        textInput.setText(item.text)
        convertText(item.text, shouldSend = false) // DemoRouter handles auto output even outside this screen.
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        deviceDropdown = findViewById(R.id.deviceDropdown)
        connectionStatus = findViewById(R.id.connectionStatus)
        transportStatus = findViewById(R.id.transportStatus)
        sourceStatus = findViewById(R.id.sourceStatus)
        pageCounter = findViewById(R.id.pageCounter)
        brailleUnicode = findViewById(R.id.brailleUnicode)
        translationNotice = findViewById(R.id.translationNotice)
        preview = findViewById(R.id.braillePreview)
        textInput = findViewById(R.id.textInput)
        autoOutput = findViewById(R.id.autoOutputSwitch)
        prevButton = findViewById(R.id.prevButton)
        nextButton = findViewById(R.id.nextButton)
        connectButton = findViewById(R.id.connectButton)

        findViewById<MaterialButton>(R.id.refreshDevices).setOnClickListener {
            withBluetoothPermission { refreshDevices() }
        }
        connectButton.setOnClickListener {
            withBluetoothPermission { connectOrDisconnect() }
        }
        deviceDropdown.setOnItemClickListener { _, _, index, _ ->
            selectedDevice = devices.getOrNull(index)
        }
        findViewById<MaterialButton>(R.id.convertButton).setOnClickListener {
            sourceStatus.text = "마지막 입력: 직접 입력"
            convertText(textInput.text.toString(), shouldSend = false)
        }
        findViewById<MaterialButton>(R.id.ocrButton).setOnClickListener { selectImage.launch("image/*") }
        findViewById<MaterialButton>(R.id.sendButton).setOnClickListener { sendCurrentPage() }
        prevButton.setOnClickListener { if (page > 0) { page--; updatePreview(); if (BluetoothLink.isConnected) sendCurrentPage() } }
        nextButton.setOnClickListener { if (page < pages.lastIndex) { page++; updatePreview(); if (BluetoothLink.isConnected) sendCurrentPage() } }
        findViewById<MaterialButton>(R.id.notificationSettings).setOnClickListener {
            startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
        }
        findViewById<MaterialButton>(R.id.accessibilitySettings).setOnClickListener {
            startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
        }
        autoOutput.isChecked = DemoRouter.isAutoOutputEnabled(this)
        autoOutput.setOnCheckedChangeListener { _, checked -> DemoRouter.setAutoOutputEnabled(this, checked) }
        convertText(textInput.text.toString(), shouldSend = false)
        updateConnection()
        if (hasBtPermission()) refreshDevices()
    }

    override fun onStart() {
        super.onStart()
        IncomingBus.subscribe(receiveListener)
    }
    override fun onStop() {
        IncomingBus.unsubscribe(receiveListener)
        super.onStop()
    }
    override fun onDestroy() {
        recognizer.close()
        super.onDestroy()
    }

    private fun hasBtPermission(): Boolean = Build.VERSION.SDK_INT < 31 ||
        ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_CONNECT) ==
        PackageManager.PERMISSION_GRANTED

    private fun withBluetoothPermission(action: () -> Unit) {
        if (hasBtPermission()) action() else {
            pendingBtAction = action
            requestBluetooth.launch(Manifest.permission.BLUETOOTH_CONNECT)
        }
    }

    @SuppressLint("MissingPermission")
    private fun refreshDevices() {
        val adapter = getSystemService(BluetoothManager::class.java)?.adapter
        if (adapter == null) {
            connectionStatus.text = "이 스마트폰은 블루투스를 지원하지 않습니다."
            return
        }
        if (!adapter.isEnabled) {
            connectionStatus.text = "설정에서 블루투스를 켜고 장치를 먼저 페어링하세요."
            return
        }
        devices = adapter.bondedDevices.sortedBy { it.name ?: it.address }
        val items = devices.map { "${it.name ?: "이름 없음"} (${it.address})" }
        deviceDropdown.setAdapter(ArrayAdapter(this, android.R.layout.simple_list_item_1, items))
        if (devices.isNotEmpty()) {
            selectedDevice = devices.first()
            deviceDropdown.setText(items.first(), false)
        } else {
            selectedDevice = null
            deviceDropdown.setText("", false)
            connectionStatus.text = "먼저 Android Bluetooth 설정에서 HC-05/HC-06을 페어링하세요."
        }
    }

    private fun connectOrDisconnect() {
        if (BluetoothLink.isConnected) {
            BluetoothLink.disconnect()
            connectionStatus.text = "연결 종료 요청"
            connectButton.text = "연결"
            return
        }
        val device = selectedDevice ?: run { toast("페어링된 장치를 선택하세요."); return }
        connectButton.isEnabled = false
        connectionStatus.text = "연결 중…"
        BluetoothLink.connect(device) { result ->
            connectButton.isEnabled = true
            result.onSuccess { name -> connectionStatus.text = "연결됨 · $name" }
                .onFailure { e -> connectionStatus.text = "연결 실패 · ${e.message}" }
            updateConnection(preserveStatus = true)
        }
    }

    private fun updateConnection(preserveStatus: Boolean = false) {
        connectButton.text = if (BluetoothLink.isConnected) "연결 해제" else "연결"
        if (!preserveStatus) connectionStatus.text = if (BluetoothLink.isConnected)
            "연결됨 · ${BluetoothLink.deviceName}" else "연결되지 않음 · 미리보기는 사용 가능"
    }

    private fun convertText(text: String, shouldSend: Boolean) {
        val translated = BrailleEngine.translate(text)
        pages = translated.pages
        page = 0
        translationNotice.text = buildString {
            append("한글은 자모 분해 기반 데모 점역(약자·문맥 규칙 미적용). ")
            if (translated.korean) append("한글 ${translated.cells.size}셀. ")
            if (translated.unsupported > 0) append("미지원 문자 ${translated.unsupported}개는 ⠿로 표시. ")
            if (text.length > 1200) append("입력 1200자까지만 처리.")
        }
        updatePreview()
        if (shouldSend && BluetoothLink.isConnected) sendCurrentPage()
    }

    private fun updatePreview() {
        val cells = pages[page]
        preview.cells = cells
        brailleUnicode.text = BrailleEngine.asUnicode(cells)
        pageCounter.text = "${page + 1} / ${pages.size}"
        prevButton.isEnabled = page > 0
        nextButton.isEnabled = page < pages.lastIndex
    }

    private fun sendCurrentPage() {
        val cells = pages[page].toList()
        transportStatus.text = "출력 중… ${page + 1}/${pages.size}"
        BluetoothLink.send(cells) { result ->
            result.onSuccess { ack ->
                val changed = ack.split(',').getOrNull(2) ?: "?"
                transportStatus.text = "출력 확인 · 변경 모터 $changed / 12 · $ack"
            }.onFailure { e ->
                transportStatus.text = "출력 실패 · ${e.message}"
                updateConnection(preserveStatus = true)
            }
        }
    }

    private fun toast(text: String) = Toast.makeText(this, text, Toast.LENGTH_SHORT).show()
}
