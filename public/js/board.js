(function () {
  document.getElementById('roomCode').textContent = DG.room;

  const $lobby = document.getElementById('lobby');
  const $qrGrid = document.getElementById('qrGrid');
  const $lobbyStatus = document.getElementById('lobbyStatus');
  const $play = document.getElementById('play');
  const $activeName = document.getElementById('activeName');
  const $activeTeam = document.getElementById('activeTeam');
  const $activeCategory = document.getElementById('activeCategory');
  const $scoresStrip = document.getElementById('scoresStrip');
  const $statusBanner = document.getElementById('statusBanner');
  const $stage = document.getElementById('stage');
  const $stageFrame = document.getElementById('stageFrame');
  const $canvas = document.getElementById('boardCanvas');
  const $hourglass = document.getElementById('hourglass');
  const $timerReadout = document.getElementById('timerReadout');
  const $timeRemaining = document.getElementById('timeRemaining');
  const $winner = document.getElementById('winner');
  const $winnerName = document.getElementById('winnerName');
  const $winnerScore = document.getElementById('winnerScore');

  const painter = DGPainter.create($canvas);

  // Rules overlay
  const $rulesOverlay = document.getElementById('rulesOverlay');
  const $rulesBackdrop = document.getElementById('rulesBackdrop');
  document.getElementById('openRules').addEventListener('click', () => {
    $rulesOverlay.hidden = false; $rulesBackdrop.hidden = false;
  });
  document.getElementById('closeRules').addEventListener('click', closeRules);
  $rulesBackdrop.addEventListener('click', closeRules);
  function closeRules() { $rulesOverlay.hidden = true; $rulesBackdrop.hidden = true; }
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { closeRules(); return; }
    const tag = (document.activeElement && document.activeElement.tagName) || '';
    if ((e.key === 'r' || e.key === 'R') && !/input|textarea|select/i.test(tag)) {
      if ($rulesOverlay.hidden) { $rulesOverlay.hidden = false; $rulesBackdrop.hidden = false; }
      else closeRules();
    }
  });

  // Hourglass instance is lazy (don't parse the SVG unless the feature is on).
  let hg = null;
  let timerState = { enabled: true, totalMs: 60000, remainingMs: 60000, running: false, endAt: null };
  let timerRaf = null;
  let drawerSize = { w: 1000, h: 1778 };

  function ensureHourglass() {
    if (hg) return;
    $hourglass.innerHTML = DGHourglass.markup;
    hg = DGHourglass.create($hourglass);
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (m) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
    ));
  }

  function sizeFrame() {
    const sw = $stage.clientWidth;
    const sh = $stage.clientHeight;
    if (sw <= 0 || sh <= 0) return;
    // Reserve room for hourglass + readout on either side when they're visible.
    const sideW = ($hourglass.hidden ? 0 : $hourglass.clientWidth) +
                  ($timerReadout.hidden ? 0 : $timerReadout.clientWidth) + 48;
    const availW = Math.max(100, sw - sideW);
    const drawerAr = drawerSize.w / drawerSize.h;
    const availAr = availW / sh;
    let w, h;
    if (drawerAr > availAr) { w = availW; h = Math.round(availW / drawerAr); }
    else                    { h = sh;    w = Math.round(sh * drawerAr); }
    $stageFrame.style.width = `${w}px`;
    $stageFrame.style.height = `${h}px`;
  }

  function applyCanvasSize({ w, h }) {
    drawerSize = { w, h };
    painter.setDrawerCanvasWidth(w);
    requestAnimationFrame(() => {
      sizeFrame();
      requestAnimationFrame(() => painter.resize());
    });
  }
  applyCanvasSize(drawerSize);

  function fmtMs(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function renderTimer() {
    const t = timerState;
    const show = !!t.enabled;
    $hourglass.hidden = !show;
    $timerReadout.hidden = !show;
    if (!show) {
      if (timerRaf) { cancelAnimationFrame(timerRaf); timerRaf = null; }
      sizeFrame();
      return;
    }
    ensureHourglass();
    const remaining = t.running && t.endAt
      ? Math.max(0, t.endAt - Date.now())
      : Math.max(0, t.remainingMs);
    const frac = t.totalMs > 0 ? remaining / t.totalMs : 0;
    hg.setFraction(frac);
    hg.setRunning(!!t.running);
    $timeRemaining.textContent = fmtMs(remaining);
    $timeRemaining.classList.toggle('warn', t.running && remaining > 0 && remaining <= 10000);
    $timeRemaining.classList.toggle('done', !t.running && remaining === 0 && t.totalMs > 0);
    sizeFrame();
    if (t.running && remaining > 0 && !timerRaf) {
      timerRaf = requestAnimationFrame(function loop() {
        timerRaf = null;
        renderTimer();
      });
    }
  }

  // One-shot join token cached per board load. We refresh well before TTL so
  // the QR codes on screen stay redeemable without flickering URLs. Null
  // until the first mint lands.
  let joinToken = null;
  let joinTokenExpiresAt = 0;
  let joinTokenInFlight = null;
  const JOIN_TOKEN_REFRESH_LEAD_MS = 60 * 1000;

  async function ensureJoinToken(code) {
    const pass = DG.getPassphrase ? DG.getPassphrase() : '';
    if (!pass) return '';
    const now = Date.now();
    if (joinToken && now < joinTokenExpiresAt - JOIN_TOKEN_REFRESH_LEAD_MS) {
      return joinToken;
    }
    if (joinTokenInFlight) return joinTokenInFlight;
    joinTokenInFlight = (async () => {
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(code)}/joinToken`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ passphrase: pass }),
        });
        const j = await res.json();
        if (!j || !j.ok) throw new Error(j && j.error || 'mint_failed');
        joinToken = j.token;
        joinTokenExpiresAt = j.expiresAt;
        return joinToken;
      } catch (_) {
        return '';
      } finally {
        joinTokenInFlight = null;
      }
    })();
    return joinTokenInFlight;
  }

  function playerPageUrl(slot, code, tokenOverride) {
    const base = window.location.origin + '/player.html';
    const pass = DG.getPassphrase ? DG.getPassphrase() : '';
    let url = `${base}?room=${encodeURIComponent(code)}&slot=${slot}`;
    // Prefer the one-shot token so the plaintext passphrase never shows up
    // on the big board. Fall back to ?pass= only if token minting failed
    // (a no-passphrase room doesn't need either).
    const tk = tokenOverride != null ? tokenOverride : joinToken;
    if (tk) url += `&join=${encodeURIComponent(tk)}`;
    else if (pass) url += `&pass=${encodeURIComponent(pass)}`;
    return url;
  }

  // Remember what token the on-screen QRs were drawn with. When ensureJoinToken
  // produces a newer one we repaint; otherwise we leave them alone, so renders
  // triggered by mint callbacks don't loop forever.
  let qrTokenInUse = null;
  function renderLobby(state) {
    $lobby.hidden = false;
    $play.hidden = true;
    $winner.hidden = true;
    $qrGrid.innerHTML = '';
    const code = state.code;
    const pass = DG.getPassphrase ? DG.getPassphrase() : '';
    // Kick a mint if the room needs one; a later arrival triggers a repaint
    // only when the token value actually changes.
    if (pass) {
      ensureJoinToken(code).then((tk) => {
        if (tk && tk !== qrTokenInUse && !$lobby.hidden) renderLobby(state);
      });
    }
    qrTokenInUse = joinToken;
    const teamColor = (id) => {
      const t = state.teams.find((x) => x.id === id);
      return t ? t.color : '#777';
    };
    const teamName = (id) => {
      const t = state.teams.find((x) => x.id === id);
      return t ? t.name : id;
    };
    for (let i = 0; i < state.numPlayers; i++) {
      const p = state.players[i];
      const url = playerPageUrl(i, state.code);
      const cell = document.createElement('div');
      cell.className = 'qr-cell' + (p && p.joined ? ' joined' : '');
      const tid = (p && p.teamId) || 'A';
      let status;
      if (p && p.ready) status = `✓ Ready: ${escapeHtml(p.name || '?')}`;
      else if (p && p.joined) status = `Named: ${escapeHtml(p.name || '?')}`;
      else status = 'Scan to join';
      cell.innerHTML =
        `<div class="team-pill" style="background:${teamColor(tid)}">${escapeHtml(teamName(tid))}</div>` +
        `<img src="/qr?data=${encodeURIComponent(url)}" alt="QR for slot ${i + 1}" />` +
        `<a class="slot-label" href="${url}" target="_blank" rel="noopener">Player ${i + 1}</a>` +
        `<div class="status">${status}</div>`;
      $qrGrid.appendChild(cell);
    }
    const joined = state.players.slice(0, state.numPlayers).filter((p) => p.joined && p.ready);
    const teamsRep = new Set(joined.map((p) => p.teamId));
    $lobbyStatus.textContent =
      joined.length >= 2 && teamsRep.size >= 2
        ? 'Ready to start. Anyone can open ⚙ Settings on their phone to tap Start game.'
        : `${joined.length} ready — need ≥ 2 players across ≥ 2 teams.`;
  }

  function renderPlay(state) {
    $lobby.hidden = true;
    $play.hidden = state.phase === 'over';
    $winner.hidden = state.phase !== 'over';
    if (state.phase === 'over' && state.winner) {
      $winnerName.textContent = state.winner.teamName;
      $winnerScore.textContent = state.winner.score;
      return;
    }

    const active = state.activeSlot != null ? state.players[state.activeSlot] : null;
    const activeTeam = active ? state.teams.find((t) => t.id === active.teamId) : null;
    $activeName.textContent = active ? (active.name || `Player ${active.slot + 1}`) : '—';
    $activeTeam.textContent = activeTeam ? activeTeam.name : '';
    $activeTeam.style.color = activeTeam ? activeTeam.color : '';

    $scoresStrip.innerHTML = '';
    for (const t of state.teams) {
      const el = document.createElement('div');
      el.className = 'team-score' + (state.activeTeamId === t.id ? ' active' : '');
      el.style.setProperty('--team-dot', t.color);
      el.innerHTML = `<div class="tname">${escapeHtml(t.name)}</div><div class="tscore">${t.score}</div>`;
      $scoresStrip.appendChild(el);
    }

    // Public category label — shown while a turn is running so guessers on
    // the big screen can see the hint along with the drawing.
    if (state.currentCategoryLabel && state.phase === 'drawing') {
      $activeCategory.hidden = false;
      $activeCategory.textContent = state.currentCategoryLabel;
    } else {
      $activeCategory.hidden = true;
    }

    // Status banner: either the room's broadcast message, or the revealed
    // word from the just-ended turn.
    let banner = state.message || '';
    if (state.revealedCard && state.revealedCard.subject) {
      const sub = state.revealedCard.subject;
      banner = banner
        ? `${banner} — the word was "${sub}"`
        : `The word was "${sub}"`;
    }
    $statusBanner.textContent = banner;

    if (state.canvas && (state.canvas.w !== drawerSize.w || state.canvas.h !== drawerSize.h)) {
      applyCanvasSize(state.canvas);
    }
  }

  // ---- socket lifecycle ----
  const sock = DG.connect('board', null, (state) => {
    // Tint the board background with the active drawer's team colour.
    const active = state.activeSlot != null ? state.players[state.activeSlot] : null;
    const activeTeam = active ? state.teams.find((t) => t.id === active.teamId) : null;
    if (activeTeam && activeTeam.color && state.phase !== 'lobby' && state.phase !== 'over') {
      document.body.style.setProperty('--team-color', activeTeam.color);
      document.body.classList.add('team-tinted');
    } else {
      document.body.classList.remove('team-tinted');
    }
    if (state.timer) { timerState = state.timer; renderTimer(); }
    if (state.phase === 'lobby') renderLobby(state);
    else renderPlay(state);
  });

  sock.on('canvas:snapshot', (snap) => {
    if (snap && snap.canvas) applyCanvasSize(snap.canvas);
    painter.snapshot(snap || { strokes: [], currentStroke: null });
  });
  sock.on('canvas:size', (c) => applyCanvasSize(c));
  sock.on('canvas:cleared', () => painter.clearAll());
  sock.on('canvas:undo', (m) => painter.undo(m || {}));
  sock.on('canvas:drop_current', () => painter.dropCurrent());
  sock.on('canvas:bg', (m) => { if (m && m.color) painter.setBgColor(m.color); });
  sock.on('draw:begin', (m) => painter.beginRemote(m));
  sock.on('draw:points', (m) => painter.pointsRemote(m));
  sock.on('draw:end', (m) => painter.endRemote(m));

  sock.on('timer:state', (t) => {
    if (!t) return;
    timerState = t;
    renderTimer();
  });

  window.addEventListener('resize', () => {
    requestAnimationFrame(() => { sizeFrame(); painter.resize(); });
  });

  // ---- End-of-game "Download drawings" gallery ----
  // Fetches the archived turns from the server, renders each onto its own
  // canvas with a caption (round #, team, subject, outcome), composites the
  // lot into a vertical strip, and triggers a PNG download.
  const $downloadBtn = document.getElementById('downloadGalleryBtn');
  const $galleryHint = document.getElementById('galleryHint');
  if ($downloadBtn) {
    $downloadBtn.addEventListener('click', async () => {
      $downloadBtn.disabled = true;
      $galleryHint.textContent = 'Building…';
      try {
        const res = await fetch(`/api/rooms/${encodeURIComponent(DG.room)}/gallery`);
        const j = await res.json();
        if (!j.ok) throw new Error(j.error || 'gallery_fetch_failed');
        if (!j.turns.length) throw new Error('no_turns');
        const blob = await buildGalleryPng(j);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `picturethis-${DG.room}-${new Date().toISOString().slice(0,10)}.png`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        $galleryHint.textContent = `Saved ${j.turns.length} drawing${j.turns.length === 1 ? '' : 's'}.`;
      } catch (e) {
        $galleryHint.textContent = e.message === 'no_turns'
          ? 'No completed turns to save.'
          : 'Could not build gallery.';
      } finally {
        $downloadBtn.disabled = false;
      }
    });
  }

  async function buildGalleryPng(data) {
    // Render each turn into a tile. Tile = fixed-width image area + caption.
    // Then stack tiles vertically into one PNG with a title row at the top.
    const TILE_W = 900;        // image area pixels
    const IMAGE_PAD = 24;      // space inside the tile around the drawing
    const CAPTION_H = 96;      // caption band height
    const GAP = 20;            // between tiles
    const TITLE_H = 110;

    const tiles = data.turns.map((t) => {
      // Preserve the drawer's aspect ratio for each turn individually.
      const aspect = t.canvas.h / Math.max(1, t.canvas.w);
      const imgW = TILE_W - IMAGE_PAD * 2;
      const imgH = Math.max(120, Math.min(1400, Math.round(imgW * aspect)));
      return { turn: t, imgW, imgH, tileH: imgH + IMAGE_PAD * 2 + CAPTION_H };
    });
    const totalH = TITLE_H + GAP + tiles.reduce((s, t) => s + t.tileH + GAP, 0);

    const out = document.createElement('canvas');
    out.width = TILE_W;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(0, 0, out.width, out.height);
    // Title
    ctx.fillStyle = '#fef3c7';
    ctx.font = 'bold 36px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(`Picture This — ${data.code}`, out.width / 2, 46);
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '20px system-ui, -apple-system, sans-serif';
    const w = data.winner;
    ctx.fillText(
      w ? `Winner: ${w.teamName} (${w.score})` : 'Game over',
      out.width / 2, 86);

    let y = TITLE_H + GAP;
    for (const { turn, imgW, imgH, tileH } of tiles) {
      // Tile background
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(0, y, out.width, tileH);
      // Drawing area
      const ix = IMAGE_PAD;
      const iy = y + IMAGE_PAD;
      ctx.fillStyle = turn.canvasBg || '#ffffff';
      ctx.fillRect(ix, iy, imgW, imgH);
      // Render strokes into the drawing area. The server stores normalized
      // (0..1) coordinates and widths relative to the drawer's canvas width.
      const drawerW = Math.max(1, turn.canvas.w);
      for (const s of turn.strokes) {
        const pts = s.points.map(([nx, ny]) => [ix + nx * imgW, iy + ny * imgH]);
        const widthScaled = s.width * (imgW / drawerW);
        DGPainter.strokeFromPoints(ctx, pts, s.color, widthScaled);
      }
      // Caption band
      const capY = iy + imgH;
      // Team color strip on the left
      if (turn.teamColor) {
        ctx.fillStyle = turn.teamColor;
        ctx.fillRect(ix, capY + 14, 10, CAPTION_H - 28);
      }
      // Caption text
      const outcomeLabel = turn.outcome === 'got' ? '✓ Got it'
        : turn.outcome === 'timeout' ? 'Timed out'
        : 'Ended';
      const captionX = ix + 24;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillStyle = '#fef3c7';
      ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
      ctx.fillText(`#${turn.index} · ${turn.subject}`, captionX, capY + 40);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '18px system-ui, -apple-system, sans-serif';
      ctx.fillText(
        `${turn.categoryLabel || ''} — drawn by ${turn.drawerName} (${turn.teamName || '?'}) — ${outcomeLabel}`,
        captionX, capY + 68,
      );
      y += tileH + GAP;
    }

    return await new Promise((resolve) => out.toBlob(resolve, 'image/png'));
  }
})();
