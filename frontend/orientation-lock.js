/**
 * Turns a phone to landscape when it goes fullscreen.
 *
 * The screen is locked to landscape, then released once the phone is held
 * in landscape, so it rotates freely again after that (to portrait, for the
 * touch controls). The phone's own orientation comes from the accelerometer,
 * as the screen's is fixed by the lock. Without one the lock stays until
 * fullscreen ends.
 */

const coarse = window.matchMedia('(pointer: coarse)');

/** m/s², of gravity along the screen's vertical axis, to count as held. */
const HELD_G = 6;
/** How long it has to be held like that before the lock is released. */
const HELD_MS = 300;
/** How long after releasing to check the screen hasn't gone back to portrait. */
const CHECK_MS = 600;

let session = 0;
let stopWatching = null;

/** Call on every fullscreenchange; `el` is the element that goes fullscreen. */
export function fullscreenOrientation(el) {
  session++;
  stopWatching?.();
  stopWatching = null;
  if (document.fullscreenElement != el) {
    try { screen.orientation?.unlock?.(); } catch {}
    return;
  }
  if (!coarse.matches || !screen.orientation?.lock)
    return;
  const mine = session;
  screen.orientation.lock('landscape').then(
    () => { if (mine == session) watch(mine); },
    e => console.log('orientation lock:', e.message));
}

/** Waits for the phone to be held landscape, then releases the lock. */
function watch(mine) {
  let heldSince = 0;
  let gravity = null;
  let timer = 0;

  // In the screen's frame: the device's axes are its natural orientation's,
  // and the screen is turned from that by the angle.
  const held = (angle = screen.orientation.angle) => {
    if (!gravity)
      return false;
    const turned = angle % 180 != 0;
    const vert = Math.abs(turned ? gravity.x : gravity.y);
    const horiz = Math.abs(turned ? gravity.y : gravity.x);
    return vert > HELD_G && vert > 2 * horiz;
  };

  const onMotion = evt => {
    const g = evt.accelerationIncludingGravity;
    if (g?.x == null || g?.y == null)
      return;
    gravity = g;
    if (timer)
      return;
    const now = performance.now();
    if (!held())
      heldSince = 0;
    else if (!heldSince)
      heldSince = now;
    else if (now - heldSince >= HELD_MS)
      release();
  };

  const release = () => {
    const angle = screen.orientation.angle;
    screen.orientation.unlock();
    // With the system's auto-rotate off, the screen goes back to portrait
    // although the phone is held landscape, so lock it again for good.
    timer = setTimeout(() => {
      stop();
      if (mine == session && screen.orientation.type.startsWith('portrait') && held(angle))
        screen.orientation.lock('landscape').catch(() => {});
    }, CHECK_MS);
  };

  const stop = () => {
    window.removeEventListener('devicemotion', onMotion);
    clearTimeout(timer);
  };

  window.addEventListener('devicemotion', onMotion);
  stopWatching = stop;
}
