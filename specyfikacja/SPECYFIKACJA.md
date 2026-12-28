# Specyfikacja spektrometru Sol’Ex + Neptune-M

Stan na 28 grudnia 2026 · [English version](SPECIFICATION.en.md)

Zestaw to spektrograf Sol’Ex z siatką 2400 l/mm, kamerą Neptune-M i siatką obracaną silnikiem. Widzi zakres ok. 365–755 nm i osiąga szerokość linii (FWHM) do 0,019 nm. Widmo szersze niż jeden kadr (15–24 nm) powstaje z automatycznego skanu.

## Najważniejsze parametry

Spektrometr został rozłożony i złożony ponownie 28 grudnia 2026. Kolumna „Pomiar” mówi, które wartości sprawdzono już po złożeniu.

| Parametr | Wartość | Pomiar |
| --- | --- | --- |
| Zakres użyteczny | ok. 365–755 nm | 27.12, przed złożeniem |
| Zakres sprawdzony skanami po złożeniu | 400–718 nm | 28.12 |
| Najlepsza szerokość linii (FWHM) | 0,019 nm przy 693 i 703 nm | 28.12, neonówka |
| Najlepsza zdolność rozdzielcza (λ/FWHM) | ok. 37 000 przy 703 nm | wyliczona z pomiaru 28.12 |
| Szerokość kadru | 24 nm przy 366 nm, 22 nm przy 577 nm, 15 nm przy 750 nm | z równania siatki |
| Skala | 0,0079 / 0,0070 / 0,0048 nm na piksel (jak wyżej) | z równania siatki |
| Dokładność po dopasowaniu do linii neonu | ok. 0,005 nm | 28.12, kadry z co najmniej 3 liniami |
| Dokładność po automatycznym dopasowaniu do rtęci | ok. 0,02 nm | 28.12, świetlówka |
| Dokładność z samej obrotnicy | do ok. 0,8 nm | 28.12 |
| Skan 400–700 nm | 37 kadrów co 8 nm | 28.12 |

### Szerokość linii po złożeniu

Ostrość ustawiono na 577 nm, dlatego fiolet jest wyraźnie gorszy. Na brzegach kadru linie są ok. 2 razy szersze niż na środku.

| Linia (nm) | FWHM (nm) | Źródło |
| --- | --- | --- |
| Hg 404,66 | 0,145 | świetlówka |
| Hg 435,83 | 0,042–0,054 | świetlówka |
| Hg 546,07 | 0,029–0,038 | świetlówka |
| Hg 577 | 0,027–0,033 | świetlówka |
| Ne 640 | 0,032 | neonówka |
| Ne 672 | 0,023 | neonówka |
| Ne 703 | 0,019 | neonówka |

Z osobną ostrością dla niebieskiego linia 404,66 nm miała 27 grudnia 0,083 nm.

## Optyka i mechanika

Optyka pochodzi z [zestawu optycznego Sol’Ex firmy Shelyak](https://shelyak.com/produit/kit-optique-solex/?lang=en).

| Element | Dane |
| --- | --- |
| Szczelina | odblaskowa, 10 µm × 4,5 mm (według Shelyak) |
| Kolimator | dublet 25,4 mm, f = 80 mm (kod OP0176) |
| Siatka | holograficzna, 2400 l/mm, 25 × 25 mm |
| Obiektyw kamery | dublet 25,4 mm, f = 125 mm (kod OP0181; z pomiarów wychodzi 124–127 mm) |
| Kąt między ramionami | 34° |
| Ostrość | helikal kamery z podziałką co 0,1; obecny odczyt 2,6 (ostrość na 577 nm) |
| Wejście światła | nosek 1,25" przed szczeliną, bez światłowodu |

![Schemat rozstawienia elementów](schemat_2400.png)

Schemat pokazuje ustawienie siatki na okolice Hα (kadr 647–666 nm). Światłowód jest opcjonalny, w obecnym zestawie go nie ma.

## Kamera Player One Neptune-M

| Parametr | Dane producenta |
| --- | --- |
| Matryca | Sony IMX178, mono, 1/1,8", 7,4 × 5,0 mm |
| Rozdzielczość | 3096 × 2078 px (6,4 Mpx), piksel 2,4 µm |
| Przetwornik | 14 bitów |
| Czas naświetlania | 32 µs – 2000 s |
| Szczytowa wydajność kwantowa | ok. 80% |
| Migawka | krocząca (rolling shutter) |
| Szybkość | do 60 kl./s (10 bitów) |
| Złącze danych | USB 3.0 / USB 2.0 |
| Mocowanie | 1,25" i M42 × 0,75; odległość do matrycy 12,5 mm |
| Wymiary i masa | średnica 66 mm, 180 g |

Źródło: [karta kamery w Astronomy Plus](https://astronomyplus.com/products/player-one-neptune-m-usb3-0-mono-camera-neptune-m).

Własne pomiary z 27 grudnia 2026 (28 °C) zgadzają się z danymi producenta: 15 tys. e⁻ i szum 2,2–1,3 e⁻.

| Wzmocnienie | Szum odczytu | Pełna skala | Zakres dynamiczny piksela |
| --- | --- | --- | --- |
| 0 | 2,2 e⁻ | 15 300 e⁻ | ok. 6800:1 |
| 100 | 1,8 e⁻ | 4950 e⁻ | ok. 2700:1 |
| 200 | 1,5 e⁻ | 1530 e⁻ | ok. 1040:1 |
| 300 | 1,3 e⁻ | 460 e⁻ | ok. 350:1 |

Liniowość wynosi ok. ±2%, razem z wahaniami żarówki użytej do pomiaru.

## Obrotnica siatki

Silnik obraca siatkę bezpośrednio, przez sprzęgło bezluzowe. Jeden mikrokrok przesuwa widmo o ok. 0,13 nm przy 589 nm.

| Element | Dane |
| --- | --- |
| Silnik | NEMA17 42HAP48BL4, 0,9° na krok, 0,55 N·m, 1,7 A |
| Sterownik silnika | TMC2209, podział kroku 1/64, bez UART |
| Rozdzielczość napędu | 25 600 mikrokroków na obrót, 0,014° na mikrokrok |
| Płytka sterująca | ESP8266 NodeMCU V3 z ekranem OLED 0,96" i USB-C |
| Obsługa | enkoder z przyciskiem, strona WWW, API przez Wi-Fi i USB |
| Zasilanie silnika | 12 V; zalecany zasilacz 2 A |
| Prędkość i przyspieszenie | 2°/s, 10°/s² (przy 10°/s silnik gubił kroki) |
| Kasowanie luzu | 2°, dojazd zawsze od strony mniejszego kąta |
| Powrót do tej samej pozycji | ok. 0,07 nm (28.12) |
| Zakres obrotu | 360°, bez kolizji |

Połączenia i lista komend są w [opisie obrotnicy](../obrotnica/README.md).

## Oprogramowanie

| Program | Rola |
| --- | --- |
| [WebSpectrometer2.0](https://radoslawo81.github.io/WebSpectrometer2.0/), wersja 2.14.1 | podgląd widma, kalibracja, automatyczny skan i sklejanie kadrów, pochylenie linii; działa w Chrome |
| Mostek Player One (Python) | przekazuje 16-bitowe klatki z kamery do przeglądarki; działa na macOS i Windows |
| ObrotnicaSolEx | program sterownika silnika na ESP8266 |
| [Kalkulator Star’Ex / Lab’Ex](https://radoslawo81.github.io/StarEx-Calculator/) | obliczenia geometrii, zakresu kadru i rozdzielczości |

## Źródła światła

| Źródło | Zastosowanie | Sprawdzone ustawienia |
| --- | --- | --- |
| Świetlówka kompaktowa | linie rtęci 404,66, 435,83, 546,07, 576,96 i 579,07 nm; ostrość i skala | 100 ms, wzmocnienie 0 |
| Neonówka Unitra TS 220 | linie neonu, skala w czerwieni | 2 s, wzmocnienie 100 |
| Lampa UV-C (rtęciowa) | linia 365 nm, granica fioletu; wymaga osłony oczu i skóry | 100 ms, wzmocnienie 0 |
| Żarówka 40 W | widmo ciągłe, przybliżona czułość | 6 s, wzmocnienie 100 |
| Żarówka 25 W z lampy terraryjnej | widmo ciągłe; nie nadaje się na wzorzec czułości | 2 s, wzmocnienie 100 |

Ustawienia świetlówki i neonówki sprawdzono 28 grudnia, pozostałe dzień wcześniej, przed ponownym złożeniem.

## Ustawienia robocze po złożeniu

| Ustawienie | Wartość |
| --- | --- |
| Pasek odczytu | Size Y 40, Start Y 384 |
| Odbij poziomo | włączone |
| Skan świetlówki | krok 8 nm, postój 3 s |
| Skan neonówki | krok 8 nm, postój 6 s |

## Ograniczenia

- **Jedna ostrość nie obejmuje całego zakresu.** Ostry fiolet wymaga osobnego skanu z inną ostrością.
- **Powyżej ok. 700 nm pojawia się drugi rząd widma.** Linia 365 nm daje fałszywą linię przy 730 nm. Pomaga żółty lub czerwony filtr przed szczeliną.
- **Czułość zależy od barwy.** Jest największa przy ok. 480 nm, a przy 700 nm spada do ok. 20%. To wartości przybliżone, a wykresy nie są o nie skorygowane.
- **Po każdym wyłączeniu zasilania obrotnicy** trzeba na nowo ustawić jej skalę na znanej linii.
