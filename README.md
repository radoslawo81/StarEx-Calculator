# Star'Ex / Lab'Ex Spectroscope Calculator

**🔗 Aplikacja / App: https://radoslawo81.github.io/StarEx-Calculator/**

[Polski](#polski) · [English](#english)

---

## Polski

Interaktywny kalkulator spektroskopu z siatką dyfrakcyjną o stałym kącie między ramionami (Sol'Ex, Star'Ex, Lab'Ex i podobne konstrukcje DIY). Działa w całości w przeglądarce, bez instalacji i bez serwera.

### Co liczy

- **Kąty siatki** z równania siatki dla wybranej długości fali, rzędu dyfrakcji i kąta między ramionami.
- **Dyspersję liniową** (nm/mm, nm/px) i zakres widma mieszczący się na matrycy.
- **Obraz szczeliny** z uwzględnieniem powiększenia anamorficznego, **próbkowanie matrycy** (px na FWHM).
- **Limit dyfrakcyjny** siatki, oświetloną szerokość siatki i wypadkową **rozdzielczość (FWHM)** z mnożnikiem aberracji.
- **Symulator widma na żywo**: widma referencyjne (dublet Na, żółty dublet Hg, H-α + [N II], [O III] + H-β, świetlówka CFL, lampa neonowa, Słońce, biała dioda LED, lampa UVC) w kadrze matrycy.
- **Plan skanowania pełnego widma**: liczba kadrów i kąty siatki dla zadanego zakresu i zakładki (overlap).
- **Szybkie porównanie konfiguracji** (siatki, szczeliny, ogniskowe).

Ustawienia są zapamiętywane w przeglądarce (localStorage). Przycisk „Przywróć mój zestaw” wraca do konfiguracji Sol'Ex 2400 l/mm / 10 µm / 80–125 mm z kamerą Player One Neptune-M.

### Uruchomienie lokalne

To jeden plik HTML: wystarczy otworzyć `index.html` w przeglądarce. Style ładowane są z CDN Tailwind, a czcionki z Google Fonts, więc do poprawnego wyglądu potrzebny jest internet.

### Obrotnica siatki (Arduino)

W folderze [`obrotnica/`](obrotnica/) jest szkic Arduino (ESP8266 NodeMCU + TMC2209 + joystick/enkoder + OLED) do obracania siatki silnikiem krokowym, z opisem połączeń, kalibracji i API (USB/Wi-Fi). Opis jest po polsku.

### Specyfikacja spektrometru

Pełna specyfikacja mojego zestawu Sol'Ex 2400 l/mm + Neptune-M (parametry, optyka, kamera, obrotnica, ustawienia): [`specyfikacja/SPECYFIKACJA.md`](specyfikacja/SPECYFIKACJA.md).

### Powiązane projekty

- [WebSpectrometer2.0](https://github.com/radoslawo81/WebSpectrometer2.0): przeglądarkowy spektrometr do rejestracji i kalibracji widm.

### Licencja

MIT, zobacz [LICENSE](LICENSE).

---

## English

An interactive calculator for diffraction-grating spectroscopes with a fixed angle between the arms (Sol'Ex, Star'Ex, Lab'Ex and similar DIY builds). It runs entirely in the browser, with no install and no server. The user interface is in Polish.

### What it computes

- **Grating angles** from the grating equation for a chosen wavelength, diffraction order and deviation angle between the arms.
- **Linear dispersion** (nm/mm, nm/px) and the spectral span that fits on the sensor.
- **Slit image** including anamorphic magnification, and **sensor sampling** (px per FWHM).
- The grating's **diffraction limit**, illuminated grating width and the resulting **resolution (FWHM)** with an aberration factor.
- **Live spectrum simulator**: reference spectra (Na doublet, yellow Hg doublet, H-α + [N II], [O III] + H-β, CFL, neon lamp, the Sun, white LED, UVC lamp) as they fall on the sensor frame.
- **Full-spectrum scan plan**: number of frames and grating angles for a given range and overlap.
- **Quick configuration comparison** (gratings, slits, focal lengths).

Settings are kept in the browser (localStorage). The "Przywróć mój zestaw" button restores the Sol'Ex 2400 l/mm / 10 µm / 80–125 mm setup with a Player One Neptune-M camera.

### Running locally

It is a single HTML file: open `index.html` in a browser. Styles come from the Tailwind CDN and fonts from Google Fonts, so an internet connection is needed for the intended look.

### Grating turntable (Arduino)

The [`obrotnica/`](obrotnica/) folder holds an Arduino sketch (ESP8266 NodeMCU + TMC2209 + joystick/encoder + OLED) that turns the grating with a stepper motor, with wiring, calibration and API (USB/Wi-Fi) notes. The description is in Polish.

### Spectrometer specification

Full specification of my Sol'Ex 2400 l/mm + Neptune-M setup (parameters, optics, camera, turntable, settings): [`specyfikacja/SPECIFICATION.en.md`](specyfikacja/SPECIFICATION.en.md).

### Related projects

- [WebSpectrometer2.0](https://github.com/radoslawo81/WebSpectrometer2.0): a browser spectrometer for capturing and calibrating spectra.

### License

MIT, see [LICENSE](LICENSE).
