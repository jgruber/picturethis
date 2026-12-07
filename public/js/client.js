// Project-specific room bootstrap. All heavy lifting is in room-client-node.
// Picture This uses a slate-to-teal palette distinct from the family's
// default purple (showme / trivianight / superkaraoke), with the same
// gold accent.
window.DG = RoomClient.create({
  globalName:   'DG',
  storagePrefix:'dg:pass:',
  defaultRoom:  'DRAW',
  accent:       '#fcbf49',
  bgGradient:   'linear-gradient(135deg, #0f172a 0%, #164e63 50%, #0f172a 100%)',
});

// One-shot QR join-token flow: if the URL carries ?join=TOKEN (the lobby
// board now puts those in its QR codes instead of the plaintext ?pass=),
// redeem it against the server, stash the returned passphrase under the
// same key RoomClient uses, then strip the token from the URL and reload
// without it. The reload path lets RoomClient's normal connect/join flow
// pick up the newly-stored passphrase without any special wiring here —
// we never touch the socket from inside this bootstrap.
(function redeemJoinToken() {
  const u = new URL(window.location.href);
  const token = u.searchParams.get('join');
  if (!token) return;
  const room = (u.searchParams.get('room') || DG.room || 'DRAW').toUpperCase();
  fetch(`/api/rooms/${encodeURIComponent(room)}/redeemJoinToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  }).then((r) => r.json()).then((j) => {
    if (!j || !j.ok) {
      // Bad / already-redeemed / expired token. Strip it and let the normal
      // passphrase gate ask the user — the stored passphrase (if any) still
      // works, otherwise the locked screen prompts.
      u.searchParams.delete('join');
      history.replaceState(null, '', u.toString());
      return;
    }
    try { localStorage.setItem('dg:pass:' + room, j.passphrase || ''); } catch (_) {}
    u.searchParams.delete('join');
    // Reload so RoomClient's module-time absorbPassphraseFromUrl runs with
    // the stored passphrase already in localStorage. Cleaner than reaching
    // into its internals from here.
    window.location.replace(u.toString());
  }).catch(() => {
    u.searchParams.delete('join');
    history.replaceState(null, '', u.toString());
  });
})();
