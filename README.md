# Drone Show Portrait

**Drone Show Portrait** is a standalone, zero-dependency web application that runs 100% client-side in the browser. Drop or select any photo or picture, optionally enter a display name, and watch thousands of full-colour glowing sky drones launch from behind a city skyline to assemble your entire picture in real time—complete with celebratory fireworks and a procedural Web Audio firecracker synthesiser.

- **Live Demo (Vercel):** https://drone-show-portrait-pi.vercel.app
- **Offline Ready:** Open `index.html` directly via `file://` with zero build tools, zero npm packages, and zero network requests.

## Features

- **Zero Backend & Total Privacy:** Image processing happens entirely in browser memory using `FileReader` and HTML5 `<canvas>` `ImageData`. Your photo never leaves your device.
- **Whole-Picture & Full-Colour Drone Rendering:** Preserves the entire uploaded photo or picture (people, pets, landscapes, objects, or transparent PNGs) without cropping to a bust or removing non-human subjects. Luminance-preserving RGB exposure normalisation and LED saturation boosting (`rgb(r, g, b)`) keep skin tones, skies, clothing, and scenery vivid against the night sky.
- **Client-Side Image-to-Drone Pipeline:**
  1. **Proportional Scaling & Alpha Preservation:** Scales the whole image proportionally to a crisp working buffer while respecting PNG transparency when present.
  2. **Exposure & Gamma Normalisation:** Stretches active luminance (`2nd`–`98.5th` percentile) and normalises mid-tone brightness while scaling R, G, and B channels proportionally.
  3. **Detail Emphasis & Hexagonal Spatial Packing:** Computes adaptive drone spacing and places drones via a 2D spatial hash grid across the outer frame/outline, high-contrast detail ridges (faces, eyes, edges), full-scene hexagonal fill, and optional sky lettering.
- **Realistic Night Atmosphere, Fireworks & Web Audio Synth:** Multi-stop twilight sky with drifting clouds and stars, a 3-layer city skyline with pulsing aviation beacons, live rippled harbour water reflections, streaking fireworks with sky flash, and a synthesised Web Audio firecracker engine.
- **URL Sharing & PNG Export:** Supports optional `?photo=<url>&name=<text>` query parameters and one-click PNG export.

## Running Locally

1. Download or clone this repository (or extract `drone-show-portrait.zip`).
2. Double-click `index.html` to open it directly in any modern browser (`file://`), **or** serve the folder locally:
   ```bash
   python -m http.server 8080
   ```
3. Click **Choose a photo** or drag and drop any image onto the browser window.

## Repository Files

- `index.html` — Semantic HTML5 entry point, welcome overlay, and auto-hiding control bar.
- `style.css` — Responsive dark-mode glassmorphism styling and mobile touch targets.
- `drone-show.js` — Client-side computer vision, spatial hash drone placement, 60 fps canvas engine, fireworks, and Web Audio synthesiser.
- `README.md` — Project overview and documentation.
- `LICENSE` — MIT License (with Apache-2.0 attribution for Material Icons).
- `.gitignore` — Standard ignore rules including `*.zip`.

## License

MIT License — Copyright (c) 2026 Ojus Wankhede. See [LICENSE](LICENSE) for details.
