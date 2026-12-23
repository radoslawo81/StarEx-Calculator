# Obrotnica siatki Sol'Ex: ESP8266 + TMC2209 + joystick

Sterownik silnika krokowego do obracania siatki dyfrakcyjnej w Sol'Ex / Star'Ex. Kąt tarczy przelicza na długość fali z równania siatki (to samo podejście co w [kalkulatorze](../README.md)).

Szkic: `ObrotnicaSolEx/ObrotnicaSolEx.ino` (skompilowany bez błędów i ostrzeżeń dla płytki „NodeMCU 1.0 (ESP-12E Module)”, rdzeń ESP8266 3.1.2, w obu wariantach: joystick i enkoder).

## Co robi

- Kroki silnika generuje przerwanie timera (20 kHz) z rampą przyspieszania i hamowania, więc ruch jest płynny nawet podczas odświeżania OLED i obsługi Wi-Fi.
- Na OLED widać kąt tarczy, długość fali w środku kadru, rozmiar kroku i adres IP.
- Do każdej pozycji dojeżdża zawsze od strony mniejszego kąta (kasowanie luzu sprzęgła, domyślnie 0,3°), więc powtarzalność jest lepsza.
- Pozycja i ustawienia zapisują się w pamięci 1,5 s po zatrzymaniu, więc po wyłączeniu zasilania kąt się nie gubi. Warunek: nikt nie obróci siatki ręcznie przy wyłączonym silniku.
- Udostępnia API przez USB (Serial 115200) i przez Wi-Fi (HTTP/JSON) oraz prostą stronę sterowania pod `http://obrotnica.local`. To jest przygotowanie pod sterowanie z WebSpectrometer.

## Rozdzielczość

Silnik 0,9° × mikrokrok 1/64 daje 25 600 kroków na obrót, czyli 71,1 kroku na stopień (0,014°/krok). Przy siatce 2400 l/mm wokół 589 nm (~9,5 nm/°) jeden mikrokrok to ok. **0,13 nm**. Kadr Neptune-M ma ok. 21 nm, więc to wystarcza z dużym zapasem.

## Połączenia

### TMC2209 (tryb standalone, bez UART)

| TMC2209 | Podłącz do | Uwagi |
|---|---|---|
| VM (+VMOT) | +12 V zasilacza | **kondensator 100 µF/25 V tuż przy VM–GND** |
| GND (obok VM) | GND zasilacza 12 V | |
| VIO | 3V3 NodeMCU | logika 3,3 V |
| GND (obok VIO) | GND NodeMCU | **masa wspólna z zasilaczem 12 V** |
| STEP | D1 (GPIO5) | |
| DIR | D8 (GPIO15) | |
| EN | D0 (GPIO16) | LOW = silnik włączony |
| MS1 | GND | MS1=GND + MS2=3V3 daje **1/64** |
| MS2 | 3V3 | |
| SPREAD | niepodłączony / GND | stealthChop (cichy) |
| PDN/UART, RX, TX | niepodłączone | |
| 1A 1B / 2A 2B | cewki silnika | parę przewodów jednej cewki znajdziesz miernikiem (kilka Ω między nimi) |

### Joystick 5-kierunkowy (domyślnie)

| Joystick | NodeMCU |
|---|---|
| COM | GND |
| RHT (prawo) | D7 (GPIO13) |
| LFT (lewo) | D2 (GPIO4) |
| UP | D3 (GPIO0) |
| DWN | D4 (GPIO2) |
| MID | A0 **oraz rezystor 10 kΩ z A0 do 3V3** |
| SET, RST | niepodłączone |

ESP8266 ma mało wolnych pinów, dlatego środek joysticka czyta wejście analogowe A0 i potrzebuje jednego rezystora podciągającego. UP i DWN są na pinach rozruchowych, więc nie trzymaj joysticka wychylonego w momencie włączania zasilania lub resetu, bo płytka nie wystartuje. Jeśli kierunki nie zgadzają się z montażem, zamień piny w sekcji `// Piny` szkicu.

### Wariant z impulsatorem (enkoderem)

Ustaw `#define USE_JOYSTICK 0`.

| Enkoder | NodeMCU |
|---|---|
| 5V | **3V3** (nie 5 V, bo ESP8266 nie toleruje 5 V) |
| GND | GND |
| S1 | D2 |
| S2 | D7 |
| KEY | A0 (jeśli moduł nie ma rezystora na KEY, dodaj 10 kΩ do 3V3) |

Jeśli jeden „klik” robi dwa kroki albo pół kroku, zmień `ENC_TRANSITIONS_PER_DETENT` (4 albo 2).

### OLED

Jest na płytce: SDA = D5 (GPIO14), SCL = D6 (GPIO12), adres 0x3C (sprawdzone na płytce testowej).

### Zasilanie

- NodeMCU z USB-C (komputer lub ładowarka). Docelowo możesz zasilać z 12 V przez przetwornicę 5 V do pinu Vin.
- Silnik z zasilacza 12 V 2 A, przez VM sterownika.
- **Nigdy nie odłączaj ani nie podłączaj silnika przy włączonym 12 V.** To najczęstsza przyczyna spalenia TMC2209.

## Ustawienie prądu (Vref) przed pierwszym ruchem

Moduły TMC2209 typu stepstick mają zwykle rezystory pomiarowe 0,11 Ω. Wtedy I_rms ≈ 0,71 × Vref.

| Prąd silnika (RMS) | Vref |
|---|---|
| 0,8 A | 1,13 V |
| **1,0 A (zalecane na start)** | **1,41 V** |
| 1,2 A | 1,70 V |

Vref mierz miernikiem między potencjometrem (lub pinem Vref) a GND przy włączonym VIO i 12 V. Siatka to lekki ładunek, więc 1,0 A to i tak duży zapas. Jeśli silnik się mocno grzeje, zejdź do 0,8 A. Jeśli sprzedawca podaje inny wzór (inne Rsense), użyj jego wzoru.

## Arduino IDE

1. Preferencje → dodatkowe adresy płytek: `https://arduino.esp8266.com/stable/package_esp8266com_index.json`
2. Menedżer płytek: **esp8266 by ESP8266 Community**. Płytka: **NodeMCU 1.0 (ESP-12E Module)**.
3. Menedżer bibliotek: **Adafruit SSD1306** (dociągnie Adafruit GFX i BusIO).
4. W szkicu wpisz `WIFI_SSID` i `WIFI_PASS`. Bez nich płytka tworzy własną sieć **Obrotnica-SolEx** (hasło `spektrum123`, adres 192.168.4.1).
5. Wgraj. Port: Monitor portu szeregowego 115200, zakończenie linii „NL”.

## Pierwsze uruchomienie: kalibracja

1. Ustaw Vref i podłącz silnik (bez zasilania 12 V).
2. Włącz. Krótko PRAWO: tarcza powinna pokazywać większy kąt (dłuższe fale). Jeśli kręci odwrotnie, zmień `DIR_INVERT` na `true`.
3. **Kąt tarczy:** przytrzymaj ŚRODEK 1 s i wpisz joystickiem kąt odczytany z tarczy (PRAWO/LEWO zmienia, GÓRA/DÓŁ krok), a potem ŚRODEK krótko zatwierdza. Możesz też wysłać komendę `A 85.0`.
4. **Długość fali:** ustaw znaną linię (np. Hg 546,07 nm) na środku kadru w WebSpectrometer i wyślij `C 546.07`. Od tego momentu `L 656.28` jedzie wprost do Hα. Model to λ = 2·d·cos(17°)·sin(kąt + offset), a domyślny offset −37,9° pochodzi z pomiarów autora (Sol'Ex 2400 l/mm) przy 80,5°, 85° i 95°.
5. Opcjonalnie włącz limity, żeby siatka nie uderzyła w ramię: `LIM 40 120`.

## Sterowanie joystickiem

| Akcja | Efekt |
|---|---|
| PRAWO / LEWO krótko | jeden krok (0,02 / 0,05 / 0,1 / 0,5 / 1 / 5°) |
| PRAWO / LEWO przytrzymaj | ruch ciągły, przyspiesza z czasem; puszczenie = łagodne zatrzymanie |
| GÓRA / DÓŁ | większy / mniejszy krok (na OLED widać też odpowiednik w nm) |
| ŚRODEK krótko | STOP (w ruchu) albo zamiana dużej cyfry: kąt ↔ nm |
| ŚRODEK 1 s | tryb USTAW KĄT (wpisanie odczytu z tarczy) |

## API

Te same komendy przyjmuje port USB (jedna komenda w linii) i adres `http://obrotnica.local/api/cmd?c=...`. Każda odpowiedź to JSON ze stanem.

| Komenda | Działanie |
|---|---|
| `?` | stan (kąt, nm, nm/°, ruch, ustawienia) |
| `G 85.5` | jedź do kąta tarczy |
| `L 656.28` | jedź do długości fali (środek kadru) |
| `M -0.25` | ruch względny w stopniach |
| `S` | stop (z hamowaniem) |
| `A 85.0` | bieżąca pozycja = ten kąt na tarczy |
| `C 546.07` | ta linia jest teraz w środku kadru (kalibracja λ) |
| `E 0` / `E 1` | wyłącz / włącz silnik (po `E 0` trzeba ponownie ustawić kąt) |
| `B 0.3` | kasowanie luzu w stopniach (0 = wyłączone) |
| `V 8` | prędkość dojazdu °/s |
| `X 30` | przyspieszenie °/s² |
| `T -37.9` | offset θ ręcznie |
| `LIM 40 120` / `LIM OFF` | limity kąta |

Skróty HTTP: `/api/status`, `/api/goto?deg=85` lub `?nm=589`, `/api/move?deg=0.1`, `/api/stop`, `/api/setangle?deg=85`, `/api/calnm?nm=546.07`. Odpowiedzi mają nagłówki CORS.

**Uwaga dla WebSpectrometer:** strona na GitHub Pages działa po HTTPS, a przeglądarka blokuje z niej zapytania do `http://` w sieci lokalnej. Najprostsza integracja to Web Serial (USB, ten sam zestaw komend) albo przekazanie przez istniejący most Pythona (`bridge/` w [WebSpectrometer2.0](https://github.com/radoslawo81/WebSpectrometer2.0)).
