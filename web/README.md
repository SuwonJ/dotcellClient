# DotCell web demonstrator

Desktop-oriented static web UI for the DotCell 4-cell mechanical braille prototype.

## Demo modes
- **Web Serial hardware mode:** Chrome/Edge-class browser → USB serial or OS-exposed Bluetooth SPP serial port → Arduino Nano at 9600 baud.
- **Simulation mode:** Runs the same document transfer flow without hardware and exposes a simulated IR page-advance button.

## Protocol
The web client uses the same document format as Android:
`B,<id>,<count>` → one or more `D,<id>,<offset>,<hex>` → `E,<id>`.

The current firmware additionally broadcasts `PAGE,<current>,<total>,<changed-motors>` after page 1 is committed and after each IR-triggered page advance, allowing the browser to follow the physical display.

## Limits
- 512 translated 6-dot cells / 128 physical pages.
- Korean translation mirrors the Android demo engine and is not a complete certified Korean braille transcriber.
- Web Serial requires a compatible Chromium-based desktop browser and a secure context (GitHub Pages is HTTPS).
