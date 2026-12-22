const DEFAULT_CHARS = " .:-=+*#%@";

const DEFAULTS = {
  src: "./eye.MP4",
  mode: "color",       // "color" | "mono"
  fit: "contain",      // "contain" (full frame, no crop) | "cover" (fill stage, center crop)
  chars: DEFAULT_CHARS,
  cols: 120,           // desktop target ASCII columns (auto-capped for small phone screens)
  minCols: 48,         // minimum readable columns on narrow phones
  maxWidth: 1020,      // hard max width in CSS px (never expands to full 1920x1080)
  maxHeight: 600,      // hard max height in CSS px
  aspectRatio: null,   // null = match video aspect (capped within maxWidth x maxHeight), or e.g. "1020 / 600"
  fontFamily: '"Courier New", Consolas, Menlo, Monaco, monospace',
  fontWeight: "700",
  background: "#000000",
  foreground: "#ffffff",
  normalizeMono: true, // min-max contrast stretch in mono mode (matches eye.py)
  autoplay: true,
  loop: true,
  muted: true,
  controls: false,     // optional built-in control bar (set false for clean website embeds)
  allowUpload: false,  // optional file picker button when controls: true
  respectReducedMotion: true,
  onReady: null,
  onError: null,
};

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function parseAspectRatio(value) {
  if (typeof value === "number" && value > 0) return value;
  if (typeof value === "string") {
    const parts = value.split("/").map((s) => Number(s.trim()));
    if (parts.length === 2 && parts[0] > 0 && parts[1] > 0) {
      return parts[0] / parts[1];
    }
    const num = Number(value);
    if (num > 0) return num;
  }
  return null;
}

function computeCropRect(srcW, srcH, dstW, dstH, fit) {
  const srcRatio = srcW / srcH;
  const dstRatio = dstW / dstH;

  if (fit === "cover") {
    let sx = 0;
    let sy = 0;
    let sw = srcW;
    let sh = srcH;
    if (srcRatio > dstRatio) {
      sw = srcH * dstRatio;
      sx = (srcW - sw) * 0.5;
    } else if (srcRatio < dstRatio) {
      sh = srcW / dstRatio;
      sy = (srcH - sh) * 0.5;
    }
    return { sx, sy, sw, sh, dx: 0, dy: 0, dw: dstW, dh: dstH };
  }

  // contain
  let dx = 0;
  let dy = 0;
  let dw = dstW;
  let dh = dstH;
  if (srcRatio > dstRatio) {
    dh = dstW / srcRatio;
    dy = (dstH - dh) * 0.5;
  } else if (srcRatio < dstRatio) {
    dw = dstH * srcRatio;
    dx = (dstW - dw) * 0.5;
  }
  return { sx: 0, sy: 0, sw: srcW, sh: srcH, dx, dy, dw, dh };
}

/**
 * Mount a responsive, laptop- and phone-friendly ASCII video player.
 *
 * @param {HTMLElement | string} target - Container element or CSS selector.
 * @param {Partial<typeof DEFAULTS>} userOptions
 */
export function createAsciiPlayer(target, userOptions = {}) {
  const container =
    typeof target === "string" ? document.querySelector(target) : target;
  if (!container) {
    throw new Error(`createAsciiPlayer: container not found (${target})`);
  }

  const opts = { ...DEFAULTS, ...userOptions };
  const chars = opts.chars && opts.chars.length >= 2 ? opts.chars : DEFAULT_CHARS;
  const maxCharIndex = chars.length - 1;

  // Build DOM
  const root = document.createElement("div");
  root.className = "ascii-player";
  root.style.maxWidth = `${opts.maxWidth}px`;

  const stage = document.createElement("div");
  stage.className = "ascii-player__stage";
  stage.style.maxWidth = `${opts.maxWidth}px`;
  stage.style.maxHeight = `${opts.maxHeight}px`;
  stage.style.background = opts.background;
  stage.setAttribute("role", "img");
  stage.setAttribute("aria-label", "ASCII video animation");

  const canvas = document.createElement("canvas");
  canvas.className = "ascii-player__canvas";

  const video = document.createElement("video");
  video.className = "ascii-player__video";
  video.muted = Boolean(opts.muted);
  video.defaultMuted = Boolean(opts.muted);
  video.loop = Boolean(opts.loop);
  video.playsInline = true;
  video.setAttribute("playsinline", "");
  video.setAttribute("webkit-playsinline", "");
  video.setAttribute("muted", "");
  if (opts.loop) video.setAttribute("loop", "");
  video.preload = "auto";
  video.disablePictureInPicture = true;

  // Enable CORS only for cross-origin URLs so local files/servers always work cleanly
  const isCrossOrigin = (url) => {
    try {
      const parsed = new URL(url, window.location.href);
      return (
        (parsed.protocol === "http:" || parsed.protocol === "https:") &&
        parsed.origin !== window.location.origin
      );
    } catch {
      return false;
    }
  };

  const overlay = document.createElement("div");
  overlay.className = "ascii-player__overlay";
  overlay.hidden = true;
  const overlayPill = document.createElement("span");
  overlayPill.className = "ascii-player__play-pill";
  overlayPill.textContent = "Tap to play";
  overlay.appendChild(overlayPill);

  stage.append(canvas, video, overlay);
  root.appendChild(stage);

  // Offscreen sampling canvas (reused every frame)
  const sampleCanvas = document.createElement("canvas");
  const sampleCtx = sampleCanvas.getContext("2d", { willReadFrequently: true });
  const ctx = canvas.getContext("2d", { alpha: false });

  // State
  let destroyed = false;
  let objectUrl = null;
  let mode = opts.mode === "mono" ? "mono" : "color";
  let fit = opts.fit === "cover" ? "cover" : "contain";
  let targetCols = clamp(Number(opts.cols) || DEFAULTS.cols, 20, 220);
  let stageW = 0;
  let stageH = 0;
  let dpr = 1;
  let charAspect = 0.6; // measured width / height of a monospace glyph
  let lastRenderTime = -1;
  let rafId = null;
  let vfcId = null;
  let isPlaying = false;
  let reducedMotion =
    opts.respectReducedMotion &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Optional controls UI
  let playBtn = null;
  let colorBtn = null;
  let monoBtn = null;
  let fitBtn = null;
  let coverBtn = null;
  let colsInput = null;
  let colsValue = null;

  const updateControlsUI = () => {
    if (playBtn) {
      playBtn.textContent = video.paused ? "Play" : "Pause";
      playBtn.setAttribute("aria-pressed", String(!video.paused));
    }
    if (colorBtn && monoBtn) {
      colorBtn.setAttribute("aria-pressed", String(mode === "color"));
      monoBtn.setAttribute("aria-pressed", String(mode === "mono"));
    }
    if (fitBtn && coverBtn) {
      fitBtn.setAttribute("aria-pressed", String(fit === "contain"));
      coverBtn.setAttribute("aria-pressed", String(fit === "cover"));
    }
    if (colsInput) colsInput.value = String(targetCols);
    if (colsValue) colsValue.textContent = String(targetCols);
  };

  if (opts.controls) {
    const bar = document.createElement("div");
    bar.className = "ascii-player__controls";

    const left = document.createElement("div");
    left.className = "ascii-player__group";

    playBtn = document.createElement("button");
    playBtn.type = "button";
    playBtn.className = "ascii-player__btn";
    playBtn.textContent = "Pause";
    playBtn.addEventListener("click", () => togglePlay());

    colorBtn = document.createElement("button");
    colorBtn.type = "button";
    colorBtn.className = "ascii-player__btn";
    colorBtn.textContent = "Color";
    colorBtn.addEventListener("click", () => setMode("color"));

    monoBtn = document.createElement("button");
    monoBtn.type = "button";
    monoBtn.className = "ascii-player__btn";
    monoBtn.textContent = "Mono";
    monoBtn.addEventListener("click", () => setMode("mono"));

    fitBtn = document.createElement("button");
    fitBtn.type = "button";
    fitBtn.className = "ascii-player__btn";
    fitBtn.textContent = "Fit";
    fitBtn.addEventListener("click", () => setFit("contain"));

    coverBtn = document.createElement("button");
    coverBtn.type = "button";
    coverBtn.className = "ascii-player__btn";
    coverBtn.textContent = "Fill";
    coverBtn.addEventListener("click", () => setFit("cover"));

    left.append(playBtn, colorBtn, monoBtn, fitBtn, coverBtn);

    const right = document.createElement("div");
    right.className = "ascii-player__group";

    const sliderLabel = document.createElement("label");
    sliderLabel.className = "ascii-player__label";
    sliderLabel.textContent = "Detail";

    colsInput = document.createElement("input");
    colsInput.type = "range";
    colsInput.className = "ascii-player__range";
    colsInput.min = "48";
    colsInput.max = "180";
    colsInput.step = "2";
    colsInput.value = String(targetCols);
    colsInput.addEventListener("input", () => {
      setCols(Number(colsInput.value));
    });

    colsValue = document.createElement("span");
    colsValue.textContent = String(targetCols);
    sliderLabel.append(colsInput, colsValue);
    right.appendChild(sliderLabel);

    if (opts.allowUpload) {
      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = "video/*";
      fileInput.className = "ascii-player__file-input";
      fileInput.addEventListener("change", () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        if (objectUrl) URL.revokeObjectURL(objectUrl);
        objectUrl = URL.createObjectURL(file);
        setSource(objectUrl);
      });

      const uploadBtn = document.createElement("button");
      uploadBtn.type = "button";
      uploadBtn.className = "ascii-player__btn";
      uploadBtn.textContent = "Try video";
      uploadBtn.addEventListener("click", () => fileInput.click());
      right.append(uploadBtn, fileInput);
    }

    bar.append(left, right);
    root.appendChild(bar);
  }

  container.appendChild(root);

  function measureCharAspect() {
    ctx.save();
    ctx.font = `${opts.fontWeight} 100px ${opts.fontFamily}`;
    const m = ctx.measureText("M");
    ctx.restore();
    const w = m.width || 60;
    // Standard monospace line-height factor ~1.06 keeps glyphs tight and proportional
    charAspect = clamp(w / 106, 0.45, 0.78);
  }

  function updateLayout() {
    if (destroyed) return;
    const availW = Math.min(
      Math.floor(root.clientWidth || opts.maxWidth),
      opts.maxWidth
    );
    if (availW <= 0) return;

    const explicitAspect = parseAspectRatio(opts.aspectRatio);
    const videoAspect =
      video.videoWidth > 0 && video.videoHeight > 0
        ? video.videoWidth / video.videoHeight
        : 1020 / 600;
    const targetAspect = explicitAspect || videoAspect;

    let w = availW;
    let h = Math.round(w / targetAspect);
    if (h > opts.maxHeight) {
      h = opts.maxHeight;
      w = Math.round(h * targetAspect);
    }

    // Clamp stage display size cleanly without overflowing narrow phones
    stageW = Math.max(120, Math.min(availW, w));
    stageH = Math.max(80, Math.min(opts.maxHeight, h));

    stage.style.width = `${stageW}px`;
    stage.style.height = `${stageH}px`;

    dpr = clamp(window.devicePixelRatio || 1, 1, 2);
    canvas.width = Math.round(stageW * dpr);
    canvas.height = Math.round(stageH * dpr);
    canvas.style.width = `${stageW}px`;
    canvas.style.height = `${stageH}px`;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    measureCharAspect();

    // Render current frame immediately after resize
    renderFrame(true);
  }

  function computeGrid(drawW, drawH) {
    // Scale down column count gracefully on narrow phone screens so characters stay legible
    const minCellPx = stageW < 520 ? 4.2 : 5.2;
    const maxReadableCols = Math.max(opts.minCols, Math.floor(drawW / minCellPx));
    const cols = clamp(
      Math.min(targetCols, maxReadableCols),
      Math.min(opts.minCols, maxReadableCols),
      220
    );

    const cellW = drawW / cols;
    const cellH = cellW / charAspect;
    const rows = Math.max(6, Math.round(drawH / cellH));
    const fittedCellH = drawH / rows;

    return { cols, rows, cellW, cellH: fittedCellH };
  }

  function renderFrame(force = false) {
    if (destroyed || stageW <= 0 || stageH <= 0) return;

    ctx.fillStyle = opts.background;
    ctx.fillRect(0, 0, stageW, stageH);

    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      return;
    }

    if (!force && video.currentTime === lastRenderTime) return;
    lastRenderTime = video.currentTime;

    const rect = computeCropRect(
      video.videoWidth,
      video.videoHeight,
      stageW,
      stageH,
      fit
    );

    const { cols, rows, cellW, cellH } = computeGrid(rect.dw, rect.dh);

    if (sampleCanvas.width !== cols || sampleCanvas.height !== rows) {
      sampleCanvas.width = cols;
      sampleCanvas.height = rows;
    }

    sampleCtx.drawImage(
      video,
      rect.sx,
      rect.sy,
      rect.sw,
      rect.sh,
      0,
      0,
      cols,
      rows
    );

    let pixels;
    try {
      pixels = sampleCtx.getImageData(0, 0, cols, rows).data;
    } catch {
      showOverlay("CORS blocked frame reading");
      return;
    }

    // Optional min-max normalization in mono mode (matches eye.py's cv2.normalize)
    let lumMin = 0;
    let lumRange = 255;
    if (mode === "mono" && opts.normalizeMono) {
      let minV = 255;
      let maxV = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
        if (lum < minV) minV = lum;
        if (lum > maxV) maxV = lum;
      }
      if (maxV - minV > 8) {
        lumMin = minV;
        lumRange = maxV - minV;
      }
    }

    const fontSize = Math.max(4, Math.min(cellH * 1.06, (cellW / charAspect) * 1.02));
    ctx.font = `${opts.fontWeight} ${fontSize.toFixed(2)}px ${opts.fontFamily}`;
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";

    if (mode === "mono") {
      ctx.fillStyle = opts.foreground;
    }

    const offsetX = rect.dx + cellW * 0.5;
    const offsetY = rect.dy + cellH * 0.5;

    for (let y = 0; y < rows; y++) {
      const py = offsetY + y * cellH;
      const rowOffset = y * cols * 4;
      for (let x = 0; x < cols; x++) {
        const i = rowOffset + x * 4;
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];

        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const norm = clamp((lum - lumMin) / lumRange, 0, 1);
        const charIdx = Math.floor(norm * maxCharIndex);
        const ch = chars[charIdx];

        if (ch === " ") continue;

        if (mode === "color") {
          ctx.fillStyle = `rgb(${r},${g},${b})`;
        }

        ctx.fillText(ch, offsetX + x * cellW, py);
      }
    }
  }

  function showOverlay(text) {
    overlayPill.textContent = text;
    overlay.hidden = false;
  }

  function hideOverlay() {
    overlay.hidden = true;
  }

  function cancelLoops() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (vfcId !== null && typeof video.cancelVideoFrameCallback === "function") {
      video.cancelVideoFrameCallback(vfcId);
      vfcId = null;
    }
  }

  function scheduleNextFrame() {
    if (destroyed || !isPlaying) return;
    if (typeof video.requestVideoFrameCallback === "function") {
      vfcId = video.requestVideoFrameCallback(() => {
        if (destroyed) return;
        renderFrame(false);
        scheduleNextFrame();
      });
    } else {
      rafId = requestAnimationFrame(() => {
        if (destroyed) return;
        renderFrame(false);
        scheduleNextFrame();
      });
    }
  }

  async function play() {
    if (destroyed) return;
    try {
      await video.play();
      hideOverlay();
      updateControlsUI();
    } catch {
      showOverlay("Tap to play");
      updateControlsUI();
    }
  }

  function pause() {
    video.pause();
    updateControlsUI();
  }

  function togglePlay() {
    if (video.paused) {
      play();
    } else {
      pause();
    }
  }

  function setMode(nextMode) {
    mode = nextMode === "mono" ? "mono" : "color";
    updateControlsUI();
    renderFrame(true);
  }

  function setFit(nextFit) {
    fit = nextFit === "cover" ? "cover" : "contain";
    updateControlsUI();
    renderFrame(true);
  }

  function setCols(nextCols) {
    targetCols = clamp(Number(nextCols) || DEFAULTS.cols, 20, 220);
    updateControlsUI();
    renderFrame(true);
  }

  function setSource(src) {
    if (!src || destroyed) return;
    lastRenderTime = -1;
    hideOverlay();
    if (isCrossOrigin(src)) {
      video.crossOrigin = "anonymous";
    } else {
      video.removeAttribute("crossorigin");
    }
    video.src = src;
    video.load();
  }

  // Click/tap stage to toggle play/pause
  const onStageClick = () => togglePlay();
  stage.addEventListener("click", onStageClick);

  const onLoadedMetadata = () => {
    updateLayout();
    if (typeof opts.onReady === "function") {
      opts.onReady({
        width: video.videoWidth,
        height: video.videoHeight,
        duration: video.duration,
        stageWidth: stageW,
        stageHeight: stageH,
      });
    }
  };

  const onLoadedData = () => {
    renderFrame(true);
    if (opts.autoplay && !reducedMotion) {
      play();
    } else if (reducedMotion) {
      showOverlay("Tap to play (reduced motion)");
    }
  };

  const onPlay = () => {
    isPlaying = true;
    hideOverlay();
    cancelLoops();
    scheduleNextFrame();
    updateControlsUI();
  };

  const onPause = () => {
    isPlaying = false;
    cancelLoops();
    updateControlsUI();
  };

  const onSeeked = () => renderFrame(true);

  const onError = () => {
    const msg = "Could not load video";
    showOverlay(msg);
    if (typeof opts.onError === "function") {
      opts.onError(video.error || new Error(msg));
    }
  };

  video.addEventListener("loadedmetadata", onLoadedMetadata);
  video.addEventListener("loadeddata", onLoadedData);
  video.addEventListener("play", onPlay);
  video.addEventListener("pause", onPause);
  video.addEventListener("seeked", onSeeked);
  video.addEventListener("error", onError);

  // Observe container width changes (works on rotation & responsive layouts)
  let resizeObserver = null;
  const onWindowResize = () => updateLayout();
  if (typeof ResizeObserver === "function") {
    resizeObserver = new ResizeObserver(() => updateLayout());
    resizeObserver.observe(root);
  } else {
    window.addEventListener("resize", onWindowResize);
  }

  // Pause rendering loop when tab is hidden
  const onVisibilityChange = () => {
    if (document.hidden) {
      cancelLoops();
    } else if (!video.paused) {
      scheduleNextFrame();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  // Initial setup
  updateControlsUI();
  updateLayout();
  setSource(opts.src);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelLoops();
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = null;
    }
    stage.removeEventListener("click", onStageClick);
    video.removeEventListener("loadedmetadata", onLoadedMetadata);
    video.removeEventListener("loadeddata", onLoadedData);
    video.removeEventListener("play", onPlay);
    video.removeEventListener("pause", onPause);
    video.removeEventListener("seeked", onSeeked);
    video.removeEventListener("error", onError);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    if (resizeObserver) {
      resizeObserver.disconnect();
    } else {
      window.removeEventListener("resize", onWindowResize);
    }
    root.remove();
  }

  return {
    element: root,
    video,
    canvas,
    play,
    pause,
    togglePlay,
    setMode,
    setFit,
    setCols,
    setSource,
    refresh: () => updateLayout(),
    destroy,
  };
}

export default createAsciiPlayer;
