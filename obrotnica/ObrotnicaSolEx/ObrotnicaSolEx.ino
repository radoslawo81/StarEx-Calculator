/*
  ObrotnicaSolEx – sterowanie obrotem siatki dyfrakcyjnej Sol'Ex
  ----------------------------------------------------------------
  Sprzęt:
    - ESP8266 NodeMCU V3 z OLED 0.96" 128x64 (HW-364A, USB-C)
    - TMC2209 stepstick w trybie STANDALONE (prąd ustawiany potencjometrem Vref)
    - NEMA17 0.9°/krok (42HAP48BL4), napęd bezpośredni
    - Joystick 5-kierunkowy (domyślnie) albo enkoder z przyciskiem (impulsator)

  Kroki silnika generuje przerwanie timera (20 kHz), więc ruch jest płynny
  niezależnie od odświeżania OLED, Wi-Fi i komunikacji.

  Sterowanie joystickiem:
    PRAWO / LEWO  krótko: jeden krok (rozmiar kroku na ekranie)
                  przytrzymaj: ruch ciągły, przyspiesza im dłużej trzymasz
    GÓRA / DÓŁ    zmiana rozmiaru kroku (0.02° … 5°)
    ŚRODEK        krótko: STOP (w ruchu) / zamiana dużej cyfry kąt <-> nm
                  przytrzymaj 1 s: tryb "USTAW KĄT" (wpisujesz odczyt z tarczy)
      w trybie USTAW KĄT: PRAWO/LEWO zmienia wartość, GÓRA/DÓŁ krok,
                  ŚRODEK krótko = zatwierdź, przytrzymaj = anuluj

  Sterowanie enkoderem (USE_JOYSTICK 0):
    obrót = krok w prawo/lewo, przycisk krótko = zmiana kroku (lub STOP),
    przycisk przytrzymaj = wejście do USTAW KĄT / zatwierdzenie.

  API (to samo przez USB Serial 115200 i przez Wi-Fi) – patrz README.md.
*/

#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <ESP8266mDNS.h>
#include <EEPROM.h>
#include <Wire.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <math.h>

// ======================= KONFIGURACJA =======================

#define USE_JOYSTICK 1          // 1 = joystick 5-kierunkowy, 0 = enkoder (impulsator)

// Wi-Fi: wpisz swoją sieć. Puste SSID albo brak połączenia w 15 s => własny punkt dostępu.
const char* WIFI_SSID = "";
const char* WIFI_PASS = "";
const char* AP_SSID   = "Obrotnica-SolEx";
const char* AP_PASS   = "spektrum123";   // min. 8 znaków
const char* HOSTNAME  = "obrotnica";     // http://obrotnica.local

// Silnik i sterownik
const float FULL_STEPS_PER_REV = 400.0;  // 0.9° na krok
const float MICROSTEPS         = 64.0;   // TMC2209 standalone: MS1=GND, MS2=3V3 -> 1/64
const float GEAR_RATIO         = 1.0;    // napęd bezpośredni (przekładnia 1:1)
const bool  DIR_INVERT         = false;  // zmień, jeśli PRAWO zmniejsza kąt na tarczy
const float STEPS_PER_DEG      = FULL_STEPS_PER_REV * MICROSTEPS * GEAR_RATIO / 360.0f;

// Geometria Sol'Ex do przeliczania kąta na długość fali
const float GROOVES_PER_MM = 2400.0;     // siatka
const float ARM_ANGLE_DEG  = 34.0;       // kąt między ramieniem kolimatora i kamery
const float THETA_OFFSET_DEFAULT = -37.9;// θ siatki = kąt tarczy + offset (z pomiarów 80.5°/85°/95°)

// Domyślne parametry ruchu (zmienialne przez API, zapisywane w pamięci)
const float DEF_SPEED_DEG = 8.0;         // °/s – dojazd do pozycji
const float DEF_ACCEL_DEG = 30.0;        // °/s²
const float DEF_BACKLASH  = 0.3;         // ° – dojazd zawsze od strony mniejszego kąta
const uint32_t VMAX_CAP   = 3000;        // maks. mikrokroków/s (~42°/s)

// Piny (numery GPIO)
#define PIN_STEP 5     // D1
#define PIN_DIR  15    // D8
#define PIN_EN   16    // D0  (LOW = silnik włączony)
#if USE_JOYSTICK
  #define PIN_LEFT  4  // D2
  #define PIN_RIGHT 13 // D7
  #define PIN_UP    0  // D3  (nie trzymaj wciśniętego przy włączaniu zasilania)
  #define PIN_DOWN  2  // D4  (j.w.)
  // ŚRODEK (MID) -> A0, z rezystorem 10k z A0 do 3V3
#else
  #define PIN_ENC_A 4  // D2 <- S1
  #define PIN_ENC_B 13 // D7 <- S2
  // KEY -> A0 (jeśli moduł nie ma podciągnięcia na KEY, dodaj 10k do 3V3)
  #define ENC_TRANSITIONS_PER_DETENT 4   // zmień na 2, jeśli jeden "klik" robi 2 kroki
#endif

// ======================= USTAWIENIA W EEPROM =======================

struct Settings {
  uint32_t magic;
  int32_t  posSteps;     // ostatnia pozycja silnika
  float    angleOffset;  // kąt tarczy przy posSteps = 0
  float    thetaOffset;  // θ siatki = kąt tarczy + thetaOffset
  float    backlashDeg;
  float    speedDeg;
  float    accelDeg;
  float    limitMin, limitMax;
  uint8_t  limitsOn;
  uint8_t  stepIdx;
};
const uint32_t MAGIC = 0x50C0E002;
Settings S;
bool settingsDirty = false;

enum UiMode { MODE_NORMAL, MODE_SETANGLE };
UiMode uiMode = MODE_NORMAL;
float editValue = 0;
bool bigNm = false;

struct Btn {
  bool down = false, raw = false, longFired = false;
  uint32_t tChange = 0, tPress = 0, tRepeat = 0;
};

const float STEP_SIZES[] = {0.02, 0.05, 0.1, 0.5, 1.0, 5.0};
const uint8_t N_STEPS = sizeof(STEP_SIZES) / sizeof(STEP_SIZES[0]);

// ======================= GENERATOR KROKÓW (przerwanie) =======================
// Timer1: 80 MHz / 16 / 250 = 20 kHz. Profil prędkości liczony co 1 ms.

volatile int32_t  g_pos = 0, g_target = 0;
volatile uint32_t g_vel = 0, g_vmax = 500, g_vstart = 30;
volatile uint32_t g_accMs = 2, g_twoAcc = 4000, g_distLim = 2300;
volatile int8_t   g_dir = 1;
volatile uint32_t g_phase = 0, g_inc = 0;
volatile uint8_t  g_sub = 0;

static inline void IRAM_ATTR writeDir(int8_t d) {
  bool hi = (d > 0) ^ DIR_INVERT;
  if (hi) GPOS = (1 << PIN_DIR); else GPOC = (1 << PIN_DIR);
}

void IRAM_ATTR profileTick() {
  int32_t rem = g_target - g_pos;
  int8_t want = rem > 0 ? 1 : (rem < 0 ? -1 : 0);
  uint32_t dist = rem >= 0 ? (uint32_t)rem : (uint32_t)(-rem);
  uint32_t v = g_vel;
  if (v == 0) {
    if (want == 0) { g_inc = 0; return; }
    if (want != g_dir) { g_dir = want; writeDir(want); }
    v = g_vstart;
  } else {
    bool slow = (want != g_dir) || (dist <= g_distLim && v * v >= g_twoAcc * dist);
    if (slow || v > g_vmax) {
      v = (v > g_accMs) ? v - g_accMs : 0;
      if (v < g_vstart) v = (want == g_dir && dist > 0) ? g_vstart : 0;
    } else if (v < g_vmax) {
      v += g_accMs;
      if (v > g_vmax) v = g_vmax;
    }
  }
  g_vel = v;
  g_inc = v * 214748u;            // 2^32 / 20000
}

void IRAM_ATTR onTimer() {
  uint32_t inc = g_inc;
  if (inc) {
    uint32_t old = g_phase, p = old + inc;
    g_phase = p;
    if (p < old) {                // przepełnienie akumulatora = czas na krok
      int32_t rem = g_target - g_pos;
      if ((g_dir > 0 && rem > 0) || (g_dir < 0 && rem < 0)) {
        GPOS = (1 << PIN_STEP);
        g_pos += g_dir;
        for (uint8_t i = 0; i < 20; i++) asm volatile("nop");  // impuls > 250 ns
        GPOC = (1 << PIN_STEP);
      }
    }
  }
  if (++g_sub >= 20) { g_sub = 0; profileTick(); }
}

// ======================= RUCH =======================

int32_t finalTarget = 0;
bool finalPending = false;     // drugi etap dojazdu (kasowanie luzu)
bool motorEnabled = true;
bool wasMoving = false;

bool isMoving() { return g_vel > 0 || g_target != g_pos || finalPending; }

float posDeg() { return g_pos / STEPS_PER_DEG + S.angleOffset; }
int32_t degToSteps(float a) { return lroundf((a - S.angleOffset) * STEPS_PER_DEG); }

void setSpeedDeg(float degPerSec) {
  float v = degPerSec * STEPS_PER_DEG;
  if (v < 5) v = 5;
  if (v > VMAX_CAP) v = VMAX_CAP;
  g_vmax = (uint32_t)v;
  g_vstart = g_vmax < 30 ? g_vmax : 30;
}

void setAccelDeg(float degPerSec2) {
  uint32_t a = (uint32_t)(degPerSec2 * STEPS_PER_DEG / 1000.0f + 0.5f);
  if (a < 1) a = 1;
  g_accMs = a;
  g_twoAcc = 2 * a * 1000;
  g_distLim = (VMAX_CAP * VMAX_CAP) / g_twoAcc + 1;
}

int32_t clampLimits(int32_t t) {
  if (!S.limitsOn) return t;
  int32_t lo = degToSteps(S.limitMin), hi = degToSteps(S.limitMax);
  if (lo > hi) { int32_t x = lo; lo = hi; hi = x; }
  return t < lo ? lo : (t > hi ? hi : t);
}

int32_t logicalTarget() { return finalPending ? finalTarget : g_target; }

// Dojazd do pozycji; przy ruchu w dół przejeżdża o luz i wraca, żeby
// końcowe podejście było zawsze od strony mniejszego kąta.
void commandTarget(int32_t t) {
  if (!motorEnabled) return;
  t = clampLimits(t);
  int32_t b = lroundf(S.backlashDeg * STEPS_PER_DEG);
  if (b > 0 && t < g_pos) {
    finalTarget = t; finalPending = true;
    g_target = t - b;
  } else {
    finalPending = false;
    g_target = t;
  }
}

void gotoDeg(float a) { setSpeedDeg(S.speedDeg); commandTarget(degToSteps(a)); }
void moveDeg(float d) { setSpeedDeg(S.speedDeg); commandTarget(logicalTarget() + lroundf(d * STEPS_PER_DEG)); }

void stopSmooth() {
  float v = g_vel;
  float a = g_accMs * 1000.0f;
  int32_t t = g_pos + g_dir * (int32_t)(v * v / (2 * a));
  if (g_vel == 0) t = g_pos;
  commandTarget(t);
}

void startJog(int8_t dir) {
  finalPending = false;
  int32_t far = g_pos + dir * 10000000L;
  g_target = clampLimits(far);
}

void setEnabled(bool on) {
  motorEnabled = on;
  digitalWrite(PIN_EN, on ? LOW : HIGH);
  if (!on) { noInterrupts(); g_target = g_pos; g_vel = 0; g_inc = 0; interrupts(); finalPending = false; }
}

// ======================= DŁUGOŚĆ FALI =======================
// λ = 2·d·cos(D/2)·sin(θ),  θ = kąt tarczy + thetaOffset

float lambdaK() { return 2.0f * (1.0e6f / GROOVES_PER_MM) * cosf(ARM_ANGLE_DEG * 0.5f * DEG_TO_RAD); }
float angleToNm(float a) { return lambdaK() * sinf((a + S.thetaOffset) * DEG_TO_RAD); }
float nmPerDeg(float a)  { return lambdaK() * cosf((a + S.thetaOffset) * DEG_TO_RAD) * DEG_TO_RAD; }
bool nmToAngle(float nm, float &a) {
  float s = nm / lambdaK();
  if (s <= 0 || s >= 1) return false;
  a = asinf(s) * RAD_TO_DEG - S.thetaOffset;
  return true;
}

// ======================= EEPROM =======================

void loadSettings() {
  EEPROM.begin(sizeof(Settings) + 8);
  EEPROM.get(0, S);
  if (S.magic != MAGIC || isnan(S.angleOffset) || S.stepIdx >= N_STEPS) {
    S.magic = MAGIC; S.posSteps = 0;
    S.angleOffset = 85.0;              // po pierwszym uruchomieniu ustaw kąt z tarczy!
    S.thetaOffset = THETA_OFFSET_DEFAULT;
    S.backlashDeg = DEF_BACKLASH;
    S.speedDeg = DEF_SPEED_DEG; S.accelDeg = DEF_ACCEL_DEG;
    S.limitMin = 30; S.limitMax = 125; S.limitsOn = 0;
    S.stepIdx = 2;
    EEPROM.put(0, S); EEPROM.commit();
  }
}

void saveSettings() {
  S.posSteps = g_pos;
  EEPROM.put(0, S);
  EEPROM.commit();
  settingsDirty = false;
}

// ======================= WEJŚCIA =======================


// zwraca: 1 = wciśnięcie, 2 = puszczenie (po krótkim), 3 = długie (raz), 4 = puszczenie po długim
uint8_t updateBtn(Btn &b, bool pressedNow, uint32_t longMs) {
  uint32_t now = millis();
  if (pressedNow != b.raw) { b.raw = pressedNow; b.tChange = now; }
  if (now - b.tChange < 25) return 0;                  // debounce
  if (b.raw && !b.down) { b.down = true; b.tPress = now; b.tRepeat = now; b.longFired = false; return 1; }
  if (!b.raw && b.down) { b.down = false; return b.longFired ? 4 : 2; }
  if (b.down && !b.longFired && now - b.tPress >= longMs) { b.longFired = true; return 3; }
  return 0;
}

bool a0Pressed() {
  static uint32_t tRead = 0; static bool st = false;
  if (millis() - tRead >= 20) { tRead = millis(); st = analogRead(A0) < 300; }
  return st;
}

float stepSize() { return STEP_SIZES[S.stepIdx]; }
void stepIdxChange(int d) {
  int i = S.stepIdx + d;
  if (i < 0) i = 0;
  if (i >= N_STEPS) i = N_STEPS - 1;
  S.stepIdx = i; settingsDirty = true;
}

void tapMove(int8_t dir) {
  if (uiMode == MODE_SETANGLE) { editValue += dir * stepSize(); return; }
  setSpeedDeg(S.speedDeg);
  commandTarget(logicalTarget() + dir * lroundf(stepSize() * STEPS_PER_DEG));
}

void enterSetAngle() { uiMode = MODE_SETANGLE; editValue = roundf(posDeg() * 100) / 100; }
void applySetAngle() {
  S.angleOffset += editValue - posDeg();
  settingsDirty = true;
  uiMode = MODE_NORMAL;
}

#if USE_JOYSTICK
Btn bL, bR, bU, bD, bM;
int8_t jogDir = 0;
uint32_t jogStart = 0;

void handleDirBtn(Btn &b, int pin, int8_t dir) {
  uint8_t e = updateBtn(b, digitalRead(pin) == LOW, 400);
  if (e == 1) tapMove(dir);
  if (e == 3) {
    if (uiMode == MODE_NORMAL && motorEnabled) { jogDir = dir; jogStart = millis(); startJog(dir); }
  }
  if (b.down && b.longFired) {
    uint32_t now = millis();
    if (uiMode == MODE_SETANGLE) {
      if (now - b.tRepeat >= 120) { b.tRepeat = now; editValue += dir * stepSize(); }
    } else if (jogDir == dir) {
      float held = (now - jogStart) / 1000.0f;
      float sp = stepSize() * 5.0f * (1.0f + held);
      if (sp > 20) sp = 20;
      setSpeedDeg(sp);
    }
  }
  if (e == 4 && jogDir == dir) { jogDir = 0; stopSmooth(); }
}

void handleInputs() {
  handleDirBtn(bR, PIN_RIGHT, +1);
  handleDirBtn(bL, PIN_LEFT, -1);
  uint8_t e;
  if ((e = updateBtn(bU, digitalRead(PIN_UP) == LOW, 10000)) == 1) stepIdxChange(+1);
  if ((e = updateBtn(bD, digitalRead(PIN_DOWN) == LOW, 10000)) == 1) stepIdxChange(-1);
  e = updateBtn(bM, a0Pressed(), 1000);
  if (e == 2) {
    if (uiMode == MODE_SETANGLE) applySetAngle();
    else if (isMoving()) stopSmooth();
    else bigNm = !bigNm;
  }
  if (e == 3) {
    if (uiMode == MODE_SETANGLE) uiMode = MODE_NORMAL;  // anuluj
    else if (!isMoving()) enterSetAngle();
  }
}
#else
volatile int16_t encCount = 0;
volatile uint8_t encState = 0;
const int8_t ENC_TABLE[16] = {0,-1,1,0, 1,0,0,-1, -1,0,0,1, 0,1,-1,0};
void IRAM_ATTR encISR() {
  uint8_t s = (digitalRead(PIN_ENC_A) << 1) | digitalRead(PIN_ENC_B);
  encCount += ENC_TABLE[(encState << 2) | s];
  encState = s;
}
Btn bK;
void handleInputs() {
  noInterrupts(); int16_t c = encCount; interrupts();
  int16_t used = 0;
  while (c - used >= ENC_TRANSITIONS_PER_DETENT) { used += ENC_TRANSITIONS_PER_DETENT; tapMove(+1); }
  while (c - used <= -ENC_TRANSITIONS_PER_DETENT) { used -= ENC_TRANSITIONS_PER_DETENT; tapMove(-1); }
  if (used) { noInterrupts(); encCount -= used; interrupts(); }
  uint8_t e = updateBtn(bK, a0Pressed(), 1000);
  if (e == 2) {
    if (uiMode == MODE_NORMAL && isMoving()) stopSmooth();
    else { S.stepIdx = (S.stepIdx + 1) % N_STEPS; settingsDirty = true; }
  }
  if (e == 3) {
    if (uiMode == MODE_SETANGLE) applySetAngle();
    else if (!isMoving()) enterSetAngle();
  }
}
#endif

// ======================= OLED =======================

Adafruit_SSD1306 display(128, 64, &Wire, -1);
bool haveDisplay = false;
String ipText = "";

// HW-364A: OLED na SDA = GPIO14 (D5), SCL = GPIO12 (D6), adres 0x3C (sprawdzone na płytce).
// Próba odwrotnej kolejności pinów potrafi "zawiesić" OLED, dlatego jej nie robimy.
bool initDisplay() {
  for (uint8_t i = 0; i < 5; i++) {
    Wire.begin(14, 12);
    Wire.beginTransmission(0x3C);
    if (Wire.endTransmission() == 0) {
      Wire.setClock(400000);
      if (display.begin(SSD1306_SWITCHCAPVCC, 0x3C, true, false)) { display.cp437(true); return true; }
    }
    delay(50);
  }
  return false;
}

void drawDisplay() {
  if (!haveDisplay) return;
  display.clearDisplay();
  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);
  display.setCursor(0, 0);
  display.print(ipText);
  display.setCursor(0, 8);
  display.print("krok ");
  display.print(stepSize(), 2);
  display.print((char)248);
  display.print(" ~");
  display.print(stepSize() * fabsf(nmPerDeg(posDeg())), 2);
  display.print("nm");
  if (isMoving()) { display.setCursor(116, 8); display.print(">>"); }

  if (uiMode == MODE_SETANGLE) {
    display.setCursor(0, 20); display.print("USTAW KAT Z TARCZY:");
    display.setTextSize(2); display.setCursor(0, 32);
    display.print(editValue, 2); display.print((char)248);
    display.setTextSize(1); display.setCursor(0, 56);
    display.print("MID=OK  dlugo=anuluj");
  } else {
    float a = posDeg(), nm = angleToNm(a);
    display.setTextSize(2);
    display.setCursor(0, 20);
    if (bigNm) { display.print(nm, 2); display.print("nm"); }
    else { display.print(a, 3); display.print((char)248); }
    display.setTextSize(1);
    display.setCursor(0, 42);
    if (bigNm) { display.print("kat "); display.print(a, 3); display.print((char)248); }
    else { display.print("lambda "); display.print(nm, 2); display.print(" nm"); }
    display.setCursor(0, 54);
    if (!motorEnabled) display.print("SILNIK WYLACZONY");
    else if (S.limitsOn) { display.print("limit "); display.print(S.limitMin, 1); display.print("-"); display.print(S.limitMax, 1); }
  }
  display.display();
}

// ======================= API (wspólne dla Serial i HTTP) =======================

String statusJson() {
  float a = posDeg();
  String s = "{\"angle\":" + String(a, 4) +
             ",\"nm\":" + String(angleToNm(a), 3) +
             ",\"nmPerDeg\":" + String(nmPerDeg(a), 3) +
             ",\"steps\":" + String(g_pos) +
             ",\"target\":" + String((logicalTarget() / STEPS_PER_DEG) + S.angleOffset, 4) +
             ",\"moving\":" + (isMoving() ? "true" : "false") +
             ",\"enabled\":" + (motorEnabled ? "true" : "false") +
             ",\"stepDeg\":" + String(stepSize(), 2) +
             ",\"stepsPerDeg\":" + String(STEPS_PER_DEG, 4) +
             ",\"speed\":" + String(S.speedDeg, 2) +
             ",\"accel\":" + String(S.accelDeg, 2) +
             ",\"backlash\":" + String(S.backlashDeg, 3) +
             ",\"theta\":" + String(S.thetaOffset, 4) +
             ",\"limitsOn\":" + (S.limitsOn ? "true" : "false") +
             ",\"limitMin\":" + String(S.limitMin, 2) +
             ",\"limitMax\":" + String(S.limitMax, 2) + "}";
  return s;
}

String errJson(const char* msg) { return String("{\"error\":\"") + msg + "\"}"; }

// Komendy: ? | G deg | L nm | M deg | S | A deg | C nm | E 0/1 | B deg | V deg/s | X deg/s2 | T theta | LIM min max | LIM OFF
String runCommand(String cmd) {
  cmd.trim();
  if (cmd.length() == 0) return "";
  int sp = cmd.indexOf(' ');
  String c = sp < 0 ? cmd : cmd.substring(0, sp);
  String arg = sp < 0 ? "" : cmd.substring(sp + 1);
  arg.trim();
  c.toUpperCase();
  float v = arg.toFloat();

  if (c == "?") return statusJson();
  if (c == "S") { stopSmooth(); return statusJson(); }
  if (c == "G") { if (!arg.length()) return errJson("brak kata"); gotoDeg(v); return statusJson(); }
  if (c == "M") { if (!arg.length()) return errJson("brak kata"); moveDeg(v); return statusJson(); }
  if (c == "L") {
    float a;
    if (!nmToAngle(v, a)) return errJson("dlugosc fali poza zakresem");
    gotoDeg(a); return statusJson();
  }
  if (c == "A") {   // aktualna pozycja = kąt odczytany z tarczy
    if (!arg.length()) return errJson("brak kata");
    S.angleOffset += v - posDeg(); settingsDirty = true; return statusJson();
  }
  if (c == "C") {   // linia o długości v jest teraz w środku kadru
    float s = v / lambdaK();
    if (s <= 0 || s >= 1) return errJson("dlugosc fali poza zakresem");
    S.thetaOffset = asinf(s) * RAD_TO_DEG - posDeg(); settingsDirty = true; return statusJson();
  }
  if (c == "E") { setEnabled(v != 0); return statusJson(); }
  if (c == "B") { S.backlashDeg = fabsf(v); settingsDirty = true; return statusJson(); }
  if (c == "V") { if (v > 0) { S.speedDeg = v; settingsDirty = true; } return statusJson(); }
  if (c == "X") { if (v > 0) { S.accelDeg = v; setAccelDeg(v); settingsDirty = true; } return statusJson(); }
  if (c == "T") { S.thetaOffset = v; settingsDirty = true; return statusJson(); }
  if (c == "LIM") {
    String u = arg; u.toUpperCase();
    if (u == "OFF") S.limitsOn = 0;
    else {
      int sp2 = arg.indexOf(' ');
      if (sp2 < 0) return errJson("podaj: LIM min max");
      S.limitMin = arg.substring(0, sp2).toFloat();
      S.limitMax = arg.substring(sp2 + 1).toFloat();
      S.limitsOn = 1;
    }
    settingsDirty = true; return statusJson();
  }
  return errJson("nieznana komenda");
}

// ======================= HTTP =======================

ESP8266WebServer server(80);

const char PAGE[] PROGMEM = R"HTML(<!DOCTYPE html><html lang="pl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Obrotnica Sol'Ex</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;max-width:480px;margin:auto;padding:12px}
.big{font-size:2.2em;font-weight:600}button{font-size:1.1em;padding:10px 14px;margin:3px;border-radius:8px;border:0;background:#333;color:#eee}
button:active{background:#555}input{width:90px;font-size:1.1em;padding:6px;background:#222;color:#eee;border:1px solid #444;border-radius:6px}
.row{margin:10px 0}.mut{color:#999;font-size:.9em}</style></head><body>
<h2>Obrotnica siatki Sol'Ex</h2>
<div class="big"><span id="a">-</span>&deg;</div><div class="big" style="color:#8cf"><span id="n">-</span> nm</div>
<div class="mut" id="st"></div>
<div class="row"><button onclick="c('M -1')">-1&deg;</button><button onclick="c('M -0.1')">-0.1&deg;</button>
<button onclick="c('M -0.02')">-0.02</button><button onclick="c('M 0.02')">+0.02</button>
<button onclick="c('M 0.1')">+0.1&deg;</button><button onclick="c('M 1')">+1&deg;</button></div>
<div class="row"><button onclick="c('S')" style="background:#a33">STOP</button></div>
<div class="row">Jedz do kata <input id="g"><button onclick="c('G '+v('g'))">Jedz</button></div>
<div class="row">Jedz do &lambda; [nm] <input id="l"><button onclick="c('L '+v('l'))">Jedz</button></div>
<hr><div class="row">Odczyt z tarczy [&deg;] <input id="sa"><button onclick="c('A '+v('sa'))">Ustaw</button></div>
<div class="row">Linia w srodku kadru [nm] <input id="cn"><button onclick="c('C '+v('cn'))">Kalibruj &lambda;</button></div>
<div class="row">Luz [&deg;] <input id="b"><button onclick="c('B '+v('b'))">OK</button>
Predkosc [&deg;/s] <input id="sp"><button onclick="c('V '+v('sp'))">OK</button></div>
<script>
function v(i){return document.getElementById(i).value.replace(',','.')}
function show(j){if(j.error){alert(j.error);return}
document.getElementById('a').textContent=j.angle.toFixed(3);document.getElementById('n').textContent=j.nm.toFixed(2);
document.getElementById('st').textContent=(j.moving?'RUCH':'stoi')+' | '+j.nmPerDeg.toFixed(2)+' nm/° | luz '+j.backlash+'° | v '+j.speed+'°/s'+(j.enabled?'':' | SILNIK WYL')}
function c(x){fetch('/api/cmd?c='+encodeURIComponent(x)).then(r=>r.json()).then(show)}
setInterval(()=>fetch('/api/status').then(r=>r.json()).then(show),400);
</script></body></html>)HTML";

void sendJson(const String &s) {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Cache-Control", "no-store");
  server.send(200, "application/json", s);
}

void setupHttp() {
  server.on("/", []() { server.send_P(200, "text/html", PAGE); });
  server.on("/api/status", []() { sendJson(statusJson()); });
  server.on("/api/cmd", []() { sendJson(runCommand(server.arg("c"))); });
  // Wygodne skróty REST
  server.on("/api/goto", []() {
    if (server.hasArg("nm")) sendJson(runCommand("L " + server.arg("nm")));
    else sendJson(runCommand("G " + server.arg("deg")));
  });
  server.on("/api/move", []() { sendJson(runCommand("M " + server.arg("deg"))); });
  server.on("/api/stop", []() { sendJson(runCommand("S")); });
  server.on("/api/setangle", []() { sendJson(runCommand("A " + server.arg("deg"))); });
  server.on("/api/calnm", []() { sendJson(runCommand("C " + server.arg("nm"))); });
  server.onNotFound([]() {
    if (server.method() == HTTP_OPTIONS) {
      server.sendHeader("Access-Control-Allow-Origin", "*");
      server.sendHeader("Access-Control-Allow-Private-Network", "true");
      server.sendHeader("Access-Control-Allow-Methods", "GET");
      server.send(204);
    } else server.send(404, "text/plain", "404");
  });
  server.begin();
}

void setupWifi() {
  WiFi.persistent(false);
  bool ok = false;
  if (strlen(WIFI_SSID) > 0) {
    WiFi.mode(WIFI_STA);
    WiFi.hostname(HOSTNAME);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    uint32_t t0 = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - t0 < 15000) { delay(100); handleInputs(); }
    ok = WiFi.status() == WL_CONNECTED;
  }
  if (ok) {
    ipText = WiFi.localIP().toString();
  } else {
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASS);
    ipText = "AP " + WiFi.softAPIP().toString();
  }
  MDNS.begin(HOSTNAME);
  MDNS.addService("http", "tcp", 80);
  Serial.println("{\"ip\":\"" + ipText + "\"}");
}

// ======================= SETUP / LOOP =======================

String serialLine;

void setup() {
  pinMode(PIN_STEP, OUTPUT); digitalWrite(PIN_STEP, LOW);
  pinMode(PIN_DIR, OUTPUT);
  pinMode(PIN_EN, OUTPUT); digitalWrite(PIN_EN, LOW);
#if USE_JOYSTICK
  pinMode(PIN_LEFT, INPUT_PULLUP); pinMode(PIN_RIGHT, INPUT_PULLUP);
  pinMode(PIN_UP, INPUT_PULLUP);   pinMode(PIN_DOWN, INPUT_PULLUP);
#else
  pinMode(PIN_ENC_A, INPUT_PULLUP); pinMode(PIN_ENC_B, INPUT_PULLUP);
  encState = (digitalRead(PIN_ENC_A) << 1) | digitalRead(PIN_ENC_B);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_A), encISR, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_ENC_B), encISR, CHANGE);
#endif
  Serial.begin(115200);
  loadSettings();
  g_pos = g_target = S.posSteps;
  writeDir(g_dir);
  setSpeedDeg(S.speedDeg);
  setAccelDeg(S.accelDeg);

  timer1_isr_init();
  timer1_attachInterrupt(onTimer);
  timer1_enable(TIM_DIV16, TIM_EDGE, TIM_LOOP);
  timer1_write(250);   // 20 kHz

  haveDisplay = initDisplay();
  if (haveDisplay) {
    display.clearDisplay(); display.setTextColor(SSD1306_WHITE);
    display.setCursor(0, 0); display.print("Obrotnica Sol'Ex");
    display.setCursor(0, 16); display.print("laczenie z Wi-Fi...");
    display.display();
  }
  setupWifi();
  setupHttp();
}

void loop() {
  handleInputs();
  server.handleClient();
  MDNS.update();

  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (serialLine.length()) Serial.println(runCommand(serialLine));
      serialLine = "";
    } else if (serialLine.length() < 64) serialLine += ch;
  }

  // drugi etap dojazdu (po przejechaniu o luz)
  if (finalPending && g_vel == 0 && g_target == g_pos) {
    finalPending = false;
    g_target = finalTarget;
  }

  // zapis pozycji/ustawień 1.5 s po zatrzymaniu
  static uint32_t tStop = 0;
  bool moving = isMoving();
  if (wasMoving && !moving) { tStop = millis(); settingsDirty = true; }
  wasMoving = moving;
  if (settingsDirty && !moving && millis() - tStop > 1500) saveSettings();

  static uint32_t tDraw = 0;
  if (millis() - tDraw > 150) { tDraw = millis(); drawDisplay(); }
}
