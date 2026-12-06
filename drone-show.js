(() => {
  'use strict';

  // =========================================================================
  // 1. DOM REFERENCES & APPLICATION STATE
  // =========================================================================
  const canvas = document.getElementById('skyCanvas');
  const ctx = canvas.getContext('2d', { alpha: false });

  const welcomeOverlay = document.getElementById('welcomeOverlay');
  const uploadZone = document.getElementById('uploadZone');
  const choosePhotoBtn = document.getElementById('choosePhotoBtn');
  const photoInput = document.getElementById('photoInput');
  const nameInput = document.getElementById('nameInput');
  const welcomeError = document.getElementById('welcomeError');
  const resumeRow = document.getElementById('resumeRow');
  const resumeShowBtn = document.getElementById('resumeShowBtn');
  const dropOverlay = document.getElementById('dropOverlay');
  const statusToast = document.getElementById('statusToast');

  const controlBar = document.getElementById('controlBar');
  const btnNewPhoto = document.getElementById('btnNewPhoto');
  const btnEditName = document.getElementById('btnEditName');
  const btnReplay = document.getElementById('btnReplay');
  const btnFireworks = document.getElementById('btnFireworks');
  const btnSound = document.getElementById('btnSound');
  const iconSoundOn = document.getElementById('iconSoundOn');
  const iconSoundOff = document.getElementById('iconSoundOff');
  const btnExport = document.getElementById('btnExport');
  const btnHome = document.getElementById('btnHome');

  const namePopover = document.getElementById('namePopover');
  const nameEditForm = document.getElementById('nameEditForm');
  const inlineNameInput = document.getElementById('inlineNameInput');
  const cancelNameBtn = document.getElementById('cancelNameBtn');

  const state = {
    W: window.innerWidth,
    H: window.innerHeight,
    dpr: Math.min(window.devicePixelRatio || 1, 2),
    horizon: window.innerHeight * 0.905,

    // Offscreen skyline, atmospheric clouds, reflection buffer & stars
    skylineCanvas: document.createElement('canvas'),
    waterMaskCanvas: document.createElement('canvas'),
    reflectionCanvas: document.createElement('canvas'),
    clouds: [],
    beacons: [],
    stars: [],
    shootingStars: [],
    nextShootingStarAt: 0,
    skyFlash: { alpha: 0, x: 0, y: 0, color: '#ffffff' },

    // Loaded portrait & CV data
    loadedImg: null,
    processed: null,
    displayName: '',

    // Active drones & animation timing
    drones: [],
    nameDrones: [],
    showStartTime: 0,
    isShowingPortrait: false,

    // Fireworks & visual toggles
    fireworksEnabled: true,
    soundEnabled: true,
    rockets: [],
    sparks: [],
    nextFireworkAt: 0,

    // UI idle auto-hide timer
    idleTimer: null,
    dragDepth: 0
  };

  // =========================================================================
  // 2. MATH & COLOUR HELPERS
  // =========================================================================
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function percentile(values, p) {
    if (!values.length) return 0;
    const sorted = Float32Array.from(values).sort();
    const idx = clamp((sorted.length - 1) * p, 0, sorted.length - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    if (lo === hi) return sorted[lo];
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  }

  function createSeededRng(seed) {
    let s = (seed >>> 0) || 1337;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  // Boosts RGB colour for realistic night-sky drone LEDs while keeping natural
  // warm skin hues, tinted clothing colours, and bright hair highlights intact.
  function boostDroneColor(r, g, b, isMonochrome, lumBoost) {
    if (isMonochrome) {
      const v = clamp(Math.round(((r + g + b) / 3) * (1.05 + lumBoost * 0.12) + 10), 26, 255);
      const hot = clamp(Math.round(v + (255 - v) * 0.42), 60, 255);
      return {
        r: v,
        g: v,
        b: v,
        lumNorm: v / 255,
        rgbStr: `rgb(${v}, ${v}, ${v})`,
        hotRgbStr: `rgb(${hot}, ${hot}, ${hot})`
      };
    }

    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const satBoost = 1.28;

    let rr = lum + (r - lum) * satBoost;
    let gg = lum + (g - lum) * satBoost;
    let bb = lum + (b - lum) * satBoost;

    // Preserve shadow hue without washing blacks out to grey
    const lift = 1 + lumBoost * 0.15;
    rr = Math.pow(clamp(rr / 255, 0, 1), 0.88) * 255 * lift;
    gg = Math.pow(clamp(gg / 255, 0, 1), 0.88) * 255 * lift;
    bb = Math.pow(clamp(bb / 255, 0, 1), 0.88) * 255 * lift;

    const R = clamp(Math.round(rr), 20, 255);
    const G = clamp(Math.round(gg), 20, 255);
    const B = clamp(Math.round(bb), 20, 255);

    // Incandescent pinpoint center blends slightly toward warm/white core
    const hotR = clamp(Math.round(R + (255 - R) * 0.46), 55, 255);
    const hotG = clamp(Math.round(G + (255 - G) * 0.46), 55, 255);
    const hotB = clamp(Math.round(B + (255 - B) * 0.46), 55, 255);
    const lumNorm = clamp((0.299 * R + 0.587 * G + 0.114 * B) / 255, 0.08, 1);

    return {
      r: R,
      g: G,
      b: B,
      lumNorm,
      rgbStr: `rgb(${R}, ${G}, ${B})`,
      hotRgbStr: `rgb(${hotR}, ${hotG}, ${hotB})`
    };
  }

  // =========================================================================
  // 3. WEB AUDIO SYNTHESISER (ZERO EXTERNAL AUDIO FILES)
  // =========================================================================
  const SoundSynth = (() => {
    let audioCtx = null;
    let noiseBuffer = null;

    function ensureContext() {
      if (!state.soundEnabled) return null;
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;

      if (!audioCtx) {
        audioCtx = new AudioCtor();
        // Pre-build 1.5 seconds of white noise for explosions & crackles
        const len = Math.floor(audioCtx.sampleRate * 1.5);
        noiseBuffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
        const data = noiseBuffer.getChannelData(0);
        for (let i = 0; i < len; i++) {
          data[i] = Math.random() * 2 - 1;
        }
      }

      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    }

    function playLaunch() {
      const ac = ensureContext();
      if (!ac || ac.state !== 'running') return;

      const now = ac.currentTime;
      const src = ac.createBufferSource();
      src.buffer = noiseBuffer;

      const filter = ac.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.setValueAtTime(3.2, now);
      filter.frequency.setValueAtTime(380, now);
      filter.frequency.exponentialRampToValueAtTime(1600, now + 0.38);

      const gain = ac.createGain();
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.035, now + 0.06);
      gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.42);

      src.connect(filter);
      filter.connect(gain);
      gain.connect(ac.destination);
      src.start(now);
      src.stop(now + 0.45);
    }

    function playBurst(intensity = 1) {
      const ac = ensureContext();
      if (!ac || ac.state !== 'running') return;

      const now = ac.currentTime;
      const vol = clamp(intensity, 0.35, 1.15);

      // Deep air-burst boom (low-passed noise)
      const noise = ac.createBufferSource();
      noise.buffer = noiseBuffer;

      const lp = ac.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(620 * vol, now);
      lp.frequency.exponentialRampToValueAtTime(75, now + 0.65);

      const boomGain = ac.createGain();
      boomGain.gain.setValueAtTime(0.001, now);
      boomGain.gain.linearRampToValueAtTime(0.18 * vol, now + 0.015);
      boomGain.gain.exponentialRampToValueAtTime(0.001, now + 0.72);

      noise.connect(lp);
      lp.connect(boomGain);
      boomGain.connect(ac.destination);
      noise.start(now);
      noise.stop(now + 0.75);

      // Sub-bass chest thump
      const osc = ac.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(112, now);
      osc.frequency.exponentialRampToValueAtTime(32, now + 0.24);

      const oscGain = ac.createGain();
      oscGain.gain.setValueAtTime(0.14 * vol, now);
      oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

      osc.connect(oscGain);
      oscGain.connect(ac.destination);
      osc.start(now);
      osc.stop(now + 0.28);

      // Crisp firecracker crackle pops
      const crackleCount = 4 + Math.floor(Math.random() * 5);
      for (let i = 0; i < crackleCount; i++) {
        const delay = 0.09 + Math.random() * 0.42;
        const pop = ac.createBufferSource();
        pop.buffer = noiseBuffer;

        const hp = ac.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.setValueAtTime(1800 + Math.random() * 2200, now + delay);

        const popGain = ac.createGain();
        popGain.gain.setValueAtTime(0.0001, now + delay);
        popGain.gain.linearRampToValueAtTime((0.03 + Math.random() * 0.04) * vol, now + delay + 0.004);
        popGain.gain.exponentialRampToValueAtTime(0.0008, now + delay + 0.055);

        pop.connect(hp);
        hp.connect(popGain);
        popGain.connect(ac.destination);
        pop.start(now + delay, Math.random() * 0.5, 0.07);
      }
    }

    return { ensureContext, playLaunch, playBurst };
  })();

  // =========================================================================
  // 4. REALISTIC NIGHT SCENE: STARS, DRIFTING MIST, 3-LAYER SKYLINE & HARBOUR
  // =========================================================================
  const STAR_TINTS = ['#e8f0ff', '#fff4e0', '#cfe2ff', '#ffffff', '#ffdcb8'];

  function buildStarsAndClouds() {
    const rng = createSeededRng(Math.round(state.W * 13 + state.H * 7));
    const count = Math.min(200, Math.max(70, Math.floor((state.W * state.H) / 9500)));
    const stars = [];
    for (let i = 0; i < count; i++) {
      stars.push({
        x: rng() * state.W,
        y: rng() * state.horizon * 0.78,
        r: 0.45 + rng() * rng() * 1.35,
        baseAlpha: 0.14 + rng() * 0.52,
        speed: 0.7 + rng() * 2.4,
        phase: rng() * Math.PI * 2,
        color: STAR_TINTS[Math.floor(rng() * STAR_TINTS.length)]
      });
    }
    state.stars = stars;

    // High-altitude drifting night cirrus clouds
    const clouds = [];
    const cloudCount = Math.max(5, Math.min(10, Math.round(state.W / 180)));
    for (let i = 0; i < cloudCount; i++) {
      clouds.push({
        x: rng() * state.W,
        y: state.horizon * (0.14 + rng() * 0.56),
        rx: 130 + rng() * 240,
        ry: 24 + rng() * 44,
        vx: (0.8 + rng() * 1.8) * (rng() < 0.5 ? 1 : -1),
        alpha: 0.022 + rng() * 0.028
      });
    }
    state.clouds = clouds;
  }

  function buildSkyline() {
    const { W, H, dpr, horizon } = state;
    const sc = state.skylineCanvas;
    sc.width = Math.max(1, Math.round(W * dpr));
    sc.height = Math.max(1, Math.round(H * dpr));

    const sctx = sc.getContext('2d');
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    sctx.clearRect(0, 0, W, H);

    // Prepare lower-resolution offscreen buffer for live harbour water reflection
    state.reflectionCanvas.width = Math.max(64, Math.round(W * 0.35));
    state.reflectionCanvas.height = Math.max(24, Math.round((H - horizon) * 0.5));

    // Warm urban light-pollution dome behind the skyline
    const glowTop = H * 0.66;
    const glowGrad = sctx.createLinearGradient(0, glowTop, 0, horizon);
    glowGrad.addColorStop(0, 'rgba(38, 28, 72, 0)');
    glowGrad.addColorStop(0.55, 'rgba(66, 40, 88, 0.22)');
    glowGrad.addColorStop(1, 'rgba(115, 62, 92, 0.44)');
    sctx.fillStyle = glowGrad;
    sctx.fillRect(0, glowTop, W, horizon - glowTop);

    const rng = createSeededRng(Math.round(W) * 31 + Math.round(H) * 17);
    const widthScale = clamp(W / 1100, 0.48, 1.08);
    const isLandscape = W > H;
    const beacons = [];

    // Layer 1: Distant hazy skyline silhouettes
    let x = -10;
    while (x < W + 20) {
      const bw = (24 + rng() * 62) * widthScale;
      const bh = H * (0.045 + rng() * rng() * (isLandscape ? 0.13 : 0.095));
      const topY = horizon - bh;
      sctx.fillStyle = '#0a0d1c';
      sctx.fillRect(x, topY, bw + 1, bh + 1);
      if (rng() < 0.25) {
        sctx.fillRect(x + bw * 0.15, topY - bh * 0.12, bw * 0.7, bh * 0.12 + 1);
      }
      x += bw * 0.88;
    }

    // Layer 2: Midground skyscrapers with soft glowing window clusters
    x = -8;
    while (x < W + 16) {
      const bw = (20 + rng() * 52) * widthScale;
      const bh = H * (0.032 + rng() * rng() * (isLandscape ? 0.115 : 0.082));
      const topY = horizon - bh;
      sctx.fillStyle = '#060812';
      sctx.fillRect(x, topY, bw + 0.8, bh + 1);

      // Office floor window bands
      const warmTint = rng() < 0.72;
      for (let wy = topY + 5; wy <= horizon - 5; wy += 6) {
        const floorLit = rng() < 0.34;
        for (let wx = x + 3; wx <= x + bw - 4; wx += 5) {
          if (rng() < (floorLit ? 0.24 : 0.035)) {
            const alpha = (0.18 + rng() * 0.34).toFixed(2);
            sctx.fillStyle = warmTint
              ? `rgba(255, ${198 + Math.floor(rng() * 44)}, 135, ${alpha})`
              : `rgba(165, 215, 255, ${alpha})`;
            sctx.fillRect(Math.round(wx), Math.round(wy), 2, 2);
          }
        }
      }
      x += bw * 0.94;
    }

    // Layer 3: Foreground crisp buildings, spires, antennas & FAA beacons
    x = 0;
    while (x < W) {
      const r1 = rng();
      const r2 = rng();
      const bw = (18 + r1 * 50) * widthScale;
      const bh = H * (0.024 + r2 * r2 * (isLandscape ? 0.095 : 0.068));
      const topY = horizon - bh;

      sctx.fillStyle = '#020307';
      sctx.fillRect(x, topY, bw + 0.7, bh + 1);

      // Stepped penthouse crown on taller towers
      if (bh > H * 0.055 && rng() < 0.45) {
        const crownH = H * 0.012;
        sctx.fillRect(x + bw * 0.22, topY - crownH, bw * 0.56, crownH + 1);
      }

      // 16% of foreground buildings get a spire/antenna with pulsing aviation beacon
      if (rng() < 0.16) {
        const antH = H * (0.018 + rng() * 0.022);
        const antX = Math.round(x + bw * (0.3 + rng() * 0.4));
        sctx.fillStyle = '#020307';
        sctx.fillRect(antX, topY - antH, 1.8, antH + 1);
        if (bh > H * 0.045) {
          beacons.push({ x: antX + 0.9, y: topY - antH, phase: rng() * Math.PI * 2 });
        }
      }

      // Crisp warm & cool apartment/office windows
      for (let wx = x + 3; wx <= x + bw - 4; wx += 6) {
        for (let wy = topY + 4; wy <= horizon - 4; wy += 6) {
          if (rng() < 0.065) {
            const g = 192 + Math.floor(rng() * 50);
            const alpha = (0.26 + rng() * 0.42).toFixed(2);
            sctx.fillStyle = rng() < 0.8 ? `rgba(255, ${g}, 130, ${alpha})` : `rgba(175, 225, 255, ${alpha})`;
            sctx.fillRect(Math.round(wx), Math.round(wy), 2, 2);
          }
        }
      }
      x += bw;
    }

    // Subtle waterfront seawall edge along the horizon
    sctx.fillStyle = '#04060d';
    sctx.fillRect(0, horizon - 1.5, W, 3);

    state.beacons = beacons;
  }

  // =========================================================================
  // 5. CLIENT-SIDE IMAGE PROCESSING PIPELINE (WHOLE PHOTO / FULL SCENE)
  // =========================================================================
  function renderScaledCopy(img) {
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    // Scale whole image proportionally so largest side fits <= 420px (width <= 360px)
    const fitScale = Math.min(360 / srcW, 420 / srcH);
    const AW = Math.max(32, Math.round(srcW * fitScale));
    const AH = Math.max(32, Math.round(srcH * fitScale));

    const off = document.createElement('canvas');
    off.width = AW;
    off.height = AH;
    const octx = off.getContext('2d', { willReadFrequently: true });
    octx.imageSmoothingEnabled = true;
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(img, 0, 0, srcW, srcH, 0, 0, AW, AH);
    const imgData = octx.getImageData(0, 0, AW, AH);
    return { AW, AH, data: imgData.data };
  }

  function processImage(img) {
    // Incorporate the entire uploaded picture without human-only cropping or bust masking
    const { AW, AH, data } = renderScaledCopy(img);
    const total = AW * AH;
    const isActive = new Uint8Array(total);
    let activeCount = 0;
    let chromaSum = 0;

    const lum = new Float32Array(total);
    const activeLums = [];

    for (let p = 0; p < total; p++) {
      const i = p * 4;
      // Preserve PNG transparency if present; include all opaque pixels across the full photo
      if (data[i + 3] < 128) continue;
      isActive[p] = 1;
      activeCount++;

      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      lum[p] = l;
      activeLums.push(l);
      chromaSum += Math.max(r, g, b) - Math.min(r, g, b);
    }

    // Fallback if image was completely transparent
    if (activeCount === 0) {
      isActive.fill(1);
      activeCount = total;
      activeLums.push(0.5);
    }

    const meanChroma = chromaSum / Math.max(1, activeCount);
    const isMonochrome = meanChroma < 16;

    // Exposure & Gamma Normalisation across the entire photo (preserving full RGB colour)
    const p2 = percentile(activeLums, 0.02);
    const p985 = percentile(activeLums, 0.985);
    const lumSpan = Math.max(0.04, p985 - p2);

    const stretched = new Float32Array(total);
    const stretchedSamples = [];
    for (let p = 0; p < total; p++) {
      if (!isActive[p]) continue;
      const s = clamp((lum[p] - p2) / lumSpan, 0, 1);
      stretched[p] = s;
      stretchedSamples.push(s);
    }

    const midL = clamp(percentile(stretchedSamples, 0.55), 0.10, 0.90);
    const gamma = clamp(Math.log(0.60) / Math.log(midL), 0.55, 1.85);

    const normRGB = new Uint8ClampedArray(total * 3);
    for (let p = 0; p < total; p++) {
      if (!isActive[p]) continue;
      const i = p * 4;
      const oldL = lum[p];
      const newL = Math.pow(stretched[p], gamma);
      const j = p * 3;
      if (oldL > 0.006) {
        const gain = newL / oldL;
        normRGB[j] = clamp(Math.round(data[i] * gain), 0, 255);
        normRGB[j + 1] = clamp(Math.round(data[i + 1] * gain), 0, 255);
        normRGB[j + 2] = clamp(Math.round(data[i + 2] * gain), 0, 255);
      } else {
        const v = clamp(Math.round(newL * 255), 0, 255);
        normRGB[j] = v;
        normRGB[j + 1] = v;
        normRGB[j + 2] = v;
      }
    }

    // Precompute local luminance gradient across the whole scene for detail drone emphasis
    const detailMap = new Float32Array(total);
    for (let y = 1; y < AH - 1; y++) {
      for (let x = 1; x < AW - 1; x++) {
        const p = y * AW + x;
        if (!isActive[p]) continue;
        const lL = normRGB[(p - 1) * 3] * 0.3 + normRGB[(p - 1) * 3 + 1] * 0.59 + normRGB[(p - 1) * 3 + 2] * 0.11;
        const lR = normRGB[(p + 1) * 3] * 0.3 + normRGB[(p + 1) * 3 + 1] * 0.59 + normRGB[(p + 1) * 3 + 2] * 0.11;
        const lU = normRGB[(p - AW) * 3] * 0.3 + normRGB[(p - AW) * 3 + 1] * 0.59 + normRGB[(p - AW) * 3 + 2] * 0.11;
        const lD = normRGB[(p + AW) * 3] * 0.3 + normRGB[(p + AW) * 3 + 1] * 0.59 + normRGB[(p + AW) * 3 + 2] * 0.11;
        detailMap[p] = Math.hypot(lR - lL, lD - lU);
      }
    }

    return {
      AW,
      AH,
      normRGB,
      isActive,
      detailMap,
      activeArea: Math.max(activeCount, total * 0.12),
      isMonochrome
    };
  }

  // =========================================================================
  // 6. RESPONSIVE LAYOUT, SPATIAL HASH GRID & DRONE PLACEMENT
  // =========================================================================
  class SpatialHashGrid {
    constructor(cellSize) {
      this.cellSize = Math.max(2, cellSize);
      this.cells = new Map();
    }

    _key(cx, cy) {
      return (cx + 5000) * 10000 + (cy + 5000);
    }

    canPlace(x, y, minDist) {
      const cs = this.cellSize;
      const cx = Math.floor(x / cs);
      const cy = Math.floor(y / cs);
      const minSq = minDist * minDist;

      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const list = this.cells.get(this._key(cx + dx, cy + dy));
          if (!list) continue;
          for (let i = 0; i < list.length; i += 2) {
            const ddx = x - list[i];
            const ddy = y - list[i + 1];
            if (ddx * ddx + ddy * ddy < minSq) return false;
          }
        }
      }
      return true;
    }

    insert(x, y) {
      const cs = this.cellSize;
      const key = this._key(Math.floor(x / cs), Math.floor(y / cs));
      let list = this.cells.get(key);
      if (!list) {
        list = [];
        this.cells.set(key, list);
      }
      list.push(x, y);
    }
  }

  function samplePatchRGB(proc, px, py, rad) {
    const { AW, AH, normRGB, isActive } = proc;
    const cx = clamp(Math.round(px), 0, AW - 1);
    const cy = clamp(Math.round(py), 0, AH - 1);
    let sr = 0, sg = 0, sb = 0, count = 0;

    for (let dy = -rad; dy <= rad; dy++) {
      const yy = cy + dy;
      if (yy < 0 || yy >= AH) continue;
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy > rad * rad + 0.5) continue;
        const xx = cx + dx;
        if (xx < 0 || xx >= AW) continue;
        const p = yy * AW + xx;
        if (!isActive[p]) continue;
        const j = p * 3;
        sr += normRGB[j];
        sg += normRGB[j + 1];
        sb += normRGB[j + 2];
        count++;
      }
    }

    if (count === 0) {
      for (let r = 1; r <= rad + 3; r++) {
        for (let dy = -r; dy <= r; dy++) {
          const yy = clamp(cy + dy, 0, AH - 1);
          for (let dx = -r; dx <= r; dx++) {
            const xx = clamp(cx + dx, 0, AW - 1);
            const p = yy * AW + xx;
            if (isActive[p]) {
              const j = p * 3;
              return [normRGB[j], normRGB[j + 1], normRGB[j + 2]];
            }
          }
        }
      }
      return [180, 180, 180];
    }
    return [sr / count, sg / count, sb / count];
  }

  function createDroneObject(tx, ty, r, g, b, isMonochrome, lumBoost, radius, layout, indexSeed, isDetail = false) {
    const color = boostDroneColor(r, g, b, isMonochrome, lumBoost);
    const rng = createSeededRng(indexSeed * 97 + 13);
    const launchX = layout.left + rng() * layout.portraitWidth;
    const launchY = state.horizon + 4 + rng() * 14;

    // Stagger launch smoothly from bottom up with organic 3D curve arc offset
    const normY = clamp(1 - (ty - layout.top) / Math.max(1, layout.portraitHeight), 0, 1);
    const delay = normY * 0.58 + rng() * 0.42;
    const duration = 2.1 + rng() * 1.15;
    const arcOffset = (rng() - 0.5) * Math.min(90, layout.portraitWidth * 0.16);

    // Perceptual luminance-driven pinpoint size (brighter areas shine fuller, shadows stay crisp)
    const sizeScale = isDetail ? 0.96 : 0.78 + 0.32 * color.lumNorm;
    const dotRadius = clamp(radius * sizeScale, 1.05, 2.15);

    return {
      sx: launchX,
      sy: launchY,
      tx,
      ty,
      x: launchX,
      y: launchY,
      px: launchX,
      py: launchY,
      arcOffset,
      r: dotRadius,
      lumNorm: color.lumNorm,
      rgbStr: color.rgbStr,
      hotRgbStr: color.hotRgbStr,
      delay,
      duration,
      hoverAmp: 0.55 + rng() * 0.75,
      hoverSpeed: 0.95 + rng() * 1.15,
      twinkleSpeed: 1.8 + rng() * 3.0,
      phase: rng() * Math.PI * 2
    };
  }

  function buildNameDrones(name, layout, sp) {
    const clean = name.trim();
    if (!clean || layout.textH <= 0) return [];

    const textY = layout.top + layout.portraitHeight + layout.gap;
    const maxTextW = Math.min(state.W * 0.90, Math.max(layout.portraitWidth * 1.35, 320));
    const fontSize = Math.round(layout.textH * 0.88);

    const tc = document.createElement('canvas');
    tc.width = Math.max(140, Math.ceil(maxTextW));
    tc.height = Math.max(36, Math.ceil(layout.textH * 1.4));
    const tctx = tc.getContext('2d', { willReadFrequently: true });

    const measureSpacedWidth = (text, fontPx) => {
      tctx.font = `600 ${fontPx}px system-ui, -apple-system, "Segoe UI", sans-serif`;
      const extra = fontPx * 0.14;
      let total = 0;
      for (let i = 0; i < text.length; i++) {
        total += tctx.measureText(text[i]).width;
        if (i < text.length - 1) total += extra;
      }
      return total;
    };

    let chosenFont = fontSize;
    let measured = measureSpacedWidth(clean, chosenFont);
    if (measured > tc.width * 0.92 && measured > 0) {
      chosenFont = Math.max(16, Math.floor(chosenFont * ((tc.width * 0.92) / measured)));
      measured = measureSpacedWidth(clean, chosenFont);
    }

    tctx.font = `600 ${chosenFont}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    tctx.fillStyle = '#ffffff';
    tctx.textAlign = 'left';
    tctx.textBaseline = 'middle';

    const extraSpacing = chosenFont * 0.14;
    let cursorX = (tc.width - measured) * 0.5;
    const centerY = tc.height * 0.5;
    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      tctx.fillText(ch, cursorX, centerY);
      cursorX += tctx.measureText(ch).width + extraSpacing;
    }

    const imgData = tctx.getImageData(0, 0, tc.width, tc.height).data;
    const step = clamp(Math.min(sp * 0.55, chosenFont * 0.095), 2.7, 4.4);
    const rowStep = step * 0.866;
    const originX = (state.W - tc.width) * 0.5;
    const originY = textY - (tc.height - layout.textH) * 0.5;
    const drones = [];
    let row = 0;

    for (let y = step * 0.5; y < tc.height; y += rowStep) {
      const xOffset = (row % 2) * (step * 0.5);
      for (let x = step * 0.5 + xOffset; x < tc.width; x += step) {
        const ix = Math.round(x);
        const iy = Math.round(y);
        if (ix >= tc.width || iy >= tc.height) continue;
        const alpha = imgData[(iy * tc.width + ix) * 4 + 3];
        if (alpha > 115) {
          // Warm gold-to-sky-cyan luminous gradient across the name lettering
          const t = clamp(x / tc.width, 0, 1);
          const rr = Math.round(255 - t * 85);
          const gg = Math.round(220 + t * 20);
          const bb = Math.round(145 + t * 110);
          drones.push(
            createDroneObject(
              originX + x,
              originY + y,
              rr,
              gg,
              bb,
              false,
              0.18,
              clamp(step * 0.28, 1.05, 1.55),
              layout,
              drones.length + 9001
            )
          );
        }
      }
      row++;
    }
    return drones;
  }

  function rebuildDronesFromProcessed(resetLaunch = true) {
    const proc = state.processed;
    if (!proc) return;

    const { W, H, horizon } = state;
    const { AW, AH, isActive, detailMap, activeArea, isMonochrome } = proc;
    const name = state.displayName.trim();

    // 3. Responsive layout calculations (leaving room for skyline + harbour reflection)
    const textH = name ? Math.min(H * 0.056, W * 0.095) : 0;
    const gap = name ? H * 0.018 : 0;
    const room = horizon - H * (W > H ? 0.12 : 0.10);
    const scale = Math.min((W * 0.88) / AW, (room - textH - gap) / AH);

    const portraitWidth = AW * scale;
    const portraitHeight = AH * scale;
    const spare = room - portraitHeight - gap - textH;
    const top =
      W > H
        ? Math.max(0.025 * H, spare - H * 0.03)
        : Math.max(0.025 * H, spare * 0.45);
    const left = (W - portraitWidth) * 0.5;

    const layout = { top, left, portraitWidth, portraitHeight, scale, textH, gap };

    // 4. High-definition whole-photo drone spacing (~4,000-4,800 pinpoint drones)
    const sp = Math.max(
      4.2,
      Math.sqrt((activeArea * scale * scale) / (4400 * clamp(portraitWidth / 900, 0.65, 1.05)))
    );
    const rad = Math.max(1, Math.round((sp / scale) * 0.42));
    const baseRadius = clamp(sp * 0.23, 1.15, 2.05);

    const grid = new SpatialHashGrid(sp);
    const drones = [];

    const toScreenX = (px) => left + px * scale;
    const toScreenY = (py) => top + py * scale;

    // -----------------------------------------------------------------------
    // Pass 1: Outer picture / PNG boundary outline
    // -----------------------------------------------------------------------
    const edgePoints = [];
    for (let y = 0; y < AH; y++) {
      for (let x = 0; x < AW; x++) {
        const p = y * AW + x;
        if (!isActive[p]) continue;

        let nx = 0;
        let ny = 0;
        if (x === 0 || !isActive[p - 1]) nx += 1;
        if (x === AW - 1 || !isActive[p + 1]) nx -= 1;
        if (y === 0 || !isActive[p - AW]) ny += 1;
        if (y === AH - 1 || !isActive[p + AW]) ny -= 1;

        if (nx !== 0 || ny !== 0) {
          const nLen = Math.hypot(nx, ny);
          edgePoints.push({ x, y, ix: nx / nLen, iy: ny / nLen });
        }
      }
    }

    for (let i = 0; i < edgePoints.length; i++) {
      const ep = edgePoints[i];
      const sx = toScreenX(ep.x);
      const sy = toScreenY(ep.y);
      if (!grid.canPlace(sx, sy, 0.92 * sp)) continue;

      const sampleX = ep.x + ep.ix * (1.5 * rad);
      const sampleY = ep.y + ep.iy * (1.5 * rad);
      const [r, g, b] = samplePatchRGB(proc, sampleX, sampleY, rad);
      grid.insert(sx, sy);
      drones.push(createDroneObject(sx, sy, r, g, b, isMonochrome, 0.22, baseRadius, layout, drones.length, true));
    }

    // -----------------------------------------------------------------------
    // Pass 2: High-contrast detail ridges (faces, eyes, architectural lines)
    // -----------------------------------------------------------------------
    const detailCandidates = [];
    for (let y = 2; y < AH - 2; y += 2) {
      for (let x = 2; x < AW - 2; x += 2) {
        const p = y * AW + x;
        if (!isActive[p]) continue;
        const edge = detailMap[p];
        if (edge > 22) {
          detailCandidates.push({ x, y, edge });
        }
      }
    }
    detailCandidates.sort((a, b) => b.edge - a.edge);
    const maxDetailDrones = Math.min(detailCandidates.length, 1150);
    for (let i = 0; i < maxDetailDrones; i++) {
      const dc = detailCandidates[i];
      const sx = toScreenX(dc.x);
      const sy = toScreenY(dc.y);
      if (!grid.canPlace(sx, sy, 0.72 * sp)) continue;
      const [r, g, b] = samplePatchRGB(proc, dc.x, dc.y, Math.max(1, Math.floor(rad * 0.75)));
      grid.insert(sx, sy);
      drones.push(createDroneObject(sx, sy, r, g, b, isMonochrome, 0.22, baseRadius, layout, drones.length, true));
    }

    // -----------------------------------------------------------------------
    // Pass 3: Whole-picture organic hexagonal fill (subtle jitter removes
    // artificial dot-matrix grid lines so the photo looks natural in sky)
    // -----------------------------------------------------------------------
    const jitterRng = createSeededRng(4242);
    const rowStep = sp * (Math.sqrt(3) / 2);
    const colStep = sp;
    let rowIdx = 0;
    for (let sy = top + sp * 0.45; sy < top + portraitHeight; sy += rowStep) {
      const xOffset = (rowIdx % 2) * (colStep * 0.5);
      for (let sx = left + sp * 0.45 + xOffset; sx < left + portraitWidth; sx += colStep) {
        const jx = sx + (jitterRng() - 0.5) * sp * 0.26;
        const jy = sy + (jitterRng() - 0.5) * sp * 0.26;
        const px = Math.round((jx - left) / scale);
        const py = Math.round((jy - top) / scale);
        if (px < 0 || px >= AW || py < 0 || py >= AH) continue;
        const p = py * AW + px;
        if (!isActive[p]) continue;
        if (!grid.canPlace(jx, jy, 0.84 * sp)) continue;

        const [r, g, b] = samplePatchRGB(proc, px, py, rad);
        grid.insert(jx, jy);
        drones.push(createDroneObject(jx, jy, r, g, b, isMonochrome, 0.20, baseRadius, layout, drones.length, false));
      }
      rowIdx++;
    }

    // Preserve settled positions on window resize if requested
    if (!resetLaunch && state.drones.length) {
      for (let i = 0; i < drones.length; i++) {
        drones[i].x = drones[i].tx;
        drones[i].y = drones[i].ty;
        drones[i].delay = 0;
        drones[i].duration = 0.01;
      }
    }

    state.drones = drones;
    state.nameDrones = buildNameDrones(name, layout, sp);
    if (!resetLaunch && state.nameDrones.length) {
      for (let i = 0; i < state.nameDrones.length; i++) {
        state.nameDrones[i].x = state.nameDrones[i].tx;
        state.nameDrones[i].y = state.nameDrones[i].ty;
        state.nameDrones[i].delay = 0;
        state.nameDrones[i].duration = 0.01;
      }
    }

    if (resetLaunch) {
      state.showStartTime = performance.now() * 0.001;
    }
  }

  // =========================================================================
  // 7. FIREWORKS ENGINE
  // =========================================================================
  const FIREWORK_PALETTES = [
    ['#ffcf70', '#ff8c42', '#fff3c4'],
    ['#ff6b9d', '#ff99c8', '#ffd6e7'],
    ['#5ee7ff', '#70a1ff', '#dff9ff'],
    ['#7dffb3', '#38d399', '#d8fff0'],
    ['#c69cff', '#ff7ee2', '#f3e5ff']
  ];

  function launchFirework(targetX = null, targetY = null, silent = false) {
    const { W, H, horizon } = state;
    const x = targetX !== null ? clamp(targetX, 30, W - 30) : W * (0.08 + Math.random() * 0.84);
    const peakY = targetY !== null ? clamp(targetY, H * 0.08, horizon * 0.72) : H * (0.10 + Math.random() * 0.36);

    const palette = FIREWORK_PALETTES[Math.floor(Math.random() * FIREWORK_PALETTES.length)];
    const riseDist = Math.max(80, horizon - peakY);
    const gravity = 310;
    const vy = -Math.sqrt(2 * gravity * riseDist);
    const vx = (Math.random() - 0.5) * 46;

    state.rockets.push({
      x,
      y: horizon + 4,
      vx,
      vy,
      gravity,
      color: palette[0],
      palette,
      trail: []
    });

    if (!silent) {
      SoundSynth.playLaunch();
    }
  }

  function explodeFirework(rocket) {
    const count = 64 + Math.floor(Math.random() * 42);
    const isWillow = Math.random() < 0.35;
    state.skyFlash = {
      alpha: 0.16,
      x: rocket.x,
      y: rocket.y,
      color: rocket.palette[0]
    };

    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * 0.16;
      const speed = (isWillow ? 45 : 65) + Math.random() * (isWillow ? 155 : 210);
      const color = rocket.palette[i % rocket.palette.length];
      state.sparks.push({
        x: rocket.x,
        y: rocket.y,
        px: rocket.x,
        py: rocket.y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        color,
        alpha: 1,
        decay: isWillow ? 0.42 + Math.random() * 0.35 : 0.62 + Math.random() * 0.55,
        drag: isWillow ? 0.968 : 0.981,
        gravity: isWillow ? 152 : 118,
        size: 1.1 + Math.random() * 1.15
      });
    }
    SoundSynth.playBurst(0.72 + Math.random() * 0.35);
  }

  function updateAndDrawFireworks(nowSec, dt) {
    const { fireworksEnabled, isShowingPortrait } = state;

    if (fireworksEnabled && nowSec >= state.nextFireworkAt) {
      launchFirework(null, null, !isShowingPortrait);
      state.nextFireworkAt = nowSec + (isShowingPortrait ? 1.25 + Math.random() * 1.65 : 2.3 + Math.random() * 2.3);
    }

    // Update & draw ascending rockets with glowing ember tails
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = state.rockets.length - 1; i >= 0; i--) {
      const r = state.rockets[i];
      r.trail.push({ x: r.x, y: r.y });
      if (r.trail.length > 9) r.trail.shift();

      r.x += r.vx * dt;
      r.y += r.vy * dt;
      r.vy += r.gravity * dt;

      for (let t = 1; t < r.trail.length; t++) {
        const prog = t / r.trail.length;
        ctx.globalAlpha = prog * 0.45;
        ctx.strokeStyle = r.color;
        ctx.lineWidth = 1.6 * prog;
        ctx.beginPath();
        ctx.moveTo(r.trail[t - 1].x, r.trail[t - 1].y);
        ctx.lineTo(r.trail[t].x, r.trail[t].y);
        ctx.stroke();
      }
      ctx.globalAlpha = 0.95;
      ctx.fillStyle = '#fff6dc';
      ctx.beginPath();
      ctx.arc(r.x, r.y, 1.8, 0, Math.PI * 2);
      ctx.fill();

      if (r.vy >= -24) {
        explodeFirework(r);
        state.rockets.splice(i, 1);
      }
    }

    // Update & draw realistic streaking firework sparks
    ctx.lineCap = 'round';
    for (let i = state.sparks.length - 1; i >= 0; i--) {
      const s = state.sparks[i];
      s.px = s.x;
      s.py = s.y;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= s.drag;
      s.vy = s.vy * s.drag + s.gravity * dt;
      s.alpha -= s.decay * dt;

      if (s.alpha <= 0.02 || s.y > state.horizon + 10) {
        state.sparks.splice(i, 1);
        continue;
      }

      const flicker = 0.78 + 0.22 * Math.sin(nowSec * 34 + i);
      ctx.globalAlpha = clamp(s.alpha * flicker, 0, 1);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.size;
      ctx.beginPath();
      ctx.moveTo(s.px, s.py);
      ctx.lineTo(s.x, s.y);
      ctx.stroke();

      ctx.globalAlpha = clamp(s.alpha * 0.7, 0, 1);
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.size * 0.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // =========================================================================
  // 8. MAIN ANIMATION LOOP (60 FPS REALISTIC RENDERER)
  // =========================================================================
  function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
  }

  function drawDroneList(list, nowSec, elapsed) {
    if (!list.length) return;

    // Step 1: Update drone positions (curved flight path -> steady atmospheric hover)
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      d.px = d.x;
      d.py = d.y;
      const localT = clamp((elapsed - d.delay) / d.duration, 0, 1);
      const eased = easeOutCubic(localT);
      const arc = Math.sin(eased * Math.PI) * d.arcOffset;

      const hoverScale = localT >= 0.85 ? (localT - 0.85) / 0.15 : 0;
      const hx =
        (Math.sin(nowSec * d.hoverSpeed + d.phase) * 0.7 +
          Math.sin(nowSec * d.hoverSpeed * 0.43 + d.phase * 2.1) * 0.3) *
        d.hoverAmp *
        hoverScale;
      const hy = Math.cos(nowSec * (d.hoverSpeed * 0.83) + d.phase * 1.3) * d.hoverAmp * hoverScale;

      d.x = d.sx + (d.tx - d.sx) * eased + arc + hx;
      d.y = d.sy + (d.ty - d.sy) * eased + hy;
      d._localT = localT;
    }

    // Step 2: Additive atmospheric LED bloom + motion trails while flying
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const localT = d._localT;
      if (localT <= 0.005) continue;

      const fadeIn = localT < 0.06 ? localT / 0.06 : 1;
      const twinkle = 0.88 + 0.12 * Math.sin(nowSec * d.twinkleSpeed + d.phase);
      const lumWeight = 0.48 + 0.52 * d.lumNorm;

      // Subtle flight motion streak during ascent
      if (localT > 0.02 && localT < 0.94) {
        ctx.strokeStyle = d.rgbStr;
        ctx.globalAlpha = 0.24 * fadeIn;
        ctx.lineWidth = d.r * 0.9;
        ctx.beginPath();
        ctx.moveTo(d.px, d.py);
        ctx.lineTo(d.x, d.y);
        ctx.stroke();
      }

      ctx.fillStyle = d.rgbStr;
      ctx.globalAlpha = 0.12 * twinkle * fadeIn * lumWeight;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 3.1, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = 0.24 * twinkle * fadeIn * lumWeight;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 1.75, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Step 3: Crisp LED core + pinpoint incandescent filament center
    ctx.save();
    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      const localT = d._localT;
      if (localT <= 0.005) continue;

      const fadeIn = localT < 0.06 ? localT / 0.06 : 1;
      const twinkle = 0.90 + 0.10 * Math.sin(nowSec * d.twinkleSpeed + d.phase);
      const lumWeight = 0.65 + 0.35 * d.lumNorm;

      ctx.fillStyle = d.rgbStr;
      ctx.globalAlpha = 0.94 * twinkle * fadeIn * lumWeight;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 0.94, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = d.hotRgbStr;
      ctx.globalAlpha = 0.72 * twinkle * fadeIn * lumWeight;
      ctx.beginPath();
      ctx.arc(d.x, d.y, d.r * 0.46, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawWaterReflection(nowSec) {
    const { W, H, horizon } = state;
    const waterH = H - horizon;
    if (waterH <= 4) return;

    const rc = state.reflectionCanvas;
    const rw = rc.width;
    const rh = rc.height;
    const rctx = rc.getContext('2d');

    // Capture a downsampled snapshot of the sky + drones + skyline above the horizon
    const srcHeight = Math.min(horizon, H * 0.72);
    rctx.clearRect(0, 0, rw, rh);
    rctx.drawImage(canvas, 0, (horizon - srcHeight) * state.dpr, W * state.dpr, srcHeight * state.dpr, 0, 0, rw, rh);

    // Dark deep-harbour water base
    const waterGrad = ctx.createLinearGradient(0, horizon, 0, H);
    waterGrad.addColorStop(0, '#070a18');
    waterGrad.addColorStop(0.35, '#040610');
    waterGrad.addColorStop(1, '#020206');
    ctx.fillStyle = waterGrad;
    ctx.fillRect(0, horizon, W, waterH);

    // Draw inverted rippled reflection strips of the sky, skyline lights & drones
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizon, W, waterH);
    ctx.clip();
    ctx.translate(0, horizon + waterH);
    ctx.scale(1, -1);

    const strips = 18;
    const stripH = waterH / strips;
    const srcStripH = rh / strips;
    for (let s = 0; s < strips; s++) {
      const sy = s * stripH;
      const distFromShore = 1 - s / strips;
      const rippleX = Math.sin(nowSec * 2.1 + s * 0.85) * (1.2 + distFromShore * 5.0);
      const srcY = s * srcStripH;
      ctx.globalAlpha = 0.30 * (0.30 + 0.70 * (1 - distFromShore));
      ctx.drawImage(rc, 0, srcY, rw, srcStripH + 1, rippleX, sy, W, stripH + 1);
    }
    ctx.restore();

    // Subtle shimmering wave highlights on water surface
    ctx.save();
    ctx.fillStyle = 'rgba(130, 165, 225, 0.045)';
    for (let i = 0; i < 14; i++) {
      const wy = horizon + 4 + (i / 14) * (waterH - 6);
      const wx = ((Math.sin(nowSec * 0.7 + i * 2.3) + 1) * 0.5) * W * 0.7;
      const ww = 45 + (i % 4) * 32;
      ctx.fillRect(wx, wy, ww, 1);
    }
    ctx.restore();
  }

  let lastFrameMs = performance.now();
  function renderFrame(nowMs) {
    // Guard against browser viewport/pane changes that bypass debounced resize
    const cw = canvas.clientWidth || window.innerWidth;
    const ch = canvas.clientHeight || window.innerHeight;
    if (cw > 0 && ch > 0 && (Math.abs(cw - state.W) > 1 || Math.abs(ch - state.H) > 1)) {
      handleResize();
    }

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) * 0.001));
    lastFrameMs = nowMs;
    const nowSec = nowMs * 0.001;

    const { W, H, horizon } = state;

    // 1. Atmospheric multi-stop twilight-to-midnight sky gradient
    const skyGrad = ctx.createLinearGradient(0, 0, 0, horizon);
    skyGrad.addColorStop(0, '#01030a');
    skyGrad.addColorStop(0.52, '#060c1f');
    skyGrad.addColorStop(0.84, '#11142d');
    skyGrad.addColorStop(1, '#201835');
    ctx.fillStyle = skyGrad;
    ctx.fillRect(0, 0, W, horizon + 2);

    // Subtle firework atmospheric flash illuminating clouds & upper sky
    if (state.skyFlash.alpha > 0.004) {
      ctx.save();
      const fg = ctx.createRadialGradient(
        state.skyFlash.x,
        state.skyFlash.y,
        10,
        state.skyFlash.x,
        state.skyFlash.y,
        Math.max(W, H) * 0.36
      );
      fg.addColorStop(0, state.skyFlash.color);
      fg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = state.skyFlash.alpha;
      ctx.fillStyle = fg;
      ctx.fillRect(0, 0, W, horizon);
      ctx.restore();
      state.skyFlash.alpha *= Math.pow(0.06, dt);
    }

    // Soft drifting high-altitude cirrus clouds
    ctx.save();
    for (let i = 0; i < state.clouds.length; i++) {
      const c = state.clouds[i];
      c.x += c.vx * dt;
      if (c.x - c.rx > W) c.x = -c.rx;
      if (c.x + c.rx < 0) c.x = W + c.rx;

      const cg = ctx.createRadialGradient(c.x, c.y, c.ry * 0.2, c.x, c.y, c.rx);
      cg.addColorStop(0, `rgba(110, 130, 195, ${c.alpha})`);
      cg.addColorStop(1, 'rgba(110, 130, 195, 0)');
      ctx.fillStyle = cg;
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.scale(1, c.ry / c.rx);
      ctx.beginPath();
      ctx.arc(0, 0, c.rx, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();

    // Realistic colour-tinted twinkling stars
    ctx.save();
    for (let i = 0; i < state.stars.length; i++) {
      const st = state.stars[i];
      ctx.globalAlpha = st.baseAlpha * (0.62 + 0.38 * Math.sin(nowSec * st.speed + st.phase));
      ctx.fillStyle = st.color;
      ctx.beginPath();
      ctx.arc(st.x, st.y, st.r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Rare subtle shooting star
    if (nowSec >= state.nextShootingStarAt) {
      state.shootingStars.push({
        x: W * (0.15 + Math.random() * 0.7),
        y: H * (0.04 + Math.random() * 0.22),
        vx: (Math.random() < 0.5 ? 1 : -1) * (340 + Math.random() * 200),
        vy: 90 + Math.random() * 90,
        life: 0,
        maxLife: 0.45 + Math.random() * 0.25
      });
      state.nextShootingStarAt = nowSec + 7 + Math.random() * 10;
    }
    for (let i = state.shootingStars.length - 1; i >= 0; i--) {
      const ss = state.shootingStars[i];
      ss.life += dt;
      ss.x += ss.vx * dt;
      ss.y += ss.vy * dt;
      if (ss.life >= ss.maxLife) {
        state.shootingStars.splice(i, 1);
        continue;
      }
      const p = 1 - ss.life / ss.maxLife;
      ctx.globalAlpha = p * 0.65;
      ctx.strokeStyle = '#dcebff';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(ss.x, ss.y);
      ctx.lineTo(ss.x - ss.vx * 0.08, ss.y - ss.vy * 0.08);
      ctx.stroke();
    }
    ctx.restore();

    // 2. Fireworks behind the skyline
    updateAndDrawFireworks(nowSec, dt);

    // 3. Full-colour portrait / photo & name drones
    if (state.isShowingPortrait) {
      const elapsed = Math.max(0, nowSec - state.showStartTime);
      drawDroneList(state.drones, nowSec, elapsed);
      drawDroneList(state.nameDrones, nowSec, elapsed);
    }

    // 4. Pre-rendered 3-layer city skyline + blinking rooftop aviation beacons
    ctx.drawImage(state.skylineCanvas, 0, 0, W, H);
    ctx.save();
    for (let i = 0; i < state.beacons.length; i++) {
      const b = state.beacons[i];
      const pulse = Math.max(0, Math.sin(nowSec * 2.1 + b.phase));
      if (pulse > 0.25) {
        ctx.globalAlpha = pulse * 0.85;
        ctx.fillStyle = '#ff3848';
        ctx.beginPath();
        ctx.arc(b.x, b.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = pulse * 0.22;
        ctx.beginPath();
        ctx.arc(b.x, b.y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();

    // 5. Shimmering waterfront harbour reflection below the skyline
    drawWaterReflection(nowSec);

    // 6. Subtle attribution watermark along the bottom-right harbour edge
    ctx.save();
    const wmSize = clamp(Math.round(Math.min(W, H) * 0.015), 10, 12);
    ctx.font = `500 ${wmSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';
    ctx.fillStyle = 'rgba(210, 225, 255, 0.44)';
    ctx.fillText('Built by Ojus Wankhede using AI', W - 14, H - 8);
    ctx.restore();

    requestAnimationFrame(renderFrame);
  }

  // =========================================================================
  // 9. IMAGE LOADING, UI CONTROLS & AUTO-HIDE
  // =========================================================================
  function showToast(msg, autoHideMs = 2400) {
    statusToast.textContent = msg;
    statusToast.hidden = false;
    if (autoHideMs > 0) {
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(() => {
        statusToast.hidden = true;
      }, autoHideMs);
    }
  }

  function showWelcomeError(msg) {
    if (!msg) {
      welcomeError.hidden = true;
      welcomeError.textContent = '';
      return;
    }
    welcomeError.textContent = msg;
    welcomeError.hidden = false;
  }

  function resetIdleBarTimer() {
    if (!state.isShowingPortrait || !welcomeOverlay.classList.contains('is-hidden')) return;
    controlBar.classList.remove('is-auto-hidden');
    clearTimeout(state.idleTimer);
    state.idleTimer = setTimeout(() => {
      if (!namePopover.hidden) return;
      controlBar.classList.add('is-auto-hidden');
    }, 3400);
  }

  function activatePortraitFromImage(img, nameOverride = null) {
    showWelcomeError('');
    showToast('Scanning portrait & choreographing drones…', 0);

    // Yield one frame so the toast paints before synchronous pixel processing
    requestAnimationFrame(() => {
      try {
        state.loadedImg = img;
        if (nameOverride !== null) {
          state.displayName = nameOverride;
          nameInput.value = nameOverride;
        } else {
          state.displayName = nameInput.value.trim();
        }

        state.processed = processImage(img);
        rebuildDronesFromProcessed(true);

        state.isShowingPortrait = true;
        resumeRow.hidden = false;
        welcomeOverlay.classList.add('is-hidden');
        controlBar.classList.remove('is-hidden');
        resetIdleBarTimer();

        const totalDrones = state.drones.length + state.nameDrones.length;
        showToast(`${totalDrones.toLocaleString()} drones launching`, 2600);

        if (state.fireworksEnabled) {
          setTimeout(() => launchFirework(state.W * 0.22, state.H * 0.22), 500);
          setTimeout(() => launchFirework(state.W * 0.78, state.H * 0.20), 950);
        }
      } catch (err) {
        console.error(err);
        showToast('', 1);
        statusToast.hidden = true;
        showWelcomeError('Could not process that image. Please try another JPG, PNG, or WebP photo.');
      }
    });
  }

  function loadImageFile(file) {
    if (!file || !file.type.startsWith('image/')) {
      showWelcomeError('Please choose a valid image file (JPG, PNG, or WebP).');
      return;
    }
    SoundSynth.ensureContext();
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => activatePortraitFromImage(img);
      img.onerror = () => showWelcomeError('Unable to decode that image file.');
      img.src = reader.result;
    };
    reader.onerror = () => showWelcomeError('Failed to read the selected file.');
    reader.readAsDataURL(file);
  }

  function loadImageFromUrl(url, nameParam) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => activatePortraitFromImage(img, nameParam);
    img.onerror = () => {
      showWelcomeError('Could not load the linked photo (CORS or invalid URL). Choose or drop a local photo instead.');
    };
    img.src = url;
  }

  function handleResize() {
    state.W = canvas.clientWidth || window.innerWidth;
    state.H = canvas.clientHeight || window.innerHeight;
    state.dpr = Math.min(window.devicePixelRatio || 1, 2);
    state.horizon = state.H * 0.905;

    canvas.width = Math.max(1, Math.round(state.W * state.dpr));
    canvas.height = Math.max(1, Math.round(state.H * state.dpr));
    ctx.setTransform(state.dpr, 0, 0, state.dpr, 0, 0);

    buildStarsAndClouds();
    buildSkyline();
    if (state.processed) {
      rebuildDronesFromProcessed(false);
    }
  }

  // Event wiring: Upload & Drag-and-Drop anywhere on the window
  choosePhotoBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    SoundSynth.ensureContext();
    photoInput.click();
  });

  uploadZone.addEventListener('click', () => {
    SoundSynth.ensureContext();
    photoInput.click();
  });

  uploadZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      photoInput.click();
    }
  });

  photoInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) loadImageFile(file);
    photoInput.value = '';
  });

  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    state.dragDepth++;
    document.body.classList.add('is-dragging');
  });

  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  window.addEventListener('dragleave', (e) => {
    e.preventDefault();
    state.dragDepth = Math.max(0, state.dragDepth - 1);
    if (state.dragDepth === 0) {
      document.body.classList.remove('is-dragging');
    }
  });

  window.addEventListener('drop', (e) => {
    e.preventDefault();
    state.dragDepth = 0;
    document.body.classList.remove('is-dragging');
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadImageFile(file);
  });

  // Control bar interactions
  btnNewPhoto.addEventListener('click', () => {
    SoundSynth.ensureContext();
    photoInput.click();
  });

  btnEditName.addEventListener('click', () => {
    inlineNameInput.value = state.displayName;
    namePopover.hidden = false;
    inlineNameInput.focus();
    inlineNameInput.select();
    resetIdleBarTimer();
  });

  cancelNameBtn.addEventListener('click', () => {
    namePopover.hidden = true;
    resetIdleBarTimer();
  });

  nameEditForm.addEventListener('submit', (e) => {
    e.preventDefault();
    state.displayName = inlineNameInput.value.trim();
    nameInput.value = state.displayName;
    namePopover.hidden = true;
    if (state.processed) {
      rebuildDronesFromProcessed(true);
      showToast('Updated sky name', 1800);
    }
    resetIdleBarTimer();
  });

  btnReplay.addEventListener('click', () => {
    SoundSynth.ensureContext();
    if (!state.processed) return;
    rebuildDronesFromProcessed(true);
    showToast('Replaying drone formation', 1800);
    resetIdleBarTimer();
  });

  btnFireworks.addEventListener('click', () => {
    SoundSynth.ensureContext();
    state.fireworksEnabled = !state.fireworksEnabled;
    btnFireworks.classList.toggle('is-active', state.fireworksEnabled);
    btnFireworks.setAttribute('aria-pressed', String(state.fireworksEnabled));
    if (state.fireworksEnabled) {
      launchFirework();
    }
    resetIdleBarTimer();
  });

  btnSound.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    if (state.soundEnabled) SoundSynth.ensureContext();
    btnSound.classList.toggle('is-active', state.soundEnabled);
    btnSound.setAttribute('aria-pressed', String(state.soundEnabled));
    iconSoundOn.hidden = !state.soundEnabled;
    iconSoundOff.hidden = state.soundEnabled;
    resetIdleBarTimer();
  });

  btnExport.addEventListener('click', () => {
    const slug = (state.displayName || 'portrait')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'portrait';
    const link = document.createElement('a');
    link.download = `drone-show-${slug}.png`;
    link.href = canvas.toDataURL('image/png');
    link.click();
    showToast('Saved PNG snapshot', 2000);
    resetIdleBarTimer();
  });

  btnHome.addEventListener('click', () => {
    namePopover.hidden = true;
    welcomeOverlay.classList.remove('is-hidden');
    controlBar.classList.add('is-hidden');
    resumeRow.hidden = !state.processed;
  });

  resumeShowBtn.addEventListener('click', () => {
    if (!state.processed) return;
    SoundSynth.ensureContext();
    welcomeOverlay.classList.add('is-hidden');
    controlBar.classList.remove('is-hidden');
    resetIdleBarTimer();
  });

  // Clicking on sky launches a celebratory firework & wakes control bar
  canvas.addEventListener('pointerdown', (e) => {
    SoundSynth.ensureContext();
    resetIdleBarTimer();
    if (e.clientY < state.horizon * 0.85) {
      launchFirework(e.clientX, e.clientY);
    }
  });

  ['pointermove', 'touchstart', 'keydown'].forEach((evt) => {
    window.addEventListener(evt, resetIdleBarTimer, { passive: true });
  });

  controlBar.addEventListener('pointerenter', () => {
    clearTimeout(state.idleTimer);
    controlBar.classList.remove('is-auto-hidden');
  });
  controlBar.addEventListener('pointerleave', resetIdleBarTimer);

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(handleResize, 60);
  });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => handleResize()).observe(canvas);
  }

  // =========================================================================
  // 10. INITIALISE SCENE & OPTIONAL URL QUERY PARAMS (?photo= & ?name=)
  // =========================================================================
  handleResize();
  state.nextFireworkAt = performance.now() * 0.001 + 0.9;
  requestAnimationFrame(renderFrame);

  const params = new URLSearchParams(window.location.search);
  const queryName = params.get('name');
  const queryPhoto = params.get('photo');

  if (queryName) {
    const cleanName = queryName.slice(0, 28);
    nameInput.value = cleanName;
    state.displayName = cleanName;
  }

  if (queryPhoto) {
    loadImageFromUrl(queryPhoto, queryName ? queryName.slice(0, 28) : '');
  }
})();
