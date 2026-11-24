/**
 * Touch controls for games that need a mouse (experimental). In fullscreen,
 * the bars beside the picture get a touchpad on the left, which moves the
 * pointer, and buttons on the right: a big one for Select (left click), and
 * smaller ones for Adjust (right click) and Escape. Your fingers stay off the
 * picture, so small things under the pointer stay visible.
 *
 * For titles with zones, the touchpad and Select also reach onto the picture,
 * unseen: its left two thirds is touchpad and its right third Select, down to
 * directTouchFrom. Below that (Lemmings' skill panel) touches go to the
 * display as usual (EmulatorInput's direct touch, which points and clicks
 * where you touch).
 *
 * For now the titles that get them are hard-coded in TOUCH_TITLES; they'll
 * come from the software catalogue later. They show in fullscreen on a touch
 * screen, or anywhere in fullscreen with #touchcontrols in the URL.
 */

import { getEmuInput } from './emu_input.js'

// directTouchFrom: fraction of the picture's height where the panel starts
const LEMMINGS = { zones: { directTouchFrom: 0.68 } };
const TOUCH_TITLES = new Map(Object.entries({
  'lemmings': LEMMINGS,
  'oh-no-more-lemmings': LEMMINGS,
  'lemmings-demo': LEMMINGS,
  'ohno-lemmings-demo': LEMMINGS,
  'lemmings-2-the-tribes': {},
}));

// Matches emu_input.js and arc.h
const MOUSE_MODE_RELATIVE = 1;

// Pointer speed: emulator pixels per CSS pixel of the picture moved, slowest
// and fastest. Slow drags move about one pixel at a time for precise
// placing; quick swipes cross the screen.
const PAD_GAIN_MIN = 0.7;
const PAD_GAIN_MAX = 3.5;
const PAD_SPEED_FULL = 2.5;  // finger speed (CSS px/ms) that gets PAD_GAIN_MAX
// The shortest press, so the emulator sees it. It reads the buttons once per
// emulated frame (see TOUCH_BUTTON_MIN_MS in emu_input.js)
const BUTTON_MIN_MS = 80;
// Narrower side bars than this and the controls go over the picture's edges
const MIN_SIDE_PX = 120;

let container, controls, zones, getSoftwareId, forced;
let config = null;  // TOUCH_TITLES entry of the title shown, or null
const coarseQuery = window.matchMedia('(pointer: coarse)');

/**
 * getId() gives the software catalogue ID of the title running, or null.
 * force shows them on any device (the touchcontrols URL parameter)
 */
export function initTouchControls(getId, force = false) {
  getSoftwareId = getId;
  forced = force;
  container = document.getElementById('display-container');
  controls = buildControls();
  zones = controls.querySelector('.tc-zones');
  container.appendChild(controls);
  container.addEventListener('fullscreenchange', () => {
    updateTouchControls();
    if (!controls.hidden)
      screen.orientation?.lock?.('landscape').catch(() => {});
  });
  new ResizeObserver(layout).observe(container);
  coarseQuery.addEventListener('change', updateTouchControls);
  updateTouchControls();
}

/** Shows or hides them, for the title running and fullscreen. */
export function updateTouchControls() {
  if (!controls)
    return;
  let title = TOUCH_TITLES.get(getSoftwareId()) ?? null;
  let show = document.fullscreenElement === container &&
             (forced || coarseQuery.matches) && title != null;
  let next = show ? title : null;
  if (next === config)
    return;
  config = next;
  controls.hidden = !show;
  zones.hidden = !config?.zones;
  if (!show)
    releaseAll();
  layout();
}

function buildControls() {
  let el = document.createElement('div');
  el.id = 'touch-controls';
  el.hidden = true;
  // The zones come first, so the side controls are above them when there's
  // too little room beside the picture
  el.innerHTML = `
    <div class="tc-zones">
      <div class="tc-zone-pad"></div>
      <div class="tc-zone-click"></div>
    </div>
    <div class="tc-side tc-left">
      <div class="tc-pad"><div class="tc-dot"></div><span class="tc-label">Move</span></div>
    </div>
    <div class="tc-side tc-right">
      <div class="tc-row">
        <button class="tc-btn tc-small" data-key="ArcEscape"><span class="tc-label">Esc</span></button>
        <button class="tc-btn tc-small" data-button="2"><span class="tc-label">Right</span></button>
      </div>
      <button class="tc-btn tc-big" data-button="1"><span class="tc-label">Click</span></button>
    </div>`;
  el.addEventListener('contextmenu', e => e.preventDefault());

  let pad = el.querySelector('.tc-pad');
  initPad(pad, pad, 'tc-active', pad.querySelector('.tc-dot'));
  // over the picture: light up the pad, without the dot, which shows where
  // a finger is on the pad itself
  initPad(el.querySelector('.tc-zone-pad'), pad, 'tc-zone-active');

  for (let btn of el.querySelectorAll('.tc-btn')) {
    let set = btn.dataset.button ? down => setMouseButton(+btn.dataset.button, down)
                                 : down => setKey(btn.dataset.key, down);
    let hold = makeHold(set, btn);
    hold.attach(btn);
    if (btn.classList.contains('tc-big'))
      hold.attach(el.querySelector('.tc-zone-click'));
  }
  return el;
}

/**
 * Sizes the side bars to the space beside the picture, and puts the zones
 * over the picture.
 */
function layout() {
  if (!controls || controls.hidden)
    return;
  let canvas = document.getElementById('canvas');
  let w = container.clientWidth, h = container.clientHeight;
  let aspect = canvas.width / canvas.height || 1.25;
  // object-fit: contain, centred
  let pw = Math.min(w, h * aspect), ph = pw / aspect;
  let side = (w - pw) / 2;
  controls.style.setProperty('--tc-side', Math.max(side, MIN_SIDE_PX) + 'px');
  controls.classList.toggle('tc-overlap', side < MIN_SIDE_PX);
  if (config?.zones) {
    Object.assign(zones.style, {
      left: side + 'px',
      top: (h - ph) / 2 + 'px',
      width: pw + 'px',
      height: ph * config.zones.directTouchFrom + 'px',
    });
  }
}

// Stop the browser's emulated mouse events after a touch reaching EmulatorInput
function touched(evt) {
  evt.preventDefault();
  evt.stopPropagation();
  getEmuInput().lastTouchTime = performance.now();
}

// -- Touchpad ----------------------------------------------------------------

/**
 * A touchpad: one finger on el moves the pointer. While it's down, visual has
 * the class active, and dot follows the finger.
 */
function initPad(el, visual, active, dot = null) {
  let id = null, lastX = 0, lastY = 0, lastT = 0;
  let restX = 0, restY = 0;   // movement not sent yet, under a whole pixel

  let placeDot = evt => {
    if (!dot)
      return;
    let r = el.getBoundingClientRect();
    dot.style.transform = `translate(${evt.clientX - r.left}px, ${evt.clientY - r.top}px)`;
  };

  el.addEventListener('pointerdown', evt => {
    touched(evt);
    if (id !== null)
      return;
    id = evt.pointerId;
    try { el.setPointerCapture(id); } catch (e) { }
    lastX = evt.clientX; lastY = evt.clientY; lastT = evt.timeStamp;
    restX = restY = 0;
    visual.classList.add(active);
    placeDot(evt);
  });

  el.addEventListener('pointermove', evt => {
    if (evt.pointerId !== id)
      return;
    touched(evt);
    let dx = evt.clientX - lastX, dy = evt.clientY - lastY;
    let dt = Math.max(1, evt.timeStamp - lastT);
    lastX = evt.clientX; lastY = evt.clientY; lastT = evt.timeStamp;
    placeDot(evt);

    let input = getEmuInput();
    if (!input.mxPtr)
      return;
    let speed = Math.min(Math.hypot(dx, dy) / dt, PAD_SPEED_FULL) / PAD_SPEED_FULL;
    let gain = PAD_GAIN_MIN + (PAD_GAIN_MAX - PAD_GAIN_MIN) * speed;
    // emulator pixels per CSS pixel of the picture
    let scale = gain * input.picture.width / Math.max(input.picture.w, 1);
    restX += dx * scale;
    restY += dy * scale;
    let mx = Math.trunc(restX), my = Math.trunc(restY);
    restX -= mx; restY -= my;
    if (mx || my) {
      // In absolute mode (after a direct touch) mx and my hold a position,
      // not movement still to be read
      if (Atomics.load(input.HEAP32, input.mouseModePtr) != MOUSE_MODE_RELATIVE) {
        Atomics.store(input.HEAP32, input.mxPtr, 0);
        Atomics.store(input.HEAP32, input.myPtr, 0);
        Atomics.store(input.HEAP32, input.mouseModePtr, MOUSE_MODE_RELATIVE);
      }
      Atomics.add(input.HEAP32, input.mxPtr, mx);
      Atomics.add(input.HEAP32, input.myPtr, my);
      Atomics.store(input.HEAP32, input.mouseModePtr, MOUSE_MODE_RELATIVE);
    }
  });

  let end = evt => {
    if (evt.pointerId !== id)
      return;
    touched(evt);
    id = null;
    visual.classList.remove(active);
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// -- Buttons -----------------------------------------------------------------

let mouseButtons = 0;       // mouse buttons held down by the touch buttons
const releases = new Set(); // functions to release each button held

function setMouseButton(bit, down) {
  mouseButtons = down ? mouseButtons | bit : mouseButtons & ~bit;
  let input = getEmuInput();
  if (input.HEAP32)
    input.setButtons(mouseButtons);
}

function setKey(name, down) {
  let input = getEmuInput();
  if (input.HEAP32)
    Atomics.store(input.HEAP32, input.arcKeyStatePtr + input.getKeyId(name), down ? 1 : 0);
}

/**
 * A button, held while a finger is on any element attached to it, for at
 * least BUTTON_MIN_MS. set(down) presses or releases it; visual shows it
 * pressed.
 */
function makeHold(set, visual) {
  let fingers = new Set(), downAt = 0, timer = null;

  let release = () => {
    clearTimeout(timer);
    timer = null;
    fingers.clear();
    releases.delete(release);
    visual.classList.remove('tc-down');
    set(false);
  };

  let down = evt => {
    touched(evt);
    try { evt.currentTarget.setPointerCapture(evt.pointerId); } catch (e) { }
    fingers.add(evt.pointerId);
    if (fingers.size > 1)
      return;
    if (timer)          // released too recently: let that release be seen first
      release(), fingers.add(evt.pointerId);
    downAt = performance.now();
    visual.classList.add('tc-down');
    releases.add(release);
    set(true);
  };

  let up = evt => {
    if (!fingers.delete(evt.pointerId))
      return;
    touched(evt);
    if (fingers.size)
      return;
    let left = BUTTON_MIN_MS - (performance.now() - downAt);
    if (left > 0)
      timer = setTimeout(release, left);
    else
      release();
  };

  return {
    attach(el) {
      el.addEventListener('pointerdown', down);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    }
  };
}

function releaseAll() {
  for (let release of [...releases])
    release();
}
