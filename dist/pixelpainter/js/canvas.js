/* Progressive HTML5 Canvas oil-brushstroke renderer */

(function (global) {
  function clampChannel(val) {
    return val < 0 ? 0 : val > 255 ? 255 : val | 0;
  }

  // Deterministic [0, 1) pseudo-random helper from integer index + salt
  function hashUnit(idx, salt) {
    let h = ((idx + 1) * 374761393 + salt * 668265263) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h = h ^ (h >>> 16);
    return (h >>> 0) / 4294967296;
  }

  function toneMapColor(s, idx) {
    let r = s.r;
    let g = s.g;
    let b = s.b;

    // Preserve pure dark borders cleanly
    if (r + g + b <= 15) {
      return { r, g, b, luma: (r + g + b) / 3 };
    }

    // Soft filmic highlight knee so bright facial areas remain luminous oil paint, not chalk white
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (luma > 172) {
      const excess = luma - 172;
      const targetLuma = 172 + excess * 0.62;
      const scale = targetLuma / luma;
      r *= scale;
      g *= scale;
      b *= scale;

      // Retain subtle warm flesh undertone in compressed bright highlights
      const warmth = Math.min(1, excess / 78);
      r += 7 * warmth;
      g -= 2 * warmth;
      b -= 6 * warmth;
    }

    // Subtle organic pigment variation per brushstroke
    const toneScale = Math.min(1, luma / 50);
    const v1 = (hashUnit(idx, 1) - 0.5) * 14 * toneScale;
    const v2 = (hashUnit(idx, 2) - 0.5) * 11 * toneScale;
    const temp = (hashUnit(idx, 3) - 0.5) * 9 * toneScale;

    r = clampChannel(Math.round(r + v1 + temp));
    g = clampChannel(Math.round(g + v2));
    b = clampChannel(Math.round(b + v1 * 0.6 - temp));

    return { r, g, b, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b };
  }

  class PaintingRenderer {
    constructor(canvas, callbacks) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d", { alpha: false });
      this.callbacks = callbacks || {};

      this.strokes = [];
      this.currentIndex = 0;
      this.rafId = null;
      this.lastTimestamp = 0;
      this.strokeCarry = 0;
      this.paused = false;
      this.isRunning = false;
      this.speedValue = 44;
    }

    hasPainting() {
      return this.strokes.length > 0;
    }

    setSpeed(value) {
      this.speedValue = Math.max(5, Math.min(100, Number(value) || 44));
    }

    _strokesPerSecond() {
      const t = (this.speedValue - 5) / 95;
      return 140 * Math.pow(30, t);
    }

    loadPainting(data) {
      this.stop();
      this.strokes = Array.isArray(data.strokes) ? data.strokes : [];
      this.canvas.width = data.width;
      this.canvas.height = data.height;
      this.resetCanvasGround();
      this.currentIndex = 0;
      this.strokeCarry = 0;
      this.paused = false;
      this.isRunning = false;
    }

    resetCanvasGround() {
      const ctx = this.ctx;
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      ctx.restore();
    }

    start() {
      if (!this.strokes.length) return;
      this.stop();
      this.resetCanvasGround();
      this.currentIndex = 0;
      this.strokeCarry = 0;
      this.paused = false;
      this.isRunning = true;
      this.lastTimestamp = 0;
      this.rafId = requestAnimationFrame((ts) => this._tick(ts));
    }

    pause() {
      if (!this.isRunning || this.paused) return;
      this.paused = true;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    resume() {
      if (!this.isRunning || !this.paused) return;
      this.paused = false;
      this.lastTimestamp = 0;
      this.rafId = requestAnimationFrame((ts) => this._tick(ts));
    }

    stop() {
      this.isRunning = false;
      this.paused = false;
      if (this.rafId !== null) {
        cancelAnimationFrame(this.rafId);
        this.rafId = null;
      }
    }

    _tick(timestamp) {
      if (!this.isRunning || this.paused) return;

      if (!this.lastTimestamp) {
        this.lastTimestamp = timestamp;
      }
      const dtMs = Math.min(48, Math.max(8, timestamp - this.lastTimestamp));
      this.lastTimestamp = timestamp;

      const exactCount = (this._strokesPerSecond() * dtMs) / 1000 + this.strokeCarry;
      const visibleQuota = Math.max(1, Math.floor(exactCount));
      this.strokeCarry = exactCount - visibleQuota;

      let visibleDrawn = 0;
      let processed = 0;
      const maxPerFrame = 650;

      // Draw near-black strokes immediately so visible paint emerges from frame 1 without dead pauses
      while (
        this.currentIndex < this.strokes.length &&
        visibleDrawn < visibleQuota &&
        processed < maxPerFrame
      ) {
        const idx = this.currentIndex;
        const stroke = this.strokes[idx];
        this._drawBrushStroke(stroke, idx);
        this.currentIndex++;
        processed++;
        if (stroke.r + stroke.g + stroke.b > 15) {
          visibleDrawn++;
        }
      }

      if (this.callbacks.onProgress) {
        this.callbacks.onProgress({
          rendered: this.currentIndex,
          total: this.strokes.length,
          percent: this.strokes.length
            ? Math.round((this.currentIndex / this.strokes.length) * 100)
            : 100,
        });
      }

      if (this.currentIndex < this.strokes.length) {
        this.rafId = requestAnimationFrame((ts) => this._tick(ts));
      } else {
        this.isRunning = false;
        this.rafId = null;
        if (this.callbacks.onComplete) {
          this.callbacks.onComplete();
        }
      }
    }

    _drawBrushStroke(s, idx) {
      const ctx = this.ctx;

      // Irregular stroke length & width variation for natural hand-painted feel
      const lenJitter = 0.86 + hashUnit(idx, 4) * 0.30;
      const widthJitter = 0.88 + hashUnit(idx, 5) * 0.24;
      const halfLen = s.len * lenJitter * 0.5;
      const width = Math.max(1.0, s.w * widthJitter);
      const curve = (s.cv || 0) * (0.85 + hashUnit(idx, 6) * 0.35);

      // Soften alpha slightly on broad layers for organic overlapping transitions
      const layerOpacityScale = s.ly === 0 ? 0.84 : s.ly === 1 ? 0.86 : 0.90;
      const alpha = Math.min(0.95, s.o * layerOpacityScale);

      const { r, g, b, luma } = toneMapColor(s, idx);

      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.rotate(s.a);
      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // Soft feathered under-pass for smooth edge blending
      ctx.beginPath();
      ctx.moveTo(-halfLen * 0.96, 0);
      ctx.quadraticCurveTo(0, curve, halfLen * 0.96, 0);
      ctx.strokeStyle = `rgba(${r},${g},${b},${(alpha * 0.45).toFixed(2)})`;
      ctx.lineWidth = width * 1.14;
      ctx.stroke();

      // Core painterly stroke body
      const sStart = -halfLen * (0.88 + hashUnit(idx, 7) * 0.18);
      const sEnd = halfLen * (0.88 + hashUnit(idx, 8) * 0.18);
      ctx.beginPath();
      ctx.moveTo(sStart, 0);
      ctx.quadraticCurveTo(0, curve, sEnd, 0);
      ctx.strokeStyle = `rgba(${r},${g},${b},${(alpha * 0.82).toFixed(2)})`;
      ctx.lineWidth = width * 0.86;
      ctx.stroke();

      // Staggered irregular bristle tracks on medium and broad brushstrokes
      if (width >= 2.2 && luma >= 12) {
        const offset = width * 0.25;
        const bristleW = Math.max(0.75, width * 0.26);

        const hiDelta = Math.round(14 * Math.min(1, luma / 65) * Math.min(1, (240 - luma) / 55 + 0.2));
        const loDelta = Math.round(15 * Math.min(1, luma / 55) * Math.min(1, (245 - luma) / 60 + 0.25));

        const hiR = clampChannel(r + hiDelta);
        const hiG = clampChannel(g + Math.round(hiDelta * 0.9));
        const hiB = clampChannel(b + Math.round(hiDelta * 0.75));

        const loR = clampChannel(r - loDelta);
        const loG = clampChannel(g - Math.round(loDelta * 1.05));
        const loB = clampChannel(b - Math.round(loDelta * 0.95));

        const b1Start = -halfLen * (0.72 + hashUnit(idx, 9) * 0.28);
        const b1End = halfLen * (0.74 + hashUnit(idx, 10) * 0.26);
        ctx.beginPath();
        ctx.moveTo(b1Start, -offset);
        ctx.quadraticCurveTo(0, curve - offset, b1End, -offset);
        ctx.strokeStyle = `rgba(${hiR},${hiG},${hiB},${(alpha * 0.42).toFixed(2)})`;
        ctx.lineWidth = bristleW;
        ctx.stroke();

        const b2Start = -halfLen * (0.74 + hashUnit(idx, 11) * 0.26);
        const b2End = halfLen * (0.72 + hashUnit(idx, 12) * 0.28);
        ctx.beginPath();
        ctx.moveTo(b2Start, offset);
        ctx.quadraticCurveTo(0, curve + offset, b2End, offset);
        ctx.strokeStyle = `rgba(${loR},${loG},${loB},${(alpha * 0.36).toFixed(2)})`;
        ctx.lineWidth = bristleW;
        ctx.stroke();

        if (width >= 5.2) {
          const midOff = (hashUnit(idx, 13) - 0.5) * width * 0.28;
          ctx.beginPath();
          ctx.moveTo(-halfLen * 0.80, midOff);
          ctx.quadraticCurveTo(0, curve + midOff, halfLen * 0.82, midOff);
          ctx.strokeStyle = `rgba(${hiR},${hiG},${hiB},${(alpha * 0.28).toFixed(2)})`;
          ctx.lineWidth = Math.max(0.85, width * 0.18);
          ctx.stroke();
        }
      }

      ctx.restore();
    }

    exportPng(filename = "pixelpainter-artwork.png") {
      if (!this.hasPainting()) return;
      const link = document.createElement("a");
      link.download = filename;
      link.href = this.canvas.toDataURL("image/png");
      link.click();
    }
  }

  global.PaintingRenderer = PaintingRenderer;
})(window);
