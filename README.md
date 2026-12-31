<!--
  Author: TK-Developer-OSS
-->
# EngineSim

**Watch a four-stroke engine breathe, burn and turn, in your browser.**

English | [日本語](README.ja.md)

EngineSim computes the gas flow, combustion and mechanics of a four-stroke engine and shows them in 3D. Tens of thousands of gas particles run on your GPU. They push the pistons, and that push turns the crankshaft.

![A 1.6 L twin-cam four at 7,410 rpm, shown at 1/200 of real time](docs/images/engine.jpg)

> This is a development version. The interface is in Japanese. To read it in English, open `index.html` in Chrome, right-click the page and choose **Translate to English**.

## What it does

- **Shows the inside of a running engine.** Intake, compression, combustion and exhaust are visible as moving gas, coloured by mixture and temperature.
- **Slows time down**, from real time to 1/1000.
- **Lets you change the parts.** Bore, stroke, compression ratio, cams, valves, springs, ports (including swirl and tumble), throttles, air cleaner, exhaust manifold, catalyst, silencer, flywheel, piston rings, cooling and oil.
- **Covers many layouts.** Inline 1, 3, 4 and 6, V6 to V12, flat 4 and 6, H16, and 7- or 9-cylinder radial. SOHC, DOHC (including 5 valves), OHV and side valve.
- **Covers many fuel and ignition systems.** Port injection, direct injection and carburettors. Points, CDI and direct ignition. Turbochargers with air or water intercoolers.
- **Lets you change the air.** Air temperature (-20 to 45 °C), altitude (0 to 3,000 m), and ram air at up to 300 km/h. In cold air, part of the fuel stays liquid, and that is computed too.
- **Has an ECU you can tune.** Fuel, ignition and target mixture maps, with O2, exhaust temperature and knock sensors. It can also tune its own maps while running.
- **Measures the result.** Torque and power curves, cylinder pressure and exhaust temperature, a tachometer, and gauges for water and oil temperature, oil pressure, boost and air/fuel ratio. Peak power is also measured while free revving.
- **Shows what goes wrong.** Knock, misfire, valve float, bent valves, a blown head gasket, stalling.
- **Makes sound.** The exhaust and intake sounds come from the computed flow.
- **Includes presets.** Typical road engines and competition builds. You can save your own and exchange them as files.

## Quick start

You need **Chrome or Edge** and a **GPU with WebGPU support**. There is nothing to install or build.

1. Download the repository with **Code → Download ZIP**, and extract it.
2. On Windows with Chrome, double-click `start.cmd`. On other systems, open `index.html` in the browser.
3. Pick an engine from **プリセット** (Preset), and move **スロットル開度** (Throttle).

- **タイムスケール** (Time scale) slows the engine down.
- **外気温** (Air temperature) and **標高** (Altitude) change the intake air. The simulator opens at -10 °C and sea level, conditions that favour high power.
- **レーシング** (Racing) is free revving without load. Hold the space bar to open the throttle.
- Drag to rotate the view, Shift + drag to move it, and use the wheel to zoom.

`start.cmd` starts with the sound on. It also writes a log of your operations to the `log` folder on your own computer. The log is not sent anywhere.

## How accurate is it?

It is for learning and for fun. Do not use it to decide how to build or tune a real engine.

Many dimensions in the presets are estimates, chosen to be plausible or to match published power figures. The competition presets do not reproduce any particular car. The models, assumptions and known differences are in [docs/model.md](docs/model.md) (Japanese).

Examples of computed full-throttle power at sea level (1 PS = 0.986 hp). To compare with catalogue figures, set the air temperature to 25 °C.

| Preset | Speed | 25 °C | -10 °C |
|---|---|---|---|
| T社 1-N-NA (1.5 L) | 6,000 rpm | 106 PS | 110 PS |
| N社 SR-T (2.0 L turbo) | 6,000 rpm | 198 PS | 220 PS |
| T社 4-A-NA 20V competition (1.6 L) | 10,500 rpm | 229 PS | 253 PS |
| T社 3-S-NA touring car (2.0 L, ram air at 300 km/h) | 8,450 rpm | 278 PS | 302 PS |

For the naturally aspirated competition presets, the gain in cold air is larger than the usual power correction formula gives (about 6 %).

## Tests

With Node.js:

```
node --test test/gas.test.js test/engine.test.js test/cards.test.js
node --test test/params.test.js
```

## Names and trademarks

EngineSim is an independent project. It is not affiliated with, sponsored by or endorsed by any engine or vehicle maker, parts maker or racing organisation.

Preset names such as "T社 1-N-NA" (company T) are shortened labels, not product names. The presets are based on published figures and on estimates. No manufacturer's logos, drawings or data files are included. Any company, product and series names that appear are trademarks or registered trademarks of their respective owners.

## License

[MIT License](LICENSE).

By TK-Developer-OSS. Coded with Claude Code.
