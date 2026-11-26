/**
 * Touch controls for games that need a mouse (experimental). In landscape
 * fullscreen, the bars beside the picture get a touchpad on the left, which
 * moves the pointer, and buttons on the right: a big one for Select (left
 * click), and smaller ones for Adjust (right click) and Escape. Your fingers
 * stay off the picture, so small things under the pointer stay visible.
 *
 * In portrait, fullscreen or not, they're in a bar below the picture: the
 * touchpad in its left two thirds and Select in its right third, with Escape and
 * Adjust below them in the middle. All of the picture is direct touch.
 * With bigRight, Adjust is as big as Select, above it, and Escape is alone.
 *
 * For titles with zones, the touchpad also reaches onto the picture, unseen:
 * its left quarter, as far down as the pad goes beside it. A button
 * under the pad turns that off. In portrait the pad doesn't reach onto the
 * picture, so there's no button. The rest of the picture is direct touch,
 * pointing where the finger is: with zones.direct 'hold' Select is held while
 * the finger is down (for buttons that repeat, such as Lemmings' release
 * rate), otherwise touches go to EmulatorInput's direct touch (tap for
 * Select, long press for Menu, two fingers for Adjust; or a touchpad, for
 * games that read the mouse's movement, such as Cannon Fodder).
 *
 * A title's crop cuts off rows of the display it leaves black, so the rest
 * can be bigger. The bars are at least MIN_SIDE_PX wide, going over the
 * picture's edges when there's less room beside it.
 *
 * While a finger is down for direct touch, a magnifier above it (below it,
 * near the top) shows a live copy of what's under it, which it hides.
 *
 * On showing, and when the pad's reach is turned on or off, the pad (with its
 * part of the picture) and Click light up, then fade.
 *
 * For now the titles that get them are hard-coded in TOUCH_TITLES; they'll
 * come from the software catalogue later. They show on a touch screen in
 * landscape fullscreen or in portrait, and with #touchcontrols in the URL on
 * any screen.
 */

import { getEmuInput } from './emu_input.js'

// As fractions of the display's height, from its top (a 512-line display):
//  - crop: the rows to show, top to bottom. Lemmings leaves the top 32 and
//    the bottom 48 black (the menu's scrolling banner reaches 463, the
//    level's panel 447)
//  - zones.directOffsetY: added to a direct touch's row, in display rows.
//    Lemmings draws its picture 32 rows (16 of its pixels) lower than RISC OS
//    expects, so its pointer, and what it clicks, is that far below the OS
//    pointer position a direct touch gives
//  - bigRight: Right (Adjust) is as big as Click, above it, for games that
//    use both buttons alike
//  - zones: the pad reaches onto the picture (see above), with these options
//  - zones.noLoupe: areas where a direct touch shows no magnifier, as
//    [left, top, right, bottom] fractions of the display (Lemmings' minimap,
//    where you drag to scroll the level)
const LEMMINGS = {
  crop: { top: 32 / 512, bottom: 464 / 512 },
  zones: {
    direct: 'hold', directOffsetY: -32,
    noLoupe: [[408 / 640, 396 / 512, 624 / 640, 450 / 512]],
  },
};
const TOUCH_TITLES = new Map(Object.entries({
  'lemmings': LEMMINGS,
  'oh-no-more-lemmings': LEMMINGS,
  'lemmings-demo': LEMMINGS,
  'ohno-lemmings-demo': LEMMINGS,
  // levels are rows 0-413 (the skill panel ends at 413, starting at 330),
  // the menus 0-399. Only the start-up logos are lower (32-477, with
  // "Please wait" text). Its pointer is where the finger is: no offset
  'lemmings-2-the-tribes': {
    crop: { top: 0, bottom: 416 / 512 },
    zones: { direct: 'hold' },
  },
  // in a mission, rows 0-447. Left click moves, right click fires. No
  // direct touch: it reads the mouse's movement, so a touch can't put its
  // pointer under the finger, and the rest of the picture is a touchpad
  'cannon-fodder': {
    crop: { top: 0, bottom: 448 / 512 },
    bigRight: true,
    zones: {},
  },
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
// In portrait, the bar below the picture: at least this high, and outside
// fullscreen, this much of its width, up to this much of the window's height
const PORTRAIT_BAR_MIN_PX = 200;
const PORTRAIT_BAR_WIDTH = 0.6;
const PORTRAIT_BAR_MAX_VH = 0.5;
// How much of the picture's width, from its left, is touchpad (with zones)
const ZONE_PAD_WIDTH = 1 / 4;
// The magnifier: how much bigger than the picture it shows things, how far
// from the finger's centre it is (CSS px), to clear the finger, and the
// shortest time it's shown, so a quick tap shows what it touched
const LOUPE_ZOOM = 2;
const LOUPE_CLEAR_PX = 44;
// its size: this much of the picture's width, within these limits (CSS px)
const LOUPE_SIZE = 0.2;
const LOUPE_SIZE_MIN = 90, LOUPE_SIZE_MAX = 220;
const LOUPE_MIN_MS = 500;

let container, controls, zonePad, direct, reach, getSoftwareId, forced, getFrameLayout;
// Whether the pad reaches onto the picture (for titles with zones),
// remembered between visits
const REACH_KEY = 'arcTouchPadReach';
let padReach = true;
try { padReach = localStorage.getItem(REACH_KEY) != 'off'; } catch (e) { }
let config = null;  // TOUCH_TITLES entry of the title shown, or null
let mode = null;    // how they're shown: 'landscape', 'portrait' or null
const coarseQuery = window.matchMedia('(pointer: coarse)');
const portraitQuery = window.matchMedia('(orientation: portrait)');

/**
 * getId() gives the software catalogue ID of the title running, or null.
 * force shows them on any device (the touchcontrols URL parameter).
 * frameLayout() resolves with where the frame is in the emulator's heap
 * (frameLayout in arculator-worker.js), for the magnifier
 */
export function initTouchControls(getId, force = false, frameLayout = null) {
  getSoftwareId = getId;
  forced = force;
  getFrameLayout = frameLayout;
  container = document.getElementById('display-container');
  controls = buildControls();
  zonePad = controls.querySelector('.tc-zone-pad');
  direct = controls.querySelector('.tc-zone-direct');
  reach = controls.querySelector('.tc-reach');
  container.appendChild(controls);
  container.addEventListener('fullscreenchange', updateTouchControls);
  new ResizeObserver(layout).observe(container);
  coarseQuery.addEventListener('change', updateTouchControls);
  portraitQuery.addEventListener('change', updateTouchControls);
  updateTouchControls();
}

/** Shows or hides them, for the title running, fullscreen and orientation. */
export function updateTouchControls() {
  if (!controls)
    return;
  let title = TOUCH_TITLES.get(getSoftwareId()) ?? null;
  let fullscreen = document.fullscreenElement === container;
  let portrait = portraitQuery.matches;
  let show = title != null && (forced || coarseQuery.matches) && (fullscreen || portrait);
  let next = show ? title : null;
  let nextMode = show ? (portrait ? 'portrait' : 'landscape') : null;
  if (next === config && nextMode === mode) {
    layout();
    return;
  }
  config = next;
  mode = nextMode;
  controls.hidden = !show;
  controls.classList.toggle('tc-portrait', mode == 'portrait');
  controls.classList.toggle('tc-split', !!config?.bigRight);
  container.classList.toggle('tc-portrait-host', mode == 'portrait');
  if (mode != 'portrait')
    container.style.removeProperty('height');
  // In portrait the pad's below the picture, so it doesn't reach onto it
  reach.hidden = !config?.zones || mode == 'portrait';
  direct.hidden = config?.zones?.direct != 'hold';
  showReach();
  hint(show);
  if (!show) {
    releaseAll();
    loupe.hide(true);
    placeOverlays(null);
  }
  if (!show || (!config.crop && mode != 'portrait'))
    uncrop();
  layout();
}

/** Puts the pad onto the picture, or not, as padReach says. */
function showReach() {
  let on = !!config?.zones && padReach && mode == 'landscape';
  zonePad.hidden = !on;
  // reaching onto the picture beside it, the pad's drawn open on that side
  controls.classList.toggle('tc-zoned', on);
  reach.classList.toggle('tc-on', padReach);
  reach.setAttribute('aria-pressed', padReach);
}

function toggleReach() {
  padReach = !padReach;
  try { localStorage.setItem(REACH_KEY, padReach ? 'on' : 'off'); } catch (e) { }
  showReach();
  hint(true);
}

function buildControls() {
  let el = document.createElement('div');
  el.id = 'touch-controls';
  el.hidden = true;
  // The zones come first, so the side controls are above them when there's
  // too little room beside the picture
  el.innerHTML = `
    <div class="tc-zone-direct"></div>
    <div class="tc-zone-pad"></div>
    <div class="tc-side tc-left">
      <div class="tc-pad"><div class="tc-dot"></div><span class="tc-label">Move</span></div>
      <button class="tc-btn tc-small tc-reach"><span class="tc-label">Pad zone</span></button>
    </div>
    <canvas class="tc-loupe" hidden></canvas>
    <div class="tc-side tc-right">
      <div class="tc-row">
        <button class="tc-btn tc-small tc-esc" data-key="ArcEscape"><span class="tc-label">Esc</span></button>
        <button class="tc-btn tc-small tc-adjust" data-button="2"><span class="tc-label">Right</span></button>
      </div>
      <button class="tc-btn tc-big" data-button="1"><span class="tc-label">Click</span></button>
    </div>`;
  el.addEventListener('contextmenu', e => e.preventDefault());

  let pad = el.querySelector('.tc-pad');
  initPad(pad, pad, 'tc-active', pad.querySelector('.tc-dot'));
  // over the picture: light up the pad, without the dot, which shows where
  // a finger is on the pad itself
  initPad(el.querySelector('.tc-zone-pad'), pad, 'tc-zone-active');
  initDirect(el.querySelector('.tc-zone-direct'));
  let reachBtn = el.querySelector('.tc-reach');
  reachBtn.addEventListener('pointerdown', touched);
  reachBtn.addEventListener('pointerup', evt => { touched(evt); toggleReach(); });
  // the hint stops at the first touch, so it doesn't hide the pressed look
  el.addEventListener('pointerdown', () => el.classList.remove('tc-hint'), true);

  for (let btn of el.querySelectorAll('.tc-btn:not(.tc-reach)')) {
    let set = btn.dataset.button ? down => setMouseButton(+btn.dataset.button, down)
                                 : down => setKey(btn.dataset.key, down);
    let hold = makeHold(set, btn);
    hold.attach(btn);
  }
  return el;
}

/**
 * Sizes the controls to the space beside the picture (landscape) or below it
 * (portrait), puts the zones over the picture, and crops it.
 */
function layout() {
  if (!controls || controls.hidden)
    return;
  let canvas = document.getElementById('canvas');
  let w = container.clientWidth, h = container.clientHeight;
  let cw = canvas.width || 640, ch = canvas.height || 512;
  let crop = config?.crop ?? { top: 0, bottom: 1 };
  let rows = ch * (crop.bottom - crop.top);   // canvas rows shown
  // s is CSS px per canvas pixel; the picture shown starts at shownTop
  let s, shownTop, side;
  if (mode == 'portrait') {
    // Full width at the top, with the bar below
    s = w / cw;
    if (document.fullscreenElement === container) {
      s = Math.min(s, (h - PORTRAIT_BAR_MIN_PX) / rows);
    } else {
      // The height goes by the window's width, which a scrollbar doesn't
      // change: going by the page's, a longer page could bring in a
      // scrollbar, narrowing it, then lose it again, and so on
      let ww = innerWidth;
      let bar = Math.min(Math.max(ww * PORTRAIT_BAR_WIDTH, PORTRAIT_BAR_MIN_PX),
                         innerHeight * PORTRAIT_BAR_MAX_VH);
      container.style.height = Math.round(rows * Math.max(s, ww / cw) + bar) + 'px';
    }
    shownTop = 0;
    side = (w - cw * s) / 2;
    controls.style.setProperty('--tc-pic-h', rows * s + 'px');
    controls.style.setProperty('--tc-side', w / 3 + 'px');
    controls.classList.remove('tc-overlap');
  } else {
    // Fit the rows shown in the screen, centred
    s = Math.min(w / cw, h / rows);
    shownTop = (h - rows * s) / 2;
    side = (w - cw * s) / 2;
    controls.style.setProperty('--tc-side', Math.max(side, MIN_SIDE_PX) + 'px');
    controls.classList.toggle('tc-overlap', side < MIN_SIDE_PX);
  }
  let pw = cw * s;
  placeOverlays({ left: side, top: shownTop, width: pw, height: rows * s });
  if (config?.crop || mode == 'portrait') {
    // The whole canvas, with the rows cropped off beyond the screen's edges.
    // EmulatorInput measures it as it does any canvas, so direct touches
    // still land where they should
    Object.assign(canvas.style, {
      position: 'absolute',
      left: side + 'px',
      top: shownTop - crop.top * ch * s + 'px',
      width: pw + 'px',
      height: ch * s + 'px',
      objectFit: 'fill',
      padding: '0',
      // the rows cropped off, which would show over the portrait bar
      clipPath: `inset(${crop.top * ch * s}px 0 ${(1 - crop.bottom) * ch * s}px 0)`,
    });
  }
  if (config?.zones) {
    // the pad's part, level with it beside the picture (it ends above the
    // clickable part of Lemmings' panel), over the direct touch, which is
    // all of the picture
    const padBottom = controls.querySelector('.tc-pad').getBoundingClientRect().bottom
      - container.getBoundingClientRect().top;
    Object.assign(zonePad.style, {
      left: side + 'px',
      top: shownTop + 'px',
      width: pw * ZONE_PAD_WIDTH + 'px',
      height: Math.max(0, Math.min(padBottom, shownTop + rows * s) - shownTop) + 'px',
    });
    Object.assign(direct.style, {
      left: side + 'px',
      top: shownTop + 'px',
      width: pw + 'px',
      height: (crop.bottom - crop.top) * ch * s + 'px',
    });
  }
}

/**
 * Lights up the touch areas, fading out (style.css), when they're shown.
 * Not in portrait, where the controls are plain to see below the picture.
 */
function hint(show) {
  controls.classList.remove('tc-hint');
  if (!show || mode != 'landscape')
    return;
  void controls.offsetWidth;   // so the animation starts again
  controls.classList.add('tc-hint');
}

/**
 * Puts the page's overlays on the display (loading, paused) over the picture
 * shown, {left, top, width, height} in the display container, above the
 * controls; or back where they were with null. They'd cover the whole
 * container, controls and all.
 */
function placeOverlays(box) {
  for (let el of container.querySelectorAll('.emulator-overlay')) {
    if (box) {
      Object.assign(el.style, {
        left: box.left + 'px', top: box.top + 'px',
        width: box.width + 'px', height: box.height + 'px',
        zIndex: 15,
      });
    } else {
      for (let prop of ['left', 'top', 'width', 'height', 'z-index'])
        el.style.removeProperty(prop);
    }
  }
}

function uncrop() {
  let canvas = document.getElementById('canvas');
  for (let prop of ['position', 'left', 'top', 'width', 'height', 'object-fit', 'padding', 'clip-path'])
    canvas.style.removeProperty(prop);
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

// -- Direct touch, holding Select ---------------------------------------------

/**
 * The pointer goes where the finger is, and Select is held until it lifts.
 * The press and release go through EmulatorInput's queue, which makes them
 * last long enough to be seen, and presses after the pointer has moved.
 */
function initDirect(el) {
  let id = null, magnify = true;
  let canvas = document.getElementById('canvas');

  // whether a touch here gets the magnifier (not in zones.noLoupe)
  let wantsLoupe = evt => {
    let r = canvas.getBoundingClientRect();
    let x = (evt.clientX - r.left) / r.width, y = (evt.clientY - r.top) / r.height;
    return !(config?.zones?.noLoupe ?? []).some(
      ([left, top, right, bottom]) => x >= left && x < right && y >= top && y < bottom);
  };

  let moveTo = evt => {
    // The canvas's box is the whole display, even where cropped
    let r = canvas.getBoundingClientRect();
    let x = (evt.clientX - r.left) * canvas.width / r.width;
    let y = (evt.clientY - r.top) * canvas.height / r.height + (config?.zones?.directOffsetY ?? 0);
    getEmuInput().sendAbsMouse(Math.round(Math.min(Math.max(x, 0), canvas.width)),
                               Math.round(Math.min(Math.max(y, 0), canvas.height)));
  };

  el.addEventListener('pointerdown', evt => {
    touched(evt);
    if (id !== null || !getEmuInput().mxPtr)
      return;
    id = evt.pointerId;
    try { el.setPointerCapture(id); } catch (e) { }
    moveTo(evt);
    getEmuInput().touchPress(1);
    // a touch that starts on the minimap doesn't get it while it drags
    magnify = wantsLoupe(evt);
    if (magnify)
      loupe.show(evt.clientX, evt.clientY);
    else
      loupe.hide(true);   // not even one lingering from a tap before
  });

  el.addEventListener('pointermove', evt => {
    if (evt.pointerId !== id)
      return;
    touched(evt);
    if (magnify)
      loupe.show(evt.clientX, evt.clientY);
    // Hold the pointer still until the press has been seen
    let input = getEmuInput();
    if (input.buttonTimer && input.touchButtons != 1)
      return;
    moveTo(evt);
  });

  let end = evt => {
    if (evt.pointerId !== id)
      return;
    touched(evt);
    id = null;
    getEmuInput().touchRelease();
    loupe.hide();
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// -- Magnifier ---------------------------------------------------------------

/**
 * A square showing a live copy of the picture around a point, LOUPE_ZOOM
 * times bigger, centred on it, so a finger doesn't hide what it's touching.
 * It stays for at least LOUPE_MIN_MS, showing the result of a quick tap.
 * It's above the point, or below it when there's no room above. The pixels
 * come straight from the emulator's frame in the shared heap, each frame
 * while it's shown.
 */
const loupe = (() => {
  let el, ctx, layout = null, layoutAt = 0, x = 0, y = 0, raf = 0;
  let shownAt = 0, hideTimer = null;
  let src = document.createElement('canvas'), srcCtx = src.getContext('2d');

  // The frame's layout, asked for again now and then, as the mode can change
  function refreshLayout() {
    if (!getFrameLayout || performance.now() - layoutAt < 500)
      return;
    layoutAt = performance.now();
    getFrameLayout().then(l => { layout = l; }, () => { layout = null; });
  }

  function draw() {
    raf = requestAnimationFrame(draw);
    refreshLayout();
    let input = getEmuInput();
    if (!layout || !input.HEAP32)
      return;
    let canvas = document.getElementById('canvas');
    let r = canvas.getBoundingClientRect();
    let size = el.clientWidth;
    // the point, in frame pixels, and the area to show around it
    let kx = layout.width / r.width, ky = layout.height / r.height;
    let w = Math.max(1, Math.round(size / LOUPE_ZOOM * kx));
    let h = Math.max(1, Math.round(size / LOUPE_ZOOM * ky));
    let left = Math.round((x - r.left) * kx - w / 2);
    let top = Math.round((y - r.top) * ky - h / 2);

    let heap = new Uint8Array(input.HEAP32.buffer);
    let image = new ImageData(w, h);   // black, see-through, off the frame
    let px = image.data;
    for (let row = 0; row < h; row++) {
      let fy = top + row;
      if (fy < 0 || fy >= layout.height)
        continue;
      let x0 = Math.max(left, 0), x1 = Math.min(left + w, layout.width);
      if (x1 <= x0)
        break;
      let from = layout.offset + fy * layout.stride + x0 * 4;
      px.set(heap.subarray(from, from + (x1 - x0) * 4), (row * w + x0 - left) * 4);
    }
    for (let i = 3; i < px.length; i += 4)
      px[i] = 255;
    if (src.width != w || src.height != h) {
      src.width = w;
      src.height = h;
    }
    srcCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(src, 0, 0, el.width, el.height);
  }

  function place() {
    let box = container.getBoundingClientRect();
    let size = el.offsetWidth;
    let left = Math.min(Math.max(x - box.left - size / 2, 0), box.width - size);
    let top = y - box.top - LOUPE_CLEAR_PX - size;
    if (top < 0)
      top = y - box.top + LOUPE_CLEAR_PX;
    el.style.transform = `translate(${left}px, ${top}px)`;
  }

  return {
    show(cx, cy) {
      el ??= controls.querySelector('.tc-loupe');
      ctx ??= el.getContext('2d');
      x = cx; y = cy;
      clearTimeout(hideTimer);
      hideTimer = null;
      if (el.hidden) {
        let pw = getEmuInput().picture?.w || 640;
        let size = Math.round(Math.min(Math.max(pw * LOUPE_SIZE, LOUPE_SIZE_MIN), LOUPE_SIZE_MAX));
        el.style.width = el.style.height = size + 'px';
        el.hidden = false;
        shownAt = performance.now();
        let px = Math.round(el.clientWidth * devicePixelRatio);
        el.width = el.height = px;
        layoutAt = 0;
        raf = requestAnimationFrame(draw);
      }
      place();
    },
    // after LOUPE_MIN_MS from showing, unless now is set; live until then
    hide(now = false) {
      if (!el || el.hidden)
        return;
      clearTimeout(hideTimer);
      hideTimer = null;
      let left = LOUPE_MIN_MS - (performance.now() - shownAt);
      if (left > 0 && !now) {
        hideTimer = setTimeout(() => loupe.hide(true), left);
        return;
      }
      el.hidden = true;
      cancelAnimationFrame(raf);
    },
  };
})();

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
