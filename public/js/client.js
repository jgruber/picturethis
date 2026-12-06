// Project-specific room bootstrap. All heavy lifting is in room-client-node.
// Preserves the pre-refactor picturethis slate background and gold accent
// so nothing visible changes.
window.DG = RoomClient.create({
  globalName:   'DG',
  storagePrefix:'dg:pass:',
  defaultRoom:  'DRAW',
  accent:       '#fcbf49',
  bgGradient:   'linear-gradient(135deg, #0f172a 0%, #1e293b 50%, #0f172a 100%)',
});
