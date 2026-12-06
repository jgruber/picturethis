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
