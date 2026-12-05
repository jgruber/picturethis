// Shared SVG hourglass. Port of /data/project/gametools timer.js sand logic:
// given an element with the hourglass markup inside, this wrapper adjusts the
// sand polygons based on a fraction (1=full, 0=empty) and the running flag.
//
// Usage:
//   const svg = document.querySelector('.sand-timer');
//   const hg = DGHourglass.create(svg);
//   hg.setFraction(0.5);           // half the sand remains
//   hg.setRunning(true);           // show the falling-sand stream animation
//
// The SVG markup lives in DGHourglass.markup — call `.innerHTML = markup` to
// drop it into a container, then `create(container)` to animate it.
(function () {
  const markup = `
    <svg class="hourglass-svg" viewBox="0 0 180 280" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <clipPath id="dgHgClipTop">
          <path d="M 32 22 L 148 22 C 142 60 118 102 95 136 L 85 136 C 62 102 38 60 32 22 Z" />
        </clipPath>
        <clipPath id="dgHgClipBot">
          <path d="M 95 144 C 118 178 142 220 148 258 L 32 258 C 38 220 62 178 85 144 Z" />
        </clipPath>
        <linearGradient id="dgHgWood" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#b07446"/>
          <stop offset="0.45" stop-color="#8a5027"/>
          <stop offset="1" stop-color="#4f2d12"/>
        </linearGradient>
        <linearGradient id="dgHgRod" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="#5c3517"/>
          <stop offset="0.5" stop-color="#8a5027"/>
          <stop offset="1" stop-color="#4f2d12"/>
        </linearGradient>
        <linearGradient id="dgHgSand" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#ffe9a8"/>
          <stop offset="0.35" stop-color="#f0b429"/>
          <stop offset="1" stop-color="#8f601c"/>
        </linearGradient>
        <linearGradient id="dgHgGlass" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stop-color="rgba(200,230,255,0.22)"/>
          <stop offset="0.4" stop-color="rgba(200,230,255,0.06)"/>
          <stop offset="1" stop-color="rgba(200,230,255,0.02)"/>
        </linearGradient>
        <radialGradient id="dgHgCapShine" cx="0.5" cy="0.35" r="0.6">
          <stop offset="0" stop-color="rgba(255,220,180,0.35)"/>
          <stop offset="1" stop-color="rgba(255,220,180,0)"/>
        </radialGradient>
      </defs>
      <rect x="11" y="14" width="12" height="252" rx="4" fill="url(#dgHgRod)" stroke="#2c1708" stroke-width="1"/>
      <rect x="157" y="14" width="12" height="252" rx="4" fill="url(#dgHgRod)" stroke="#2c1708" stroke-width="1"/>
      <rect x="13" y="16" width="2" height="248" rx="1" fill="rgba(255,220,180,0.3)"/>
      <rect x="159" y="16" width="2" height="248" rx="1" fill="rgba(255,220,180,0.3)"/>
      <rect x="0" y="0" width="180" height="24" rx="5" fill="url(#dgHgWood)" stroke="#2c1708" stroke-width="1.5"/>
      <rect x="6" y="4" width="168" height="16" rx="3" fill="url(#dgHgCapShine)"/>
      <rect x="4" y="6" width="172" height="1" fill="rgba(255,220,180,0.4)"/>
      <rect x="4" y="18" width="172" height="1" fill="rgba(0,0,0,0.3)"/>
      <circle cx="10" cy="12" r="2" fill="#2c1708" stroke="#d4a574" stroke-width="0.4"/>
      <circle cx="170" cy="12" r="2" fill="#2c1708" stroke="#d4a574" stroke-width="0.4"/>
      <rect x="0" y="256" width="180" height="24" rx="5" fill="url(#dgHgWood)" stroke="#2c1708" stroke-width="1.5"/>
      <rect x="6" y="260" width="168" height="16" rx="3" fill="url(#dgHgCapShine)"/>
      <rect x="4" y="262" width="172" height="1" fill="rgba(255,220,180,0.4)"/>
      <rect x="4" y="274" width="172" height="1" fill="rgba(0,0,0,0.3)"/>
      <circle cx="10" cy="268" r="2" fill="#2c1708" stroke="#d4a574" stroke-width="0.4"/>
      <circle cx="170" cy="268" r="2" fill="#2c1708" stroke="#d4a574" stroke-width="0.4"/>
      <path d="M 32 22 L 148 22 C 142 60 118 102 95 136 L 85 136 C 62 102 38 60 32 22 Z"
            fill="url(#dgHgGlass)" stroke="rgba(255,255,255,0.45)" stroke-width="1.4"/>
      <path d="M 95 144 C 118 178 142 220 148 258 L 32 258 C 38 220 62 178 85 144 Z"
            fill="url(#dgHgGlass)" stroke="rgba(255,255,255,0.45)" stroke-width="1.4"/>
      <rect x="83" y="135" width="14" height="10" fill="url(#dgHgRod)" stroke="#2c1708" stroke-width="0.8" rx="1"/>
      <g clip-path="url(#dgHgClipTop)">
        <polygon class="dg-top-sand" points="22,22 158,22 158,140 22,140" fill="url(#dgHgSand)"/>
        <path class="dg-top-sand-rim" d="" fill="none" stroke="rgba(0,0,0,0.18)" stroke-width="0.8"/>
      </g>
      <rect class="dg-sand-stream" x="88.5" y="145" width="3" height="0" fill="url(#dgHgSand)" opacity="0"/>
      <g clip-path="url(#dgHgClipBot)">
        <polygon class="dg-bot-sand" points="90,258 90,258 90,258" fill="url(#dgHgSand)"/>
        <path class="dg-bot-sand-rim" d="" fill="none" stroke="rgba(0,0,0,0.2)" stroke-width="0.8"/>
      </g>
      <path d="M 36 26 C 42 60 62 95 80 130"
            fill="none" stroke="rgba(255,255,255,0.35)" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M 36 254 C 42 220 62 185 80 150"
            fill="none" stroke="rgba(255,255,255,0.25)" stroke-width="1.6" stroke-linecap="round"/>
    </svg>`;

  // Geometry constants match the viewBox 0 0 180 280 in the markup above.
  const G = {
    bulbLeft: 22, bulbRight: 158,
    topY: 22, neckTopY: 136,
    neckBotY: 144, floorY: 258,
    centerX: 90,
  };

  function create(wrapper) {
    const topSand = wrapper.querySelector('.dg-top-sand');
    const botSand = wrapper.querySelector('.dg-bot-sand');
    const topRim = wrapper.querySelector('.dg-top-sand-rim');
    const botRim = wrapper.querySelector('.dg-bot-sand-rim');
    const stream = wrapper.querySelector('.dg-sand-stream');
    let running = false;

    function setFraction(frac) {
      const f = Math.max(0, Math.min(1, frac));
      const t = 1 - f;              // drain progress 0..1

      // Top bulb funnel: see /data/project/gametools/public/js/timer.js for
      // the derivation. In short: walls recede with t^2 (matches bulb area);
      // funnel apex drops a constant depth below the walls once drain has
      // begun; clip-path cuts the polygon to the glass curve.
      const bulbSpan = G.neckTopY - G.topY;
      const wallY = G.topY + Math.pow(t, 2) * bulbSpan;
      const funnelDepthMax = 20;
      const developFactor = Math.min(1, t / 0.05);
      const funnelY = Math.min(G.neckTopY, wallY + funnelDepthMax * developFactor);
      const PAST_LEFT = -10;
      const PAST_RIGHT = 190;
      const topPts = [
        [PAST_LEFT, wallY],
        [G.centerX, funnelY],
        [PAST_RIGHT, wallY],
        [PAST_RIGHT, G.neckTopY],
        [PAST_LEFT, G.neckTopY],
      ].map((p) => p.join(',')).join(' ');
      topSand.setAttribute('points', topPts);

      if (t > 0 && t < 1) {
        topRim.setAttribute('d', `M ${PAST_LEFT} ${wallY} L ${G.centerX} ${funnelY} L ${PAST_RIGHT} ${wallY}`);
      } else {
        topRim.setAttribute('d', '');
      }

      // Bottom cone grows upward from the floor as sand accumulates.
      const apexY = G.floorY - t * (G.floorY - G.neckBotY);
      const baseHalf = 12 + t * 68;
      const botPts = [
        [G.centerX, apexY],
        [G.centerX - baseHalf, G.floorY],
        [G.centerX + baseHalf, G.floorY],
      ].map((p) => p.join(',')).join(' ');
      botSand.setAttribute('points', botPts);
      if (t > 0) {
        botRim.setAttribute('d',
          `M ${G.centerX - baseHalf} ${G.floorY} L ${G.centerX} ${apexY} L ${G.centerX + baseHalf} ${G.floorY}`);
      } else {
        botRim.setAttribute('d', '');
      }

      // Falling-sand stream is only visible while there's sand up top AND
      // the timer is running.
      if (running && t > 0 && t < 1) {
        stream.setAttribute('y', String(G.neckBotY));
        stream.setAttribute('height', String(Math.max(0, apexY - G.neckBotY)));
      } else {
        stream.setAttribute('height', '0');
      }
    }

    function setRunning(r) {
      running = !!r;
      wrapper.classList.toggle('running', running);
    }

    return { setFraction, setRunning };
  }

  window.DGHourglass = { markup, create };
})();
