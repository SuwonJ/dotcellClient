# DotCell Demo — Android Material Components + Arduino 12-servo display

A small, native Android **Kotlin + XML + Material Components** demonstration app for a 4-cell mechanical braille display driven by **12 servos**. This is a demonstrator, **not** an assistive device certified for daily braille reading.

## Implemented

- **Four-cell visual preview** (6 dots per cell), with previous/next frame, Unicode Braille preview and manual send.
- **Text input → demo braille encoding → 24-bit frame:** ASCII basic letter/number marks, direct Unicode braille, and **approximate Korean syllable decomposition**.
- **Korean OCR** from an image selected through Android's file/photo chooser, using the on-device ML Kit Korean Text Recognition model.
- **External input:** `NotificationListenerService` forwards new notification text; `AccessibilityService` forwards the currently focused node's accessible text (not a full-screen reader).
- **Classic Bluetooth SPP** (typical HC-05 / HC-06) with paired-device selection, ACK verification and one retry on missing ACK.
- **Matching Arduino firmware** using PCA9685 + `SoftwareSerial(A2, A3)` for independent 12-motor control and change-only updates. On a Nano, connect Bluetooth module **TX → A2 (Arduino RX)** and **RX ← A3 (Arduino TX)**; provide appropriate logic-level shifting if the module RX pin is not 5V-tolerant. **No Hall sensor or position feedback:** the firmware caches only commanded servo states and sends all 12 positions on the first frame after boot.

## Import and build

1. Open this directory as a project in Android Studio with **JDK 17**, Android SDK **API 36**, and Gradle **8.13** (Android Gradle Plugin 8.13.2).
2. This archive deliberately does not contain a downloaded Gradle distribution or the binary Gradle wrapper JAR. If needed, run `gradle wrapper --gradle-version 8.13` once from a locally installed Gradle, then `./gradlew assembleDebug`.
3. Install the generated file `app/build/outputs/apk/debug/app-debug.apk` with `adb install -r`.
4. Flash `arduino/DotCellFrameReceiver.ino` after **calibrating all servo positions** against your mechanical drum and verifying a dedicated stable 5 V servo supply with common ground. Requires Adafruit PWM Servo Driver and LiquidCrystal_I2C libraries. Existing LCD address: 0x3F, PCA9685 address: 0x40.
5. Pair your HC-05/HC-06 in Android Bluetooth settings, then open DotCell, refresh paired devices and tap **연결**.
6. Use **점자 변환** and **출력**. Navigate using 이전 / 다음; when connected, navigating also transmits the selected page.
7. To test external sources, open the app's settings buttons and enable DotCell in the respective Android settings screen, then return to the app. By default incoming text is previewed only. Switch **수신 시 ... 자동 출력** on to transmit the first frame automatically.

> **BLUETOOTH MODULE ASSUMPTION:** This is **RFCOMM SPP (classic Bluetooth)**. If the installed module is BLE-only (e.g. HM-10), the app's Bluetooth transport must be replaced with BLE GATT. The original `SoftwareSerial` sketch does not reveal the module model.

## Frame protocol

Host → Arduino, ASCII newline-terminated:

```text
F,17,100000110000100100000000\n
```

- `F` = frame; `17` = sequence ID (0–9999).
- Exactly 24 `0`/`1` bits. The first 6 bits are braille cell 1, **in dot-number order 1,2,3,4,5,6**, followed by cell 2, 3 and 4.
- Each cell uses three adjacent motors: `(dot1,dot4)`, `(dot2,dot5)`, `(dot3,dot6)`.
- For each servo, pair states map to the **existing sketch's** endpoints: `00 → 560`, `01 → 247`, `10 → 403`, `11 → 90` (PCA9685 pulse tick values).
- On successful processing and the 450 ms settling delay, Arduino returns `ACK,17,<changed-motor-count>\n` (e.g. `ACK,17,4`). The count is **commanded changes**, not measured shaft movement.
- Invalid input produces `ERR,...`; the Android client currently awaits `ACK` (and reports timeout on other responses).

**Important:** The physical mapping and endpoint directions are *assumptions* inherited from the supplied original Arduino code. The source doesn't establish the drum's actual dot orientation, so verify these before commanding all motors. Do not power 12 servos from the Arduino Nano's 5 V pin.

## Korean translation: intentionally limited

`BrailleEngine.kt` implements a **structural demonstration**, NOT compliant Korean braille translation. It decomposes a Hangul syllable into initial, medial and final jamo patterns based on the National Institute of Korean Language's basic correspondence tables, but **does not implement mandatory abbreviations/contractions, some position-sensitive separators, or full foreign-language/punctuation rules**. Treat any Korean output as a test pattern rather than official text. The UI explicitly marks this limitation. Unsupported symbols are displayed as a filled 6-dot cell (`⠿`) and counted.

Reference: https://www.korean.go.kr/front/page/pageView.do?page_id=P000302

For compliant output, replace the `BrailleEngine` front end with a fully validated 2024-Korean-braille-rule-compatible translation engine, and add corpus comparison tests.

## Data and lifecycle limitations

- Notifications and accessibility focus text are **not uploaded to a server** or stored. The event bus updates the screen while it is visible. If automatic output is enabled, a listener service can still send the first 4-cell frame **while the process and its Bluetooth socket remain alive**, even if another app is in the foreground. An always-connected foreground service is **not implemented**; Android may terminate this process and its socket.
- OCR runs locally with a bundled ML Kit model, but its dependency must be downloaded by Gradle at build time.
- No OCR camera capture screen: choose a saved image or share it to the file/photo picker.
- Accessibility data access is limited to focused nodes and requires Android's explicit service enablement; `adb install` does not grant it.
- Bluetooth ACK confirms Arduino processed the command; there is **no hardware position feedback**.
- Incoming external text is sent only after the user opts in to automatic output. It transmits the **first frame only**; the rest can be navigated when returning to the app.
- `change-only` means firmware skips repeated servo PWM assignments. It does not prove reduced electrical current without external measurement.

## Project layout

```text
app/src/main/java/com/dotcell/demo/
  MainActivity.kt             Material UI + page navigation + OCR + connectivity
  BrailleEngine.kt            test-only translation and 4-cell frames
  BraillePreviewView.kt       custom vector/canvas preview
  BluetoothLink.kt            SPP connection and ACK transport
  DotNotificationService.kt   notification input
  DotAccessibilityService.kt  focus input
  IncomingBus.kt              in-memory UI event routing
  DemoRouter.kt               opt-in background listener-to-Bluetooth routing
arduino/DotCellFrameReceiver.ino
```

## Validation performed in this environment

Pure `BrailleEngine.kt` compiled with `kotlinc` and passed a JVM smoke test in `test/BrailleEngineTest.kt`. **No Android SDK or Gradle distribution was available in this environment**, so an actual APK build or hardware integration test has **not** been performed. The Android/Arduino source is supplied for direct build and on-device validation.
