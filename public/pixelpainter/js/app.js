/* Auto-play progressive brushstroke exhibition on pure black canvas */

(function () {
  const artCanvas = document.getElementById("artCanvas");
  const renderer = new PaintingRenderer(artCanvas);

  // Natural rhythmic painting speed (~500 visible strokes/sec)
  renderer.setSpeed(44);

  async function startPainting() {
    try {
      const response = await fetch("/pixelpainter/assets/artwork.json");
      if (!response.ok) return;

      const data = await response.json();
      if (!data || !Array.isArray(data.strokes) || !data.strokes.length) return;

      renderer.loadPainting(data);
      renderer.start();
    } catch (_err) {
      // Keep the pure black canvas unobstructed if loading fails
    }
  }

  document.addEventListener("DOMContentLoaded", startPainting);
})();
