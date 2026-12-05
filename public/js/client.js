// Shared client bootstrap for drawinggames. Reads room code from the URL,
// connects socket.io, joins with a role, and keeps `DG.state` current.
//
// Passphrases are stored under `dg:pass:<ROOM>` in localStorage; a `?pass=`
// URL parameter (used by the QR codes the board generates) is absorbed into
// storage and scrubbed out of history on first load.
(function () {
  function qs(name, dflt) {
    const u = new URL(window.location.href);
    return u.searchParams.get(name) || dflt;
  }
  const ROOM = (qs('room', 'DRAW') || 'DRAW').toUpperCase();
  const PASS_KEY = 'dg:pass:' + ROOM;

  function getPassphrase() {
    try { return localStorage.getItem(PASS_KEY) || ''; } catch (_) { return ''; }
  }
  function setPassphrase(v) {
    try {
      if (v) localStorage.setItem(PASS_KEY, v);
      else localStorage.removeItem(PASS_KEY);
    } catch (_) {}
  }

  (function absorbPassphraseFromUrl() {
    const u = new URL(window.location.href);
    const fromUrl = u.searchParams.get('pass');
    if (fromUrl) {
      setPassphrase(fromUrl);
      u.searchParams.delete('pass');
      history.replaceState(null, '', u.toString());
    }
  })();

  function showLockedScreen(errorText) {
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'dialog');
    Object.assign(overlay.style, {
      position: 'fixed', inset: '0', zIndex: '9999',
      background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #0f172a 100%)',
      color: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '24px',
    });
    overlay.innerHTML =
      '<div style="max-width:420px;width:100%;background:rgba(0,0,0,0.3);border:1px solid rgba(255,255,255,0.18);border-radius:14px;padding:28px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,0.5);">' +
      '  <h2 style="margin-top:0">Room &ldquo;' + ROOM + '&rdquo; is locked</h2>' +
      '  <p id="dgLockMsg" style="margin:8px 0 18px;color:rgba(255,255,255,0.85)">Enter the passphrase to join.</p>' +
      '  <div style="display:flex;flex-direction:column;gap:10px">' +
      '    <input id="dgLockInput" name="joinSecret" type="text" autocomplete="off" data-lpignore="true" data-1p-ignore="true" data-form-type="other" placeholder="passphrase" style="padding:10px 12px;font-size:1rem;border-radius:6px;border:1px solid rgba(255,255,255,0.3);background:rgba(0,0,0,0.3);color:#fff" />' +
      '    <button id="dgLockSubmit" type="button" style="padding:10px 16px;font-size:1rem;background:#f5c842;color:#211a04;border:none;border-radius:6px;font-weight:700;cursor:pointer">Unlock</button>' +
      '  </div>' +
      '  <p style="margin-top:14px"><a href="/" style="color:#f5c842">&larr; back to room picker</a></p>' +
      '</div>';
    document.body.appendChild(overlay);
    const input = overlay.querySelector('#dgLockInput');
    const msg = overlay.querySelector('#dgLockMsg');
    if (errorText) msg.textContent = errorText;
    input.focus();
    function submit() {
      const val = input.value;
      if (!val) return;
      setPassphrase(val);
      overlay.remove();
      window.location.reload();
    }
    overlay.querySelector('#dgLockSubmit').addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
  }

  window.DG = {
    room: ROOM,
    socket: null,
    state: null,
    connect(role, extra, onState) {
      // Favour websocket transport straight away — the one roundtrip we save
      // on long-polling upgrade is worth it for a drawing game.
      const sock = io({ transports: ['websocket', 'polling'] });
      this.socket = sock;
      sock.on('connect', () => {
        const payload = Object.assign({ code: ROOM, role, passphrase: getPassphrase() }, extra || {});
        sock.emit('join', payload, (reply) => {
          if (!reply || reply.ok !== false) return;
          if (reply.error === 'passphrase_required') {
            setPassphrase('');
            showLockedScreen('Wrong passphrase. Try again.');
          } else if (reply.error === 'room_not_found') {
            setPassphrase('');
            alert('Room "' + ROOM + '" does not exist. Create it from the home page.');
            window.location.href = '/';
          }
        });
      });
      sock.on('state', (s) => {
        this.state = s;
        if (onState) onState(s);
      });
      sock.on('room_deleted', () => {
        alert('This room was deleted.');
        window.location.href = '/';
      });
      return sock;
    },
    qs,
    getPassphrase,
    setPassphrase,
  };
})();
