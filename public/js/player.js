(function () {
  const urlSlot = DG.qs('slot', null);
  let slot = urlSlot == null ? null : Math.max(0, Math.min(9, parseInt(urlSlot, 10) || 0));
  document.getElementById('roomCode').textContent = DG.room;

  // --- main-screen refs ---
  const $brand = document.getElementById('brand');
  const $slotPicker = document.getElementById('slotPicker');
  const $slotButtons = document.getElementById('slotButtons');
  const $nameEntry = document.getElementById('nameEntry');
  const $slotLabel = document.getElementById('slotLabel');
  const $nameInput = document.getElementById('nameInput');
  const $teamSelect = document.getElementById('teamSelect');
  const $readyBtn = document.getElementById('readyBtn');
  const $pickSlotBtn = document.getElementById('pickSlotBtn');
  const $readyStatus = document.getElementById('readyStatus');

  const $lobbyStatus = document.getElementById('lobbyStatus');
  const $lobbyPlayers = document.getElementById('lobbyPlayers');

  const $waitPanel = document.getElementById('waitPanel');
  const $phaseLabel = document.getElementById('phaseLabel');
  const $meName = document.getElementById('meName');
  const $meTeam = document.getElementById('meTeam');
  const $scoresMini = document.getElementById('scoresMini');
  const $activeBanner = document.getElementById('activeBanner');
  const $phoneTimer = document.getElementById('phoneTimer');
  const $gotItBtn = document.getElementById('gotItBtn');

  const $drawPanel = document.getElementById('drawPanel');
  const $teamTag = document.getElementById('teamTag');
  const $drawerTimer = document.getElementById('drawerTimer');
  const $palette = document.getElementById('palette');
  const $widths = document.getElementById('widths');
  const $bgPicker = document.getElementById('bgPicker');
  const $undoBtn = document.getElementById('undoBtn');
  const $clearBtn = document.getElementById('clearBtn');
  const $passBtn = document.getElementById('passBtn');
  const $canvasStage = document.getElementById('canvasStage');
  const $canvas = document.getElementById('playerCanvas');
  const $gotItDrawBtn = document.getElementById('gotItDrawBtn');
  const $endTurnBtn = document.getElementById('endTurnBtn');
  const $drawTeamSwatches = document.getElementById('drawTeamSwatches');
  const $cardView = document.getElementById('cardView');
  const $cardTopic = document.getElementById('cardTopic');
  const $cardSubject = document.getElementById('cardSubject');
  const $categoryHint = document.getElementById('categoryHint');
  const $categoryValue = document.getElementById('categoryValue');

  // --- settings drawer refs ---
  const $openSettings = document.getElementById('openSettings');
  const $closeSettings = document.getElementById('closeSettings');
  const $settingsDrawer = document.getElementById('settingsDrawer');
  const $settingsBackdrop = document.getElementById('settingsBackdrop');
  const $setNumPlayers = document.getElementById('setNumPlayers');
  const $setTurnSeconds = document.getElementById('setTurnSeconds');
  const $setWinTarget = document.getElementById('setWinTarget');
  const $setSkipsPerGame = document.getElementById('setSkipsPerGame');
  const $setTeamA = document.getElementById('setTeamA');
  const $setTeamB = document.getElementById('setTeamB');
  const $skipCardBtn = document.getElementById('skipCardBtn');
  const $skipCardLeft = document.getElementById('skipCardLeft');
  const $swatchA = document.getElementById('swatchA');
  const $swatchB = document.getElementById('swatchB');
  const $timerEnabled = document.getElementById('timerEnabled');
  const $setStartGame = document.getElementById('setStartGame');
  const $setStartHint = document.getElementById('setStartHint');
  const $setStartSection = document.getElementById('setStartSection');
  const $setTurnSection = document.getElementById('setTurnSection');
  const $setGotIt = document.getElementById('setGotIt');
  const $setEndTurn = document.getElementById('setEndTurn');
  const $setPlayers = document.getElementById('setPlayers');
  const $setPassphrase = document.getElementById('setPassphrase');
  const $setSavePassphrase = document.getElementById('setSavePassphrase');
  const $setResetGame = document.getElementById('setResetGame');
  const $setDeleteRoom = document.getElementById('setDeleteRoom');

  const painter = DGPainter.create($canvas);

  // Drawing tool state
  let currentColor = '#000000';
  let currentWidth = 6;
  const WIDTHS = [3, 8, 18];

  function nameKey() { return `dg:name:${DG.room}:${slot}`; }
  function savedName() {
    if (slot == null) return '';
    try { return localStorage.getItem(nameKey()) || ''; } catch (_) { return ''; }
  }
  function saveName(name) {
    if (slot == null) return;
    try { localStorage.setItem(nameKey(), name); } catch (_) {}
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, (m) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]
    ));
  }

  let lastState = null;
  // Private card for the active drawer only. Received via `card:private`;
  // cleared locally when we're no longer drawing so it doesn't leak when
  // we next see the panel.
  let privateCard = null;
  const sock = DG.connect('player', { slot }, onState);

  sock.on('card:private', (card) => {
    privateCard = card || null;
    renderCard();
  });

  // --- canvas snapshot / live stroke relay ---
  sock.on('canvas:snapshot', (snap) => {
    if (snap && snap.canvas) painter.setDrawerCanvasWidth(snap.canvas.w);
    painter.snapshot(snap || { strokes: [], currentStroke: null });
    if (snap && snap.canvasBg && $bgPicker) $bgPicker.value = snap.canvasBg;
  });
  sock.on('canvas:size', (c) => painter.setDrawerCanvasWidth(c && c.w));
  sock.on('canvas:cleared', () => painter.clearAll());
  sock.on('canvas:undo', (m) => painter.undo(m || {}));
  sock.on('canvas:drop_current', () => painter.dropCurrent());
  sock.on('canvas:bg', (m) => {
    if (!m || !m.color) return;
    painter.setBgColor(m.color);
    if ($bgPicker) $bgPicker.value = m.color;
  });
  sock.on('draw:begin', (m) => painter.beginRemote(m));
  sock.on('draw:points', (m) => painter.pointsRemote(m));
  sock.on('draw:end', (m) => painter.endRemote(m));

  // Timer (hourglass) state kept in sync so we can show the countdown here.
  let timerState = { enabled: true, totalMs: 60000, remainingMs: 60000, running: false, endAt: null };
  sock.on('timer:state', (t) => {
    if (!t) return;
    timerState = t;
    renderPhoneTimer();
  });

  let timerTick = null;
  function fmtMs(ms) { return `${Math.max(0, Math.ceil(ms / 1000))}s`; }
  function renderPhoneTimer() {
    if (timerTick) { clearInterval(timerTick); timerTick = null; }
    const target = $drawPanel.hidden ? $phoneTimer : $drawerTimer;
    const otherEl = target === $phoneTimer ? $drawerTimer : $phoneTimer;
    otherEl.hidden = true;
    if (!lastState) return;
    const show = !!timerState.enabled && (lastState.phase === 'drawing' || lastState.phase === 'turn-ended');
    target.hidden = !show;
    if (!show) return;
    function tick() {
      const remaining = timerState.running && timerState.endAt
        ? Math.max(0, timerState.endAt - Date.now())
        : Math.max(0, timerState.remainingMs);
      target.textContent = fmtMs(remaining);
      if (remaining <= 10000 && timerState.running) target.classList.add('warning');
      else target.classList.remove('warning');
    }
    tick();
    timerTick = setInterval(tick, 200);
  }

  // ---------- state handler ----------
  function onState(state) {
    lastState = state;
    document.getElementById('roomCode').textContent = state.code;

    // Tint phone background with my team's colour.
    applyTeamTint(state);

    if (slot == null) { showSlotPicker(state); renderPhoneTimer(); renderSettings(state); return; }
    const me = state.players[slot];
    if (!me) { showSlotPicker(state); renderPhoneTimer(); renderSettings(state); return; }

    // Pencil visibility: only once the player has a name registered on the
    // server. Hidden during the slot-picker / no-name states.
    $editNameBtn.hidden = !(me && me.name);

    // 1) Lobby: name entry until ready
    if (state.phase === 'lobby' && !me.ready) {
      showPanels('name');
      $slotLabel.textContent = `Player ${slot + 1}`;
      $brand.textContent = `Player ${slot + 1}`;
      if (document.activeElement !== $nameInput) $nameInput.value = me.name || savedName();
      if (document.activeElement !== $teamSelect) $teamSelect.value = me.teamId || 'A';
      const tA = state.teams.find((t) => t.id === 'A') || {};
      const tB = state.teams.find((t) => t.id === 'B') || {};
      $teamSelect.options[0].textContent = tA.name || 'Team A';
      $teamSelect.options[1].textContent = tB.name || 'Team B';
      $pickSlotBtn.hidden = urlSlot != null;
      $readyStatus.textContent = me.joined ? 'Named — tap Ready.' : 'Enter your name.';
      renderSettings(state);
      renderPhoneTimer();
      return;
    }

    // 2) Lobby after ready: show roster
    if (state.phase === 'lobby' && me.ready) {
      showPanels('lobby');
      $brand.textContent = me.name || `Player ${slot + 1}`;
      renderLobbyPlayers(state);
      renderSettings(state);
      renderPhoneTimer();
      return;
    }

    // 3) Over: brief banner
    if (state.phase === 'over') {
      showPanels('wait');
      $brand.textContent = me.name || `Player ${slot + 1}`;
      $phaseLabel.textContent = 'over';
      const name = state.winner ? state.winner.teamName : '—';
      $activeBanner.textContent = state.winner ? `${name} wins! Tap Reset in Settings to play again.` : 'Game over.';
      renderScoresMini(state);
      $gotItBtn.hidden = true;
      $meName.textContent = me.name || `Player ${slot + 1}`;
      const myTeam = state.teams.find((t) => t.id === me.teamId);
      $meTeam.textContent = myTeam ? myTeam.name : me.teamId;
      renderPhoneTimer();
      renderSettings(state);
      return;
    }

    // 4) Playing
    $brand.textContent = me.name || `Player ${slot + 1}`;
    $phaseLabel.textContent = state.phase;
    $meName.textContent = me.name || `Player ${slot + 1}`;
    const myTeam = state.teams.find((t) => t.id === me.teamId);
    $meTeam.textContent = myTeam ? myTeam.name : me.teamId;
    renderScoresMini(state);

    if (state.activeSlot === slot) {
      // I'm drawing
      showPanels('draw');
      $teamTag.textContent = myTeam ? myTeam.name : me.teamId;
      renderPalette(state.palette || []);
      renderWidths();
      if (!$palette.querySelector('.swatch.active') && $palette.firstChild) {
        $palette.firstChild.classList.add('active');
      }
      // Team-colour swatches: the active drawer picks the board tint for their team.
      renderTeamSwatches(
        $drawTeamSwatches,
        (state.config && state.config.teamPalette) || [],
        myTeam ? myTeam.color : null,
        me.teamId,
        true,
      );
      renderCard();
      requestAnimationFrame(() => {
        painter.resize();
        reportCanvasSize();
      });
    } else {
      // Someone else drawing or between turns
      showPanels('wait');
      privateCard = null;
      const active = state.activeSlot != null ? state.players[state.activeSlot] : null;
      const activeTeam = active ? state.teams.find((t) => t.id === active.teamId) : null;
      if (active) {
        const sameTeam = active.teamId === me.teamId;
        $activeBanner.innerHTML =
          `<div><strong>${escapeHtml(active.name || ('Player ' + (active.slot + 1)))}</strong> is drawing for <strong>${escapeHtml(activeTeam ? activeTeam.name : active.teamId)}</strong>.</div>` +
          `<div class="hint" style="margin-top:6px">${sameTeam ? "Shout guesses — you're on the drawing team!" : "The other team is drawing — wait your turn."}</div>`;
        $gotItBtn.hidden = !sameTeam;
      } else {
        $activeBanner.textContent = 'Between turns…';
        $gotItBtn.hidden = true;
      }
      // Guessers see only the category.
      if (state.currentCategoryLabel && state.phase === 'drawing') {
        $categoryHint.hidden = false;
        $categoryValue.textContent = state.currentCategoryLabel;
      } else {
        $categoryHint.hidden = true;
      }
    }

    renderSettings(state);
    renderPhoneTimer();
  }

  function renderCard() {
    if (!privateCard || !lastState || lastState.activeSlot !== slot) {
      $cardView.hidden = true;
      return;
    }
    $cardView.hidden = false;
    const cats = { P: 'Person / Place / Animal', O: 'Object', A: 'Action', D: 'Difficult', AP: 'All Play' };
    $cardTopic.textContent = cats[privateCard.category] || privateCard.category || 'Card';
    $cardSubject.textContent = privateCard.subject || '—';
    const remaining = lastState && typeof lastState.skipsRemaining === 'number'
      ? lastState.skipsRemaining : 0;
    if ($skipCardLeft) $skipCardLeft.textContent = String(remaining);
    if ($skipCardBtn) $skipCardBtn.disabled = remaining <= 0;
  }

  function showPanels(which) {
    $slotPicker.hidden = which !== 'slot';
    $nameEntry.hidden  = which !== 'name';
    $lobbyStatus.hidden = which !== 'lobby';
    $waitPanel.hidden  = which !== 'wait';
    $drawPanel.hidden  = which !== 'draw';
  }

  function showSlotPicker(state) {
    showPanels('slot');
    const $edit = document.getElementById('editNameBtn');
    if ($edit) $edit.hidden = true;
    $slotButtons.innerHTML = '';
    for (let i = 0; i < state.numPlayers; i++) {
      const p = state.players[i];
      const taken = p && p.joined && p.connected;
      const b = document.createElement('button');
      b.type = 'button';
      b.className = taken ? 'ghost slot-btn' : 'primary slot-btn';
      b.textContent = `Player ${i + 1}${taken ? ' · ' + (p.name || 'taken') : ''}`;
      b.addEventListener('click', () => {
        slot = i;
        const u = new URL(window.location.href);
        u.searchParams.set('slot', String(i));
        history.replaceState(null, '', u.toString());
        // Re-join with the new slot. Must include the room passphrase —
        // without it the server silently rejects the join, no state
        // broadcast fires, and the name-entry card never shows.
        const passphrase = (typeof DG.getPassphrase === 'function') ? DG.getPassphrase() : '';
        sock.emit('join', { code: DG.room, role: 'player', slot, passphrase });
        // Safety net: if we got nothing back from the join, at least show the
        // name-entry card so the UI isn't dead. The next onState will reconcile.
        const me = lastState && lastState.players && lastState.players[i];
        if (!me || !me.ready) {
          showPanels('name');
          $slotLabel.textContent = `Player ${slot + 1}`;
          $brand.textContent = `Player ${slot + 1}`;
        }
      });
      $slotButtons.appendChild(b);
    }
  }

  function applyTeamTint(state) {
    const me = slot != null ? state.players[slot] : null;
    const myTeam = me ? state.teams.find((t) => t.id === me.teamId) : null;
    if (myTeam && myTeam.color) {
      document.body.style.setProperty('--team-color', myTeam.color);
      document.body.classList.add('team-tinted');
    } else {
      document.body.classList.remove('team-tinted');
    }
  }

  function renderScoresMini(state) {
    $scoresMini.innerHTML = '';
    for (const t of state.teams) {
      const chip = document.createElement('div');
      chip.className = 'team-chip' + (state.activeTeamId === t.id ? ' active' : '');
      chip.style.setProperty('--chip-color', t.color);
      chip.innerHTML = `<span class="dot"></span><span class="tname">${escapeHtml(t.name)}</span><span class="tscore">${t.score}</span>`;
      $scoresMini.appendChild(chip);
    }
  }

  function renderLobbyPlayers(state) {
    $lobbyPlayers.innerHTML = '';
    for (let i = 0; i < state.numPlayers; i++) {
      const p = state.players[i];
      if (!p) continue;
      const team = state.teams.find((t) => t.id === p.teamId);
      const d = document.createElement('div');
      d.className = 'pm' + (p.ready ? ' ready' : '');
      d.style.setProperty('--team-pm-color', team ? team.color : 'var(--dim)');
      d.innerHTML = `<span class="ptteam"></span><span class="ptname">${escapeHtml(p.name || 'Player ' + (i + 1))}</span>`;
      $lobbyPlayers.appendChild(d);
    }
  }

  // ---------- palette + widths ----------
  function renderPalette(palette) {
    if ($palette.childElementCount === palette.length) return;
    $palette.innerHTML = '';
    palette.forEach((color) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'swatch';
      b.style.background = color;
      b.dataset.color = color;
      if (color.toLowerCase() === '#ffffff' || color.toLowerCase() === '#fff') b.dataset.light = '1';
      if (color === currentColor) b.classList.add('active');
      b.addEventListener('click', () => {
        currentColor = color;
        $palette.querySelectorAll('.swatch').forEach((el) => {
          el.classList.toggle('active', el.dataset.color === color);
        });
      });
      $palette.appendChild(b);
    });
  }

  function renderWidths() {
    if ($widths.childElementCount === WIDTHS.length) return;
    $widths.innerHTML = '';
    WIDTHS.forEach((w) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'w';
      if (w === currentWidth) b.classList.add('active');
      const dot = document.createElement('span');
      dot.className = 'dot';
      const d = Math.min(26, Math.max(4, w * 1.4));
      dot.style.width = `${d}px`; dot.style.height = `${d}px`;
      b.appendChild(dot);
      b.addEventListener('click', () => {
        currentWidth = w;
        $widths.querySelectorAll('.w').forEach((el) => el.classList.remove('active'));
        b.classList.add('active');
      });
      $widths.appendChild(b);
    });
  }

  // ---------- drawing (low-latency) ----------
  let activeStrokeId = null;
  let pointBuffer = [];
  let rafScheduled = false;
  let drawerCanvasW = 1000;
  let drawerCanvasH = 1778;

  function reportCanvasSize() {
    const w = Math.max(1, Math.round($canvas.clientWidth));
    const h = Math.max(1, Math.round($canvas.clientHeight));
    if (w === drawerCanvasW && h === drawerCanvasH) return;
    drawerCanvasW = w; drawerCanvasH = h;
    painter.setDrawerCanvasWidth(drawerCanvasW);
    const me = DG.state && DG.state.players && slot != null ? DG.state.players[slot] : null;
    if (DG.state && DG.state.activeSlot === slot && me && me.joined) {
      sock.emit('draw:canvas', { w: drawerCanvasW, h: drawerCanvasH });
    }
  }
  function normalizePointerEvent(ev, rect) {
    const x = (ev.clientX - rect.left) / rect.width;
    const y = (ev.clientY - rect.top) / rect.height;
    return [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))];
  }
  function newStrokeId() {
    return 'p' + slot + '-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 10000).toString(36);
  }
  function scheduleFlush() {
    if (rafScheduled) return;
    rafScheduled = true;
    requestAnimationFrame(flushPoints);
  }
  function flushPoints() {
    rafScheduled = false;
    if (!activeStrokeId || !pointBuffer.length) return;
    const pts = pointBuffer; pointBuffer = [];
    sock.emit('draw:points', { strokeId: activeStrokeId, points: pts });
    painter.pointsLocal(activeStrokeId, pts);
  }
  function endStroke() {
    if (!activeStrokeId) return;
    if (pointBuffer.length) flushPoints();
    sock.emit('draw:end', { strokeId: activeStrokeId });
    painter.endLocal(activeStrokeId);
    activeStrokeId = null;
  }
  function beginStroke(ev) {
    if (!DG.state || DG.state.activeSlot !== slot) return;
    const rect = $canvas.getBoundingClientRect();
    const id = newStrokeId();
    activeStrokeId = id;
    const first = normalizePointerEvent(ev, rect);
    sock.emit('draw:begin', { strokeId: id, color: currentColor, width: currentWidth });
    painter.beginLocal({ id, color: currentColor, width: currentWidth });
    pointBuffer.push(first);
    scheduleFlush();
  }
  function extendStroke(ev) {
    if (!activeStrokeId) return;
    const rect = $canvas.getBoundingClientRect();
    const events = ev.getCoalescedEvents ? ev.getCoalescedEvents() : null;
    if (events && events.length) {
      for (const e of events) pointBuffer.push(normalizePointerEvent(e, rect));
    } else {
      pointBuffer.push(normalizePointerEvent(ev, rect));
    }
    scheduleFlush();
  }
  let drawingPointerId = null;
  $canvas.addEventListener('pointerdown', (ev) => {
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    if (drawingPointerId != null) return;
    drawingPointerId = ev.pointerId;
    try { $canvas.setPointerCapture(ev.pointerId); } catch (_) {}
    ev.preventDefault();
    beginStroke(ev);
  });
  $canvas.addEventListener('pointermove', (ev) => {
    if (ev.pointerId !== drawingPointerId) return;
    ev.preventDefault();
    extendStroke(ev);
  });
  function finishPointer(ev) {
    if (ev.pointerId !== drawingPointerId) return;
    drawingPointerId = null;
    try { $canvas.releasePointerCapture(ev.pointerId); } catch (_) {}
    endStroke();
  }
  $canvas.addEventListener('pointerup', finishPointer);
  $canvas.addEventListener('pointercancel', finishPointer);
  $canvas.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
  $canvas.addEventListener('touchmove',  (e) => e.preventDefault(), { passive: false });

  const resizeObs = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
    painter.resize(); reportCanvasSize();
  }) : null;
  if (resizeObs) resizeObs.observe($canvasStage);
  window.addEventListener('orientationchange', () => {
    setTimeout(() => { painter.resize(); reportCanvasSize(); }, 200);
  });

  // Pencil icon in the topbar: change the player's name mid-game without
  // dropping their seat or ready status.
  const $editNameBtn = document.getElementById('editNameBtn');
  $editNameBtn.addEventListener('click', async () => {
    if (slot == null) return;
    const current = (lastState && lastState.players && lastState.players[slot] && lastState.players[slot].name) || '';
    const next = await window.modalPrompt('Change your name', {
      defaultValue: current, okText: 'Save', placeholder: `Player ${slot + 1}`, allowEmpty: true,
    });
    if (next == null) return;
    const trimmed = String(next).trim().slice(0, 24) || `Player ${slot + 1}`;
    saveName(trimmed);
    sock.emit('player:setName', { slot, name: trimmed });
  });

  // ---------- button wiring ----------
  $readyBtn.addEventListener('click', () => {
    const name = ($nameInput.value || '').trim().slice(0, 24);
    if (!name) { $readyStatus.textContent = 'Type a name first.'; return; }
    saveName(name);
    sock.emit('player:setName', { slot, name });
    sock.emit('player:setTeam', { slot, teamId: $teamSelect.value });
    sock.emit('player:ready', { slot, ready: true });
  });
  $pickSlotBtn.addEventListener('click', () => {
    const u = new URL(window.location.href);
    u.searchParams.delete('slot');
    history.replaceState(null, '', u.toString());
    slot = null;
    if (lastState) showSlotPicker(lastState);
  });

  $undoBtn.addEventListener('click',  () => sock.emit('draw:undo'));
  $clearBtn.addEventListener('click', () => sock.emit('draw:clear'));
  if ($skipCardBtn) {
    $skipCardBtn.addEventListener('click', () => {
      // Cheap double-tap guard: disable until the next state lands.
      $skipCardBtn.disabled = true;
      sock.emit('player:skipCard', {}, (reply) => {
        if (!reply || !reply.ok) {
          // Re-enable so the drawer can try again (or read the server msg).
          $skipCardBtn.disabled = (lastState && lastState.skipsRemaining) ? false : true;
        }
      });
    });
  }
  if ($bgPicker) {
    $bgPicker.addEventListener('input', () => {
      painter.setBgColor($bgPicker.value);
      sock.emit('draw:setBg', { color: $bgPicker.value });
    });
  }
  $passBtn.addEventListener('click', () => {
    sock.emit('player:passTurn', {}, (r) => {
      if (r && r.ok === false) {
        if (r.error === 'no_teammate') {
          modalAlert("No teammate to pass to. Use End turn to hand the pen to the other team.", { title: 'No teammate' });
        } else {
          modalAlert('Could not pass: ' + (r.error || 'unknown'), { title: 'Pass failed' });
        }
      }
    });
  });
  $gotItDrawBtn.addEventListener('click', () => sock.emit('player:gotIt'));
  $endTurnBtn.addEventListener('click', async () => {
    const ok = await modalConfirm("End this team's turn without scoring?", { title: 'End turn', okText: 'End turn', danger: true });
    if (ok) sock.emit('host:endTurn');
  });
  $gotItBtn.addEventListener('click', () => sock.emit('player:gotIt'));

  // ---------- settings drawer ----------
  function openDrawer() {
    $settingsDrawer.hidden = false;
    $settingsBackdrop.hidden = false;
    requestAnimationFrame(() => {
      $settingsDrawer.classList.add('open');
      $settingsBackdrop.classList.add('open');
    });
  }
  function closeDrawer() {
    $settingsDrawer.classList.remove('open');
    $settingsBackdrop.classList.remove('open');
    setTimeout(() => {
      $settingsDrawer.hidden = true;
      $settingsBackdrop.hidden = true;
    }, 250);
  }
  $openSettings.addEventListener('click', openDrawer);
  $closeSettings.addEventListener('click', closeDrawer);
  $settingsBackdrop.addEventListener('click', closeDrawer);

  // ---- Universal dismissals: Cancel-to-home links + Escape handlers ----
  document.querySelectorAll('[data-cancel-home]').forEach((el) => {
    el.addEventListener('click', () => { window.location.href = '/'; });
  });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // Settings drawer takes precedence
    if (!$settingsDrawer.hidden) { e.preventDefault(); closeDrawer(); return; }
    // Pre-game cards: slot picker or name entry visible → leave to home
    if (!$slotPicker.hidden || !$nameEntry.hidden) { e.preventDefault(); window.location.href = '/'; }
  });

  function renderSettings(state) {
    if (document.activeElement !== $setNumPlayers)  $setNumPlayers.value = state.numPlayers;
    if (document.activeElement !== $setTurnSeconds) $setTurnSeconds.value = state.turnSeconds;
    if (document.activeElement !== $setWinTarget)   $setWinTarget.value   = state.winTarget;
    if ($setSkipsPerGame && document.activeElement !== $setSkipsPerGame) {
      $setSkipsPerGame.value = (state.skipsPerGame != null ? state.skipsPerGame : 2);
    }
    const tA = state.teams.find((t) => t.id === 'A');
    const tB = state.teams.find((t) => t.id === 'B');
    if (tA && document.activeElement !== $setTeamA) $setTeamA.value = tA.name;
    if (tB && document.activeElement !== $setTeamB) $setTeamB.value = tB.name;
    const palette = (state.config && state.config.teamPalette) || [];
    renderTeamSwatches($swatchA, palette, tA ? tA.color : null, 'A', state.phase === 'lobby');
    renderTeamSwatches($swatchB, palette, tB ? tB.color : null, 'B', state.phase === 'lobby');
    // Lock structural controls (player count + team names + team colours)
    // once play starts so an idle tap in Settings can't redraw the roster or
    // rename a team mid-round. turnSeconds / winTarget / timer stay editable
    // because people genuinely want to tweak pace mid-game.
    const lobby = state.phase === 'lobby';
    $setNumPlayers.disabled = !lobby;
    $setTeamA.disabled = !lobby;
    $setTeamB.disabled = !lobby;
    const lockedHint = document.getElementById('settingsLockedHint');
    if (lockedHint) lockedHint.hidden = lobby;

    $timerEnabled.checked = !!(state.timer && state.timer.enabled);

    // Start button
    const joined = state.players.slice(0, state.numPlayers).filter((p) => p.joined && p.ready);
    const teamsRepresented = new Set(joined.map((p) => p.teamId));
    const canStart = state.phase === 'lobby' && joined.length >= 2 && teamsRepresented.size >= 2;
    $setStartGame.disabled = !canStart;
    $setStartHint.textContent = canStart ? 'Ready when you are.'
      : state.phase !== 'lobby' ? 'Game already in progress.'
      : joined.length < 2 ? 'Need ≥ 2 ready players.'
      : 'Both teams need at least one player.';
    $setStartSection.hidden = state.phase !== 'lobby';

    const played = state.phase === 'drawing' || state.phase === 'turn-ended';
    $setTurnSection.hidden = !played && state.phase !== 'over';
    $setGotIt.disabled = state.phase !== 'drawing';
    $setEndTurn.disabled = state.phase !== 'drawing';

    renderSetPlayers(state);
  }

  function renderTeamSwatches(container, palette, selected, teamId, enabled) {
    const key = `${palette.length}|${selected || ''}|${enabled ? 1 : 0}`;
    if (container.dataset.state === key) return;
    container.dataset.state = key;
    container.innerHTML = '';
    for (const color of palette) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'team-swatch' + (color === selected ? ' selected' : '');
      b.style.background = color;
      b.title = color;
      b.disabled = !enabled;
      b.addEventListener('click', () => sock.emit('host:setTeamColor', { teamId, color }));
      container.appendChild(b);
    }
  }

  function renderSetPlayers(state) {
    $setPlayers.innerHTML = '';
    for (let i = 0; i < state.numPlayers; i++) {
      const p = state.players[i];
      if (!p) continue;
      const team = state.teams.find((t) => t.id === p.teamId);
      const d = document.createElement('div');
      d.className = 'pm' + (p.ready ? ' ready' : '') + (state.activeSlot === i ? ' active' : '');
      d.style.setProperty('--team-pm-color', team ? team.color : 'var(--dim)');
      d.title = 'Tap to make this player the drawer';
      d.innerHTML = `<span class="ptteam"></span><span class="ptname">${escapeHtml(p.name || 'Player ' + (i + 1))}</span>`;
      d.addEventListener('click', () => sock.emit('host:setActive', { slot: i }));
      $setPlayers.appendChild(d);
    }
  }

  // Settings bindings
  $setNumPlayers.addEventListener('change',  () => sock.emit('host:setNumPlayers', { numPlayers: Number($setNumPlayers.value) }));
  $setTurnSeconds.addEventListener('change', () => sock.emit('host:setTurnSeconds', { seconds: Number($setTurnSeconds.value) }));
  $setWinTarget.addEventListener('change',   () => sock.emit('host:setWinTarget',   { target: Number($setWinTarget.value) }));
  if ($setSkipsPerGame) {
    $setSkipsPerGame.addEventListener('change', () =>
      sock.emit('host:setSkipsPerGame', { count: Number($setSkipsPerGame.value) }));
  }
  $setTeamA.addEventListener('change', () => sock.emit('host:setTeamName', { teamId: 'A', name: $setTeamA.value }));
  $setTeamB.addEventListener('change', () => sock.emit('host:setTeamName', { teamId: 'B', name: $setTeamB.value }));
  $timerEnabled.addEventListener('change', () => sock.emit('timer:setEnabled', { enabled: $timerEnabled.checked }));

  $setStartGame.addEventListener('click', () => {
    sock.emit('host:startGame', null, (reply) => {
      if (reply && reply.ok) closeDrawer();
      else modalAlert('Could not start: ' + ((reply && reply.error) || 'unknown'), { title: 'Start failed' });
    });
  });
  $setGotIt.addEventListener('click', () => sock.emit('player:gotIt'));
  $setEndTurn.addEventListener('click', () => sock.emit('host:endTurn'));

  $setSavePassphrase.addEventListener('click', () => {
    const pp = ($setPassphrase.value || '').trim();
    if (!pp) return;
    sock.emit('host:setPassphrase', { passphrase: pp }, (reply) => {
      if (reply && reply.ok) {
        if (DG.setPassphrase) DG.setPassphrase(pp);
        $setPassphrase.value = '';
        modalAlert('Passphrase updated.', { title: 'Saved' });
      } else {
        modalAlert('Could not save: ' + ((reply && reply.error) || 'unknown'), { title: 'Save failed' });
      }
    });
  });
  $setResetGame.addEventListener('click', async () => {
    const ok = await modalConfirm('Reset the game? Clears scores and sends everyone back to the lobby.',
      { title: 'Reset game', okText: 'Reset', danger: true });
    if (ok) sock.emit('host:resetGame');
  });
  $setDeleteRoom.addEventListener('click', async () => {
    const ok = await modalConfirm(`Delete room "${DG.room}"? Everyone will be disconnected.`,
      { title: 'Delete room', okText: 'Delete', danger: true });
    if (!ok) return;
    sock.emit('host:deleteRoom', null, (reply) => {
      if (reply && reply.ok) window.location.replace('/');
      else modalAlert('Could not delete: ' + ((reply && reply.error) || 'unknown'), { title: 'Delete failed' });
    });
  });

  // ---- End-game action row (any player can trigger these — in this game
  // family every joined player is effectively a host) ----
  const $endActions = document.getElementById('endGameActions');
  const $endPlayAgain = document.getElementById('endPlayAgain');
  const $endDeleteRoom = document.getElementById('endDeleteRoom');
  const $endExit = document.getElementById('endExit');
  if ($endPlayAgain) {
    $endPlayAgain.addEventListener('click', () => sock.emit('host:resetGame'));
  }
  if ($endDeleteRoom) {
    $endDeleteRoom.addEventListener('click', async () => {
      const ok = await modalConfirm(`Delete room "${DG.room}"? Everyone will be disconnected.`,
        { title: 'Delete room', okText: 'Delete', danger: true });
      if (!ok) return;
      sock.emit('host:deleteRoom', null, (reply) => {
        if (reply && reply.ok) window.location.replace('/');
        else modalAlert('Could not delete: ' + ((reply && reply.error) || 'unknown'), { title: 'Delete failed' });
      });
    });
  }
  if ($endExit) {
    $endExit.addEventListener('click', () => window.location.replace('/'));
  }
  // Toggle visibility from the existing render pass that already knows the
  // phase. We piggyback on the state-event subscription so the actions show
  // precisely when the "wins!" banner does.
  function updateEndActionsVisibility(s) {
    if (!$endActions) return;
    $endActions.hidden = !s || s.phase !== 'over';
  }
  sock.on('state', (s) => updateEndActionsVisibility(s));
})();
