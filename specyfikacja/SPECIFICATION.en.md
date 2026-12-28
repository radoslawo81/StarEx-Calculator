# Sol’Ex + Neptune-M spectrometer specification

As of 28 December 2026 · [Wersja polska](SPECYFIKACJA.md)

The instrument is a Sol’Ex spectrograph with a 2400 l/mm grating, a Neptune-M camera and a motor-driven grating. It covers about 365–755 nm and reaches a line width (FWHM) of 0.019 nm. A spectrum wider than one frame (15–24 nm) is built by an automatic scan.

## Key parameters

The spectrometer was taken apart and reassembled on 28 December 2026. The “Measured” column shows which values have been checked since then.

| Parameter | Value | Measured |
| --- | --- | --- |
| Usable range | approx. 365–755 nm | 27 Dec, before reassembly |
| Range checked by scans after reassembly | 400–718 nm | 28 Dec |
| Best line width (FWHM) | 0.019 nm at 693 and 703 nm | 28 Dec, neon lamp |
| Best resolving power (λ/FWHM) | approx. 37,000 at 703 nm | calculated from the 28 Dec measurement |
| Frame width | 24 nm at 366 nm, 22 nm at 577 nm, 15 nm at 750 nm | from the grating equation |
| Scale | 0.0079 / 0.0070 / 0.0048 nm per pixel (same wavelengths) | from the grating equation |
| Accuracy after fitting to neon lines | approx. 0.005 nm | 28 Dec, frames with at least 3 lines |
| Accuracy after the automatic mercury fit | approx. 0.02 nm | 28 Dec, fluorescent lamp |
| Accuracy from the turntable alone | within approx. 0.8 nm | 28 Dec |
| 400–700 nm scan | 37 frames, 8 nm apart | 28 Dec |

### Line width after reassembly

The focus was set at 577 nm, so the violet end is clearly worse. Lines at the edges of a frame are about twice as wide as in the centre.

| Line (nm) | FWHM (nm) | Source |
| --- | --- | --- |
| Hg 404.66 | 0.145 | fluorescent lamp |
| Hg 435.83 | 0.042–0.054 | fluorescent lamp |
| Hg 546.07 | 0.029–0.038 | fluorescent lamp |
| Hg 577 | 0.027–0.033 | fluorescent lamp |
| Ne 640 | 0.032 | neon lamp |
| Ne 672 | 0.023 | neon lamp |
| Ne 703 | 0.019 | neon lamp |

With a separate focus setting for blue, the 404.66 nm line measured 0.083 nm on 27 December.

## Optics and mechanics

The optics come from the [Shelyak Sol’Ex optical kit](https://shelyak.com/produit/kit-optique-solex/?lang=en).

| Component | Details |
| --- | --- |
| Slit | reflective, 10 µm × 4.5 mm (according to Shelyak) |
| Collimator | doublet, 25.4 mm, f = 80 mm (code OP0176) |
| Grating | holographic, 2400 l/mm, 25 × 25 mm |
| Camera lens | doublet, 25.4 mm, f = 125 mm (code OP0181; measurements give 124–127 mm) |
| Angle between the arms | 34° |
| Focus | camera helical focuser with a scale marked every 0.1; current reading 2.6 (focused at 577 nm) |
| Light input | 1.25" nosepiece in front of the slit, no optical fibre |

![Layout of the components](layout_2400.en.png)

The drawing shows the grating set near Hα (647–666 nm frame). The fibre is optional and is not fitted in the current setup.

## Player One Neptune-M camera

| Parameter | Manufacturer’s data |
| --- | --- |
| Sensor | Sony IMX178, mono, 1/1.8", 7.4 × 5.0 mm |
| Resolution | 3096 × 2078 px (6.4 MP), 2.4 µm pixels |
| ADC | 14-bit |
| Exposure time | 32 µs – 2000 s |
| Peak quantum efficiency | approx. 80% |
| Shutter | rolling |
| Frame rate | up to 60 fps (10-bit) |
| Data port | USB 3.0 / USB 2.0 |
| Mount | 1.25" and M42 × 0.75; back focus 12.5 mm |
| Size and weight | 66 mm diameter, 180 g |

Source: [camera page at Astronomy Plus](https://astronomyplus.com/products/player-one-neptune-m-usb3-0-mono-camera-neptune-m).

My own measurements from 27 December 2026 (28 °C) agree with the manufacturer’s data: 15k e⁻ and a read noise of 2.2–1.3 e⁻.

| Gain | Read noise | Full scale | Dynamic range per pixel |
| --- | --- | --- | --- |
| 0 | 2.2 e⁻ | 15,300 e⁻ | approx. 6800:1 |
| 100 | 1.8 e⁻ | 4950 e⁻ | approx. 2700:1 |
| 200 | 1.5 e⁻ | 1530 e⁻ | approx. 1040:1 |
| 300 | 1.3 e⁻ | 460 e⁻ | approx. 350:1 |

Linearity is about ±2%, including the drift of the bulb used for the measurement.

## Grating turntable

The motor turns the grating directly, through a zero-backlash coupling. One microstep shifts the spectrum by about 0.13 nm at 589 nm.

| Component | Details |
| --- | --- |
| Motor | NEMA17 42HAP48BL4, 0.9° per step, 0.55 N·m, 1.7 A |
| Motor driver | TMC2209, 1/64 microstepping, no UART |
| Drive resolution | 25,600 microsteps per turn, 0.014° per microstep |
| Controller board | ESP8266 NodeMCU V3 with a 0.96" OLED display and USB-C |
| Controls | rotary encoder with a button, web page, API over Wi-Fi and USB |
| Motor supply | 12 V; 2 A power supply recommended |
| Speed and acceleration | 2°/s, 10°/s² (the motor lost steps at 10°/s) |
| Backlash compensation | 2°, always approaching from the smaller angle |
| Return to the same position | approx. 0.07 nm (28 Dec) |
| Rotation range | 360°, no collisions |

Wiring and the command list are in the [turntable description](../obrotnica/README.md) (in Polish).

## Software

| Program | Role |
| --- | --- |
| [WebSpectrometer2.0](https://radoslawo81.github.io/WebSpectrometer2.0/), version 2.14.1 | spectrum view, calibration, automatic scan and frame stitching, line tilt; runs in Chrome |
| Player One bridge (Python) | passes 16-bit camera frames to the browser; runs on macOS and Windows |
| ObrotnicaSolEx | motor controller firmware for the ESP8266 |
| [Star’Ex / Lab’Ex calculator](https://radoslawo81.github.io/StarEx-Calculator/) | geometry, frame coverage and resolution calculations |

## Light sources

| Source | Use | Tested settings |
| --- | --- | --- |
| Compact fluorescent lamp | mercury lines 404.66, 435.83, 546.07, 576.96 and 579.07 nm; focus and scale | 100 ms, gain 0 |
| Unitra TS 220 neon lamp | neon lines, scale in the red | 2 s, gain 100 |
| UV-C lamp (mercury) | 365 nm line, violet limit; eye and skin protection required | 100 ms, gain 0 |
| 40 W incandescent bulb | continuous spectrum, approximate sensitivity | 6 s, gain 100 |
| 25 W bulb from a terrarium lamp | continuous spectrum; not suitable as a sensitivity reference | 2 s, gain 100 |

The fluorescent and neon lamp settings were checked on 28 December, the others a day earlier, before reassembly.

## Working settings after reassembly

| Setting | Value |
| --- | --- |
| Readout strip | Size Y 40, Start Y 384 |
| Horizontal flip | on |
| Fluorescent lamp scan | 8 nm step, 3 s dwell |
| Neon lamp scan | 8 nm step, 6 s dwell |

## Limitations

- **One focus setting does not cover the whole range.** A sharp violet end needs a separate scan with a different focus.
- **The second diffraction order appears above approx. 700 nm.** The 365 nm line produces a false line at 730 nm. A yellow or red filter in front of the slit helps.
- **Sensitivity depends on colour.** It peaks at about 480 nm and falls to about 20% at 700 nm. These values are approximate, and the plots are not corrected for them.
- **After every power-off of the turntable** its scale has to be set again on a known line.
