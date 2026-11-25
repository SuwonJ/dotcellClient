// DotCell 4-cell / 12-servo Bluetooth frame receiver.
// PCA9685 @ 0x40, LCD 16x2 @ 0x3F, classic BT SPP @ SoftwareSerial(A2,A3).
// PROTOCOL: F,<sequence>,<24 bits of 0/1>, followed by newline.
// ACK: ACK,<sequence>,<changed servos>, followed by newline.
// Legacy bench mode: send 00, 01, 10, or 11 to sweep all 12 motors like the original sketch.
// Each braille cell: bits in dot order [1,2,3,4,5,6].
// Motor = cell*3 + row, with left/right dot pairs (1,4), (2,5), (3,6).
// Mechanical left/right is mirrored on all drums; frame decoding compensates.
// Calibrate the angle targets and physical motor-to-dot mapping before connecting power.

#include <Wire.h>
#include <Adafruit_PWMServoDriver.h>
#include <SoftwareSerial.h>
#include <LiquidCrystal_I2C.h>
#include <string.h>

Adafruit_PWMServoDriver pwm(0x40);
LiquidCrystal_I2C lcd(0x3F, 16, 2);
SoftwareSerial BT(A2, A3);  // Arduino RX=A2 (module TX), TX=A3 (module RX)

const uint8_t BUZZER_PIN = 5; // Existing DotCell wiring; use 8 only if physically connected to D8.
const uint8_t CHANNEL_COUNT = 12;
const uint16_t SETTLING_MS = 450; // Timing estimate: calibrate for actual servo/drum.
const bool MIRROR_LEFT_RIGHT = true; // All 12 drums; turn off if hardware is reoriented.

// Copied from the previous sketch's command end positions:
// '00' => turn_q3 => 560; '01' => turn_q1 => 247;
// '10' => turn_q2 => 403; '11' => turn_q4 => 90.
// These values are NOT universally safe servo angles.
const uint16_t PULSE_BY_PAIR[4] = {560, 247, 403, 90};
// The original q1/q2/q3/q4 sweep starts are 90/247/403/560.
const uint16_t LEGACY_START_BY_PAIR[4] = {403, 90, 247, 560};
const uint8_t PWM_STEP = 5;

// Remap if mechanical wiring doesn't follow cell 0..3, row 0..2.
const uint8_t MOTOR_CHANNEL[CHANNEL_COUNT] = {0,1,2,3,4,5,6,7,8,9,10,11};
// OPEN-LOOP CONTROL: No Hall sensors, encoders, limit switches or servo feedback.
// This cache is the last COMMANDED drum state, not the actual shaft position.
// After a reset, -1 forces the first incoming frame to command all 12 servos.
int8_t commandedPair[CHANNEL_COUNT]; // -1 = not commanded since boot.

struct LineBuffer {
  char text[48];
  uint8_t length;
};
LineBuffer fromUsb, fromBt;

// Short excerpt of the supplied startup melody; plays once at power-on.
// 6 notes, 800 ms total including the spaces between notes.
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

// Equivalent to the original 5-tick PWM sweep (no extra step delay).
// This sends servo commands sequentially. Physical motor motion may overlap.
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

// No feedback sensor: commandedPair means only "last requested position".
// Force legacy sweep to reproduce the original 00/01/10/11 behavior.
bool moveMotor(uint8_t motor, uint8_t pair, bool legacySweep = false) {
  if (!legacySweep && commandedPair[motor] == (int8_t)pair) return false;
  uint16_t from = (legacySweep || commandedPair[motor] < 0)
    ? LEGACY_START_BY_PAIR[pair]
    : PULSE_BY_PAIR[commandedPair[motor]];
  sweepPWM(MOTOR_CHANNEL[motor], from, PULSE_BY_PAIR[pair]);
  commandedPair[motor] = pair;
  return true;
}

void handleLegacyCommand(const char* line, Stream& reply) {
  const uint8_t pair = (line[0] == '1' ? 2 : 0) | (line[1] == '1' ? 1 : 0);
  for (uint8_t motor = 0; motor < CHANNEL_COUNT; ++motor)
    moveMotor(motor, pair, true); // Always sweep as in the original sketch.
  delay(SETTLING_MS);
  lcdStatus("Legacy all 12", line);
  reply.print(F("OK,"));
  reply.println(line);
}

void handleLine(char* line, Stream& reply) {
  if (strcmp(line, "PING") == 0) {
    reply.println(F("PONG"));
    return;
  }
  // Legacy two-bit commands still work for all 12 motors over USB or BT.
  if (strlen(line) == 2 &&
      (line[0] == '0' || line[0] == '1') &&
      (line[1] == '0' || line[1] == '1')) {
    handleLegacyCommand(line, reply);
    return;
  }

  // F,<sequence>,<24bits>
  if (line[0] != 'F' || line[1] != ',') {
    reply.println(F("ERR,TYPE"));
    return;
  }
  char* comma = strchr(line + 2, ',');
  if (comma == NULL) {
    reply.println(F("ERR,FORMAT"));
    return;
  }
  *comma = '\0';
  char* id = line + 2;
  char* bits = comma + 1;
  if (strlen(id) == 0 || strlen(id) > 4 || strlen(bits) != 24) {
    reply.println(F("ERR,LENGTH"));
    return;
  }
  for (char* p = id; *p; ++p) {
    if (*p < '0' || *p > '9') {
      reply.println(F("ERR,ID"));
      return;
    }
  }
  for (uint8_t i = 0; i < 24; ++i) {
    if (bits[i] != '0' && bits[i] != '1') {
      reply.println(F("ERR,BITS"));
      return;
    }
  }

  // Log the validated original frame to USB only; one line per braille cell.
  Serial.println(F("Received bits:"));
  for (uint8_t i = 0; i < 24; ++i) {
    Serial.print(bits[i]);
    if ((i + 1) % 6 == 0) Serial.println();
  }

  uint8_t changed = 0;
  for (uint8_t cell = 0; cell < 4; ++cell) {
    for (uint8_t row = 0; row < 3; ++row) {
      const uint8_t motor = cell * 3 + row;
      const bool left = bits[cell * 6 + row] == '1';
      const bool right = bits[cell * 6 + row + 3] == '1';
      // Swap the two columns, not the row order or cell order.
      const uint8_t pair = MIRROR_LEFT_RIGHT
        ? ((left ? 1 : 0) | (right ? 2 : 0))
        : ((left ? 2 : 0) | (right ? 1 : 0));
      if (moveMotor(motor, pair)) ++changed;
    }
  }
  // Fixed settling delay only; there is no sensor-based arrival confirmation.
  if (changed) delay(SETTLING_MS);

  char msg[17];
  snprintf(msg, sizeof(msg), "Frame %s", id);
  char result[17];
  snprintf(result, sizeof(result), "Moved: %u / 12", (unsigned)changed);
  lcdStatus(msg, result);

  // ACK confirms command dispatch/settling delay, NOT measured servo position.
  reply.print(F("ACK,"));
  reply.print(id);
  reply.print(',');
  reply.println(changed);
  if (changed) tone(BUZZER_PIN, 1050, 65);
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
      input.println(F("ERR,OVERFLOW"));
    }
  }
}

void setup() {
  Serial.begin(9600);
  BT.begin(9600);
  Wire.begin();
  pinMode(BUZZER_PIN, OUTPUT);
  pwm.begin();
  pwm.setPWMFreq(50);
  lcd.init();
  lcd.backlight();
  for (uint8_t i = 0; i < CHANNEL_COUNT; ++i) commandedPair[i] = -1;
  fromUsb.length = 0;
  fromBt.length = 0;
  lcdStatus("DotCell 4 cells", "Starting...");
  playStartupMelody();
  lcdStatus("DotCell 4 cells", "Waiting frame");
}

void loop() {
  pollLine(Serial, fromUsb);
  pollLine(BT, fromBt);
}
