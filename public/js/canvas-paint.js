// Shared canvas paint helper for picturethis.
// Draws normalized (0..1) stroke data onto a CSS-sized canvas.
//
// A "painter" is a stateful wrapper around a 2D context that knows how to:
//   - resize the backing store on devicePixelRatio / layout changes
//   - start / extend / end a stroke by id
//   - repaint the full stored list (for late-join and undo)
//
// The protocol stores stroke widths in "canvas-pixels at the drawer's
// reported canvas.w pixel count". When painting elsewhere (a board sized
// differently), widths scale by (localCanvasWidth / drawerCanvasWidth) so
// lines keep a similar visual thickness.
(function () {
  // Catmull-Rom-ish mid-point smoothing: draws a quadratic through the
  // midpoints of consecutive segments. Gives a smoother curve than
  // raw `lineTo` without being heavy to compute.
  function strokeFromPoints(ctx, pts, color, width) {
    if (!pts.length) return;
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = Math.max(0.5, width);
    if (pts.length === 1) {
      const [x, y] = pts[0];
      ctx.beginPath();
      ctx.arc(x, y, width / 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const xc = (pts[i][0] + pts[i + 1][0]) / 2;
      const yc = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], xc, yc);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
    ctx.restore();
  }

  function createPainter(canvas) {
    // alpha:false keeps the backing store opaque — on mobile Safari / Chrome
    // the `desynchronized:true` compositor path initializes a transparent
    // canvas to black, so we paint our own white background on every clear
    // instead of relying on the stage div showing through.
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    const state = {
      // Normalized strokes rendered already. Each: { id, color, width, points }
      // where points are [[x,y]..] in 0..1.
      strokes: [],
      // In-progress strokes keyed by id. When a `draw:end` arrives we move
      // the entry from `inflight` into `strokes` so a repaint is one array.
      inflight: new Map(),
      // Canvas aspect/pixel-size the drawer reports. Used ONLY to scale brush
      // widths; coordinates are normalized so they're independent of this.
      drawerCanvasWidth: 1000,
      // Canvas background colour. Defaults to white on every device.
      bgColor: '#ffffff',
    };

    function resize() {
      // Match the backing store to the CSS size * devicePixelRatio for
      // crisp strokes on high-DPI phones and TVs.
      const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
      const cssW = canvas.clientWidth || canvas.width;
      const cssH = canvas.clientHeight || canvas.height;
      const w = Math.max(1, Math.round(cssW * dpr));
      const h = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      repaint();
    }

    function widthFor(storedWidth) {
      // The protocol's `width` is "pixels at the drawer's canvas width". Scale
      // to our local pixel width so a thick line stays thick on both screens.
      const localW = canvas.width;
      if (!state.drawerCanvasWidth || !localW) return storedWidth;
      return storedWidth * (localW / state.drawerCanvasWidth);
    }

    function paintStroke(s) {
      if (!s || !s.points || !s.points.length) return;
      const pts = s.points.map(([x, y]) => [x * canvas.width, y * canvas.height]);
      strokeFromPoints(ctx, pts, s.color, widthFor(s.width));
    }

    function clear() {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.fillStyle = state.bgColor || '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.restore();
    }

    function repaint() {
      clear();
      for (const s of state.strokes) paintStroke(s);
      for (const s of state.inflight.values()) paintStroke(s);
    }

    // Paint white immediately so the canvas doesn't flash the default opaque-
    // black fill (alpha:false) before the first resize/snapshot arrives.
    clear();

    // ---- public API ----
    return {
      canvas,
      ctx,
      state,
      resize,
      repaint,
      setDrawerCanvasWidth(w) {
        state.drawerCanvasWidth = Math.max(1, w || 1000);
      },
      setBgColor(color) {
        state.bgColor = color || '#ffffff';
        repaint();
      },
      snapshot({ strokes, currentStroke, canvasBg }) {
        if (canvasBg) state.bgColor = canvasBg;
        state.strokes = (strokes || []).map((s) => ({
          id: s.id, color: s.color, width: s.width, points: (s.points || []).slice(),
        }));
        state.inflight.clear();
        if (currentStroke && currentStroke.id) {
          state.inflight.set(currentStroke.id, {
            id: currentStroke.id,
            color: currentStroke.color,
            width: currentStroke.width,
            points: (currentStroke.points || []).slice(),
          });
        }
        repaint();
      },
      beginRemote({ id, color, width }) {
        state.inflight.set(id, { id, color, width, points: [] });
      },
      pointsRemote({ id, points }) {
        let s = state.inflight.get(id);
        if (!s) {
          // Missed the begin (ordering jitter / reconnect). Create on demand.
          s = { id, color: '#000', width: 6, points: [] };
          state.inflight.set(id, s);
        }
        if (!points || !points.length) return;
        // Draw the new segment immediately for low-latency feedback without
        // repainting the whole canvas. Join to the previous last point if
        // we have one so there's no visible gap.
        const combined = [];
        if (s.points.length) combined.push(s.points[s.points.length - 1]);
        for (const p of points) combined.push(p);
        for (const p of points) s.points.push(p);
        const pxPts = combined.map(([x, y]) => [x * canvas.width, y * canvas.height]);
        strokeFromPoints(ctx, pxPts, s.color, widthFor(s.width));
      },
      endRemote({ id }) {
        const s = state.inflight.get(id);
        if (!s) return;
        state.inflight.delete(id);
        if (s.points.length) {
          state.strokes.push(s);
          // One final clean repaint of just this stroke isn't necessary —
          // the live segments we already drew form a complete line.
        }
      },
      dropCurrent() {
        if (!state.inflight.size) return;
        state.inflight.clear();
        repaint();
      },
      undo({ id }) {
        if (!id) { state.strokes.pop(); repaint(); return; }
        const i = state.strokes.findIndex((s) => s.id === id);
        if (i !== -1) state.strokes.splice(i, 1);
        repaint();
      },
      clearAll() {
        state.strokes = [];
        state.inflight.clear();
        clear();
      },
      // Local drawing (used on the player's own device so they get zero-
      // latency feedback on their own strokes): push into inflight the
      // same way the remote path would.
      beginLocal(s) {
        state.inflight.set(s.id, { id: s.id, color: s.color, width: s.width, points: [] });
      },
      pointsLocal(id, points) {
        this.pointsRemote({ id, points });
      },
      endLocal(id) {
        this.endRemote({ id });
      },
    };
  }

  // strokeFromPoints is exposed so one-off renderers (e.g. the end-of-game
   // gallery) can reuse exactly the same stroke look as the live board.
  window.DGPainter = { create: createPainter, strokeFromPoints };
})();
