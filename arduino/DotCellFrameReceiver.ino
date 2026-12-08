// DotCell 4-cell / 12-servo Bluetooth document receiver.
// PCA9685 @ 0x40, LCD 16x2 @ 0x3F, classic BT SPP @ SoftwareSerial(A2,A3).
//
// New document protocol (ASCII, newline terminated):
//   B,<sequence>,<cell-count>                begin document
//   D,<sequence>,<offset>,<hex cell bytes>   upload up to 16 6-dot cells per chunk
//   E,<sequence>                             commit + display page 1
// Arduino stores the document and advances four cells when the IR sensor sees
// a deliberate hand-present -> hand-away gesture.
//
// Legacy/debug protocol is retained:
//   F,<sequence>,<24 bits of 0/1>            immediate 4-cell frame
//   00 / 01 / 10 / 11                       sweep all 12 motors like original bench sketch
//
// Each braille cell uses bits [dot1..dot6] in the low 6 bits of one byte.
// Motor = cell*3 + row, with left/right dot pairs (1,4), (2,5), (3,6).
// Mechanical left/right is mirrored on all drums; decoding compensates.

#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>
#include <SoftwareSerial.h>
#include <LiquidCrystal_I2C.h>
#include <string.h>
#include <stdlib.h>

Adafruit_PWMServoDriver pwm(0x40);
LiquidCrystal_I2C lcd(0x3F, 16, 2);
SoftwareSerial BT(A2, A3);  // Arduino RX=A2 (module TX), TX=A3 (module RX)

const uint8_t BUZZER_PIN = 5;
const uint8_t IR_SENSOR_PIN = 4;       // FC-51 OUT -> D4 by default; change if wired elsewhere.
bool irActiveLow = true;                // Runtime polarity; FC-51 is usually active-low.
const uint16_t IR_DEBOUNCE_MS = 60;
const uint16_t IR_ARM_MS = 250;        // Hand must remain detected this long before removal advances.

const uint8_t CHANNEL_COUNT = 12;
const uint16_t SETTLING_MS = 450;
const bool MIRROR_LEFT_RIGHT = true;

// Nano SRAM is 2 KB. 512 one-byte cells = 128 physical 4-cell pages.
const uint16_t MAX_DOCUMENT_CELLS = 512;
const uint8_t MAX_CHUNK_CELLS = 16;    // Keeps D packets within the 48-byte line buffer.
uint8_t documentCells[MAX_DOCUMENT_CELLS];
uint16_t documentLength = 0;
uint16_t currentPage = 0;
bool documentReady = false;

// In-progress transfer state.
bool transferActive = false;
uint16_t transferId = 0;
uint16_t transferExpected = 0;
uint16_t transferReceived = 0;
uint16_t lastCommittedId = 0xFFFF;

// IR gesture state.
bool irRawHand = false;
bool irStableHand = false;
uint32_t irRawChangedAt = 0;
uint32_t handPresentSince = 0;
bool pageAdvanceArmed = false;

// IR calibration / diagnostics.
bool irCalibrationMode = false;
uint32_t irLastTelemetryAt = 0;
const uint16_t IR_TELEMETRY_MS = 100;

// Copied from the previous sketch's command end positions:
// '00' => turn_q3 => 560; '01' => turn_q1 => 247;
// '10' => turn_q2 => 403; '11' => turn_q4 => 90.
const uint16_t PULSE_BY_PAIR[4] = {560, 247, 403, 90};
// The original q1/q2/q3/q4 sweep starts are 90/247/403/560.
const uint16_t LEGACY_START_BY_PAIR[4] = {403, 90, 247, 560};
const uint8_t PWM_STEP = 5;

// Remap if mechanical wiring doesn't follow cell 0..3, row 0..2.
const uint8_t MOTOR_CHANNEL[CHANNEL_COUNT] = {0,1,2,3,4,5,6,7,8,9,10,11};
// OPEN-LOOP CONTROL: this is the last commanded state, not measured shaft position.
int8_t commandedPair[CHANNEL_COUNT]; // -1 = not commanded since boot.

struct LineBuffer {
  char text[48];
  uint8_t length;
};
LineBuffer fromUsb, fromBt;

void playStartupMelody() {
  const uint16_t notes[] = {554, 740, 698, 622, 554, 466};
  const uint16_t durations[] = {160, 100, 100, 100, 160, 180};
  for (uint8_t i = 0; i < sizeof(notes) / sizeof(notes[0]); ++i) {
    tone(BUZZER_PIN, notes[i], durations[i] * 9 / 10);
    delay(durations[i]);
    noTone(BUZZER_PIN);
  }
}

void lcdStatus(const char* upper, const char* lower) {
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print(upper);
  lcd.setCursor(0, 1);
  lcd.print(lower);
}

void sweepPWM(uint8_t channel, uint16_t from, uint16_t to) {
  if (from < to) {
    for (int16_t p = from; p < to; p += PWM_STEP)
      pwm.setPWM(channel, 0, (uint16_t)p);
  } else if (from > to) {
    for (int16_t p = from; p > to; p -= PWM_STEP)
      pwm.setPWM(channel, 0, (uint16_t)p);
  }
  pwm.setPWM(channel, 0, to);
}

bool moveMotor(uint8_t motor, uint8_t pair, bool legacySweep = false) {
  if (!legacySweep && commandedPair[motor] == (int8_t)pair) return false;
  const uint16_t from = (legacySweep || commandedPair[motor] < 0)
      ? LEGACY_START_BY_PAIR[pair]
      : PULSE_BY_PAIR[commandedPair[motor]];
  sweepPWM(MOTOR_CHANNEL[motor], from, PULSE_BY_PAIR[pair]);
  commandedPair[motor] = pair;
  return true;
}

uint8_t applyCells(const uint8_t cells[4]) {
  uint8_t changed = 0;
  for (uint8_t cell = 0; cell < 4; ++cell) {
    for (uint8_t row = 0; row < 3; ++row) {
      const uint8_t motor = cell * 3 + row;
      const bool left = (cells[cell] & (1 << row)) != 0;
      const bool right = (cells[cell] & (1 << (row + 3))) != 0;
      const uint8_t pair = MIRROR_LEFT_RIGHT
          ? ((left ? 1 : 0) | (right ? 2 : 0))
          : ((left ? 2 : 0) | (right ? 1 : 0));
      if (moveMotor(motor, pair)) ++changed;
    }
  }
  if (changed) delay(SETTLING_MS);
  return changed;
}

uint16_t pageCount() {
  const uint16_t pages = (documentLength + 3) / 4;
  return pages == 0 ? 1 : pages;
}

uint8_t showPage(uint16_t page) {
  uint8_t cells[4] = {0, 0, 0, 0};
  const uint16_t base = page * 4;
  for (uint8_t i = 0; i < 4; ++i) {
    const uint16_t index = base + i;
    if (index < documentLength) cells[i] = documentCells[index] & 0x3F;
  }

  const uint8_t changed = applyCells(cells);
  char top[17];
  char bottom[17];
  snprintf(top, sizeof(top), "Page %u/%u", (unsigned)(page + 1), (unsigned)pageCount());
  snprintf(bottom, sizeof(bottom), "Moved:%u/12", (unsigned)changed);
  lcdStatus(top, bottom);
  return changed;
}

void broadcastPageEvent(uint16_t page, uint16_t total, uint8_t changed) {
  Serial.print(F("PAGE,"));
  Serial.print(page + 1);
  Serial.print(',');
  Serial.print(total);
  Serial.print(',');
  Serial.println(changed);

  BT.print(F("PAGE,"));
  BT.print(page + 1);
  BT.print(',');
  BT.print(total);
  BT.print(',');
  BT.println(changed);
}

void advanceDocumentPage() {
  if (!documentReady) return;
  if (currentPage + 1 >= pageCount()) {
    tone(BUZZER_PIN, 620, 150);
    char top[17];
    snprintf(top, sizeof(top), "Page %u/%u", (unsigned)(currentPage + 1), (unsigned)pageCount());
    lcdStatus(top, "End of message");
    return;
  }

  ++currentPage;
  const uint8_t changed = showPage(currentPage);
  broadcastPageEvent(currentPage, pageCount(), changed);
  tone(BUZZER_PIN, 1050, 65);
}

bool handDetectedRaw() {
  const bool level = digitalRead(IR_SENSOR_PIN) == HIGH;
  return irActiveLow ? !level : level;
}

void printIrStatus(Stream& out) {
  const bool pinHigh = digitalRead(IR_SENSOR_PIN) == HIGH;
  const uint32_t now = millis();
  const uint32_t held = (irStableHand && handPresentSince != 0)
      ? (uint32_t)(now - handPresentSince)
      : 0;

  out.print(F("IR,RAW="));
  out.print(pinHigh ? 1 : 0);
  out.print(F(",POL="));
  out.print(irActiveLow ? F("LOW") : F("HIGH"));
  out.print(F(",HAND="));
  out.print(handDetectedRaw() ? 1 : 0);
  out.print(F(",STABLE="));
  out.print(irStableHand ? 1 : 0);
  out.print(F(",ARMED="));
  out.print(pageAdvanceArmed ? 1 : 0);
  out.print(F(",HELD_MS="));
  out.println(held);
}

void setIrPolarityFromClearBaseline(Stream& reply) {
  // Caller must ensure there is no hand/object in front of the sensor.
  // Sample for 500 ms so an unstable threshold does not silently become "calibration".
  uint8_t highCount = 0;
  uint8_t lowCount = 0;
  const uint8_t samples = 50;

  for (uint8_t i = 0; i < samples; ++i) {
    if (digitalRead(IR_SENSOR_PIN) == HIGH) ++highCount;
    else ++lowCount;
    delay(10);
  }

  const uint8_t minority = highCount < lowCount ? highCount : lowCount;
  if (minority > samples / 5) {
    reply.print(F("ERR,IR,UNSTABLE,H="));
    reply.print(highCount);
    reply.print(F(",L="));
    reply.println(lowCount);
    return;
  }

  // Clear HIGH means object detection should be LOW (active-low), and vice versa.
  irActiveLow = highCount > lowCount;
  resetIrGesture();

  reply.print(F("IRPOL,"));
  reply.print(irActiveLow ? F("LOW") : F("HIGH"));
  reply.print(F(",H="));
  reply.print(highCount);
  reply.print(F(",L="));
  reply.println(lowCount);
}

void resetIrGesture() {
  const uint32_t now = millis();
  irRawHand = handDetectedRaw();
  irStableHand = irRawHand;
  irRawChangedAt = now;
  handPresentSince = irStableHand ? now : 0;
  pageAdvanceArmed = false;
}

void updateIrGesture() {
  const uint32_t now = millis();
  const bool raw = handDetectedRaw();

  if (irCalibrationMode && (uint32_t)(now - irLastTelemetryAt) >= IR_TELEMETRY_MS) {
    irLastTelemetryAt = now;
    printIrStatus(Serial);
    printIrStatus(BT);
  }

  if (raw != irRawHand) {
    irRawHand = raw;
    irRawChangedAt = now;
  }

  if (irStableHand != irRawHand && (uint32_t)(now - irRawChangedAt) >= IR_DEBOUNCE_MS) {
    irStableHand = irRawHand;
    if (irStableHand) {
      handPresentSince = now;
      pageAdvanceArmed = false;
    } else {
      if (!irCalibrationMode && pageAdvanceArmed) advanceDocumentPage();
      handPresentSince = 0;
      pageAdvanceArmed = false;
    }
  }

  if (!irCalibrationMode && documentReady && irStableHand && !pageAdvanceArmed &&
      (uint32_t)(now - handPresentSince) >= IR_ARM_MS) {
    pageAdvanceArmed = true;
  }
}

bool parseUInt16(const char* text, uint16_t& out) {
  if (text == NULL || *text == '\0') return false;
  uint32_t value = 0;
  for (const char* p = text; *p; ++p) {
    if (*p < '0' || *p > '9') return false;
    value = value * 10 + (uint8_t)(*p - '0');
    if (value > 65535UL) return false;
  }
  out = (uint16_t)value;
  return true;
}

int8_t hexNibble(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;
}

void replyError(Stream& reply, const char* id, const __FlashStringHelper* reason) {
  reply.print(F("ERR,"));
  if (id && *id) reply.print(id); else reply.print('-');
  reply.print(',');
  reply.println(reason);
}

void replyDocAck(Stream& reply, uint16_t id, char stage, uint16_t value) {
  reply.print(F("ACK,"));
  reply.print(id);
  reply.print(',');
  reply.print(stage);
  reply.print(',');
  reply.println(value);
}

void handleBegin(char* line, Stream& reply) {
  // B,<id>,<cell-count>
  char* save = NULL;
  strtok_r(line, ",", &save); // B
  char* idText = strtok_r(NULL, ",", &save);
  char* countText = strtok_r(NULL, ",", &save);
  if (!idText || !countText || strtok_r(NULL, ",", &save) != NULL) {
    replyError(reply, idText, F("FORMAT"));
    return;
  }

  uint16_t id, count;
  if (!parseUInt16(idText, id) || !parseUInt16(countText, count)) {
    replyError(reply, idText, F("NUMBER"));
    return;
  }
  if (count > MAX_DOCUMENT_CELLS) {
    replyError(reply, idText, F("TOO_LONG"));
    return;
  }

  transferActive = true;
  transferId = id;
  transferExpected = count;
  transferReceived = 0;
  documentReady = false; // Existing physical page remains until E commits the new document.
  replyDocAck(reply, id, 'B', count);
}

void handleData(char* line, Stream& reply) {
  // D,<id>,<offset>,<hex bytes>
  char* save = NULL;
  strtok_r(line, ",", &save); // D
  char* idText = strtok_r(NULL, ",", &save);
  char* offsetText = strtok_r(NULL, ",", &save);
  char* hex = strtok_r(NULL, ",", &save);
  if (!idText || !offsetText || !hex || strtok_r(NULL, ",", &save) != NULL) {
    replyError(reply, idText, F("FORMAT"));
    return;
  }

  uint16_t id, offset;
  if (!parseUInt16(idText, id) || !parseUInt16(offsetText, offset)) {
    replyError(reply, idText, F("NUMBER"));
    return;
  }
  if (!transferActive || id != transferId) {
    replyError(reply, idText, F("NO_BEGIN"));
    return;
  }

  const size_t hexLen = strlen(hex);
  if (hexLen == 0 || (hexLen & 1) != 0 || hexLen > MAX_CHUNK_CELLS * 2) {
    replyError(reply, idText, F("HEX_LEN"));
    return;
  }
  const uint16_t count = (uint16_t)(hexLen / 2);
  if (offset + count > transferExpected || offset + count > MAX_DOCUMENT_CELLS) {
    replyError(reply, idText, F("RANGE"));
    return;
  }

  uint8_t decoded[MAX_CHUNK_CELLS];
  for (uint16_t i = 0; i < count; ++i) {
    const int8_t hi = hexNibble(hex[i * 2]);
    const int8_t lo = hexNibble(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) {
      replyError(reply, idText, F("HEX"));
      return;
    }
    decoded[i] = (uint8_t)((hi << 4) | lo);
    if (decoded[i] > 0x3F) {
      replyError(reply, idText, F("CELL"));
      return;
    }
  }

  if (offset > transferReceived) {
    replyError(reply, idText, F("ORDER"));
    return;
  }

  // Idempotent duplicate handling: safe when Android retries after a lost ACK.
  if (offset < transferReceived) {
    if (offset + count > transferReceived) {
      replyError(reply, idText, F("OVERLAP"));
      return;
    }
    for (uint16_t i = 0; i < count; ++i) {
      if (documentCells[offset + i] != decoded[i]) {
        replyError(reply, idText, F("DUP_MISMATCH"));
        return;
      }
    }
    replyDocAck(reply, id, 'D', transferReceived);
    return;
  }

  for (uint16_t i = 0; i < count; ++i) documentCells[offset + i] = decoded[i];
  transferReceived += count;
  replyDocAck(reply, id, 'D', transferReceived);
}

void handleEnd(char* line, Stream& reply) {
  // E,<id>
  char* comma = strchr(line, ',');
  if (!comma || strchr(comma + 1, ',') != NULL) {
    replyError(reply, NULL, F("FORMAT"));
    return;
  }
  char* idText = comma + 1;
  uint16_t id;
  if (!parseUInt16(idText, id)) {
    replyError(reply, idText, F("NUMBER"));
    return;
  }

  // Idempotent E retry after a lost commit ACK.
  if (!transferActive && id == lastCommittedId) {
    replyDocAck(reply, id, 'E', pageCount());
    return;
  }
  if (!transferActive || id != transferId) {
    replyError(reply, idText, F("NO_BEGIN"));
    return;
  }
  if (transferReceived != transferExpected) {
    replyError(reply, idText, F("INCOMPLETE"));
    return;
  }

  documentLength = transferExpected;
  currentPage = 0;
  documentReady = true;
  transferActive = false;
  lastCommittedId = id;
  resetIrGesture();
  const uint8_t changed = showPage(0);
  replyDocAck(reply, id, 'E', pageCount());
  broadcastPageEvent(0, pageCount(), changed);
  tone(BUZZER_PIN, 1050, 65);
}

void handleLegacyCommand(const char* line, Stream& reply) {
  const uint8_t pair = (line[0] == '1' ? 2 : 0) | (line[1] == '1' ? 1 : 0);
  for (uint8_t motor = 0; motor < CHANNEL_COUNT; ++motor)
    moveMotor(motor, pair, true);
  delay(SETTLING_MS);
  lcdStatus("Legacy all 12", line);
  reply.print(F("OK,"));
  reply.println(line);
}

void handleFrame(char* line, Stream& reply) {
  // F,<sequence>,<24bits>
  char* comma = strchr(line + 2, ',');
  if (comma == NULL) {
    reply.println(F("ERR,-,FORMAT"));
    return;
  }
  *comma = '\0';
  char* id = line + 2;
  char* bits = comma + 1;
  if (strlen(id) == 0 || strlen(id) > 4 || strlen(bits) != 24) {
    replyError(reply, id, F("LENGTH"));
    return;
  }
  for (char* p = id; *p; ++p) {
    if (*p < '0' || *p > '9') {
      replyError(reply, id, F("ID"));
      return;
    }
  }

  uint8_t cells[4] = {0, 0, 0, 0};
  for (uint8_t i = 0; i < 24; ++i) {
    if (bits[i] != '0' && bits[i] != '1') {
      replyError(reply, id, F("BITS"));
      return;
    }
    if (bits[i] == '1') cells[i / 6] |= (1 << (i % 6));
  }

  Serial.println(F("Received bits:"));
  for (uint8_t i = 0; i < 24; ++i) {
    Serial.print(bits[i]);
    if ((i + 1) % 6 == 0) Serial.println();
  }

  const uint8_t changed = applyCells(cells);
  char msg[17];
  snprintf(msg, sizeof(msg), "Frame %s", id);
  char result[17];
  snprintf(result, sizeof(result), "Moved: %u / 12", (unsigned)changed);
  lcdStatus(msg, result);

  // Keep the legacy ACK shape because older Android clients expect token 3 = changed motors.
  reply.print(F("ACK,"));
  reply.print(id);
  reply.print(',');
  reply.println(changed);
  if (changed) tone(BUZZER_PIN, 1050, 65);
}

void handleLine(char* line, Stream& reply) {
  if (strcmp(line, "PING") == 0) {
    reply.println(F("PONG"));
    return;
  }

  // IR calibration commands:
  //   IRSTAT         one-shot raw/decoded gesture state
  //   IRCAL,START    stream state every 100 ms; page advance is disabled
  //   IRCAL,STOP     stop streaming and re-arm gesture state
  //   IRCAL,BASE     with NO hand present, infer active-low/high from clear level
  //   IRPOL,LOW      force active-low
  //   IRPOL,HIGH     force active-high
  if (strcmp(line, "IRSTAT") == 0) {
    printIrStatus(reply);
    return;
  }

  if (strcmp(line, "IRCAL,START") == 0) {
    irCalibrationMode = true;
    irLastTelemetryAt = 0;
    resetIrGesture();
    lcdStatus("IR calibration", "Adjust sensor");
    reply.println(F("OK,IRCAL,START"));
    return;
  }

  if (strcmp(line, "IRCAL,STOP") == 0) {
    irCalibrationMode = false;
    resetIrGesture();
    lcdStatus("DotCell 4 cells", documentReady ? "IR ready" : "Waiting doc");
    reply.println(F("OK,IRCAL,STOP"));
    return;
  }

  if (strcmp(line, "IRCAL,BASE") == 0) {
    setIrPolarityFromClearBaseline(reply);
    return;
  }

  if (strcmp(line, "IRPOL,LOW") == 0) {
    irActiveLow = true;
    resetIrGesture();
    reply.println(F("OK,IRPOL,LOW"));
    return;
  }

  if (strcmp(line, "IRPOL,HIGH") == 0) {
    irActiveLow = false;
    resetIrGesture();
    reply.println(F("OK,IRPOL,HIGH"));
    return;
  }

  if (strlen(line) == 2 &&
      (line[0] == '0' || line[0] == '1') &&
      (line[1] == '0' || line[1] == '1')) {
    handleLegacyCommand(line, reply);
    return;
  }

  if (line[0] == 'B' && line[1] == ',') { handleBegin(line, reply); return; }
  if (line[0] == 'D' && line[1] == ',') { handleData(line, reply); return; }
  if (line[0] == 'E' && line[1] == ',') { handleEnd(line, reply); return; }
  if (line[0] == 'F' && line[1] == ',') { handleFrame(line, reply); return; }

  reply.println(F("ERR,-,TYPE"));
}

void pollLine(Stream& input, LineBuffer& line) {
  while (input.available()) {
    const char c = (char)input.read();
    if (c == '\r') continue;
    if (c == '\n') {
      if (line.length > 0) {
        line.text[line.length] = '\0';
        handleLine(line.text, input);
        line.length = 0;
      }
    } else if (line.length < sizeof(line.text) - 1) {
      line.text[line.length++] = c;
    } else {
      line.length = 0;
      input.println(F("ERR,-,OVERFLOW"));
    }
  }
}

void setup() {
  Serial.begin(9600);
  BT.begin(9600);
  Wire.begin();
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(IR_SENSOR_PIN, INPUT);

  pwm.begin();
  pwm.setPWMFreq(50);
  lcd.init();
  lcd.backlight();

  for (uint8_t i = 0; i < CHANNEL_COUNT; ++i) commandedPair[i] = -1;
  fromUsb.length = 0;
  fromBt.length = 0;
  resetIrGesture();

  lcdStatus("DotCell 4 cells", "Starting...");
  playStartupMelody();
  lcdStatus("DotCell 4 cells", "Waiting doc");
}

void loop() {
  pollLine(Serial, fromUsb);
  pollLine(BT, fromBt);
  updateIrGesture();
}