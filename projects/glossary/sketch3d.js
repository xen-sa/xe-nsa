// sketch3d.js — the 3D version of the mind map (the 2D version is sketch.js / index.html).
//
// Every concept and quote has a position in space. The view is a perspective camera
// drawn onto an ordinary 2D canvas, so text stays crisp: things closer to you are
// larger and readable, things further away shrink to dots and fade into the dark.
//
//   move the cursor the camera turns toward it (nothing happens while it's near the
//                   middle; the further toward an edge, the faster it turns).
//                   Focused on something, it circles around it instead.
//   shift-drag      slide the view sideways / up and down
//   scroll          fly forward / back through the space
//   pinch           move closer to / further from what you're looking at
//   W A S D / arrows  fly; Q / E down / up
//   space           go to whatever linked thing is closest to the middle of the screen
//   (clicking doesn't select; space follows the same path rules as 2D: the first
//                   one is free, then only concept → its quote → that quote's concept …)
//   drag a highlighted quote/concept   move it (in the plane facing you)
//   esc             reset

// ---------------------------------------------------------------- config
const FONTS = { concept: "Instrument Serif", quote: "Newsreader", ui: "IBM Plex Mono", note: "Reenie Beanie" };

const COLORS = {
  paper: "#121110",
  ink: "#ece6da",
  grey: "#5a5650",
  faint: "#6b665e",
  highlight: "#ff4a3a",
};

// notes (from the sheet's Notes tab) are drawn handwritten
// tilt: each note leans left or right by between minTilt and maxTilt (radians; 0.07 ≈ 4°, 0.21 ≈ 12°)
const NOTE = { size: 9.5, lead: 10.5, minTilt: 0.07, maxTilt: 0.21 };

const MEASURE = 10; // text is measured at this multiple of its size, for accuracy

const Q = { size: 6, lead: 7.9, width: 128, pad: 6, citeSize: 4.6 };

const VIEW = {
  focal: 0.95,        // focal length as a fraction of screen height
  near: 12,           // anything closer than this to the camera is not drawn
  cardsFrom: 1.05,    // on-screen scale (px per world unit) where cards start to appear
  cardsTo: 1.7,       // … and are fully visible
  tooCloseFrom: 7,    // cards this close start fading so they don't fill the screen
  tooCloseTo: 12,
};

const MOTION = { home: 0.025, orbit: 0.05, door: 0.04, drift: 10, fly: 9 };

const SUB_SCALE = 0.5;
const LABEL_PAD = 7;

// ---------------------------------------------------------------- state
let graph = null;
let nodes = [];
// camera: looks at target (tx,ty,tz) from `dist` away, turned by yaw / pitch
let cam = { tx: 0, ty: 0, tz: 0, dist: 1200, yaw: 0.5, pitch: -0.25 };
let camTarget = null;
let autoSpin = true;
let focus = null, selected = null, trail = [];
let hoverNode = null;
let dimOthers = false; // true once something is chosen: unlinked things turn grey
let pointer = { down: false, moved: false, x: 0, y: 0, startX: 0, startY: 0, dragNode: null, mode: "rotate" };
let canvasEl;
let F = 1; // focal length in px
let basis = null; // camera vectors for this frame

// ---------------------------------------------------------------- p5
function setup() {
  const cnv = createCanvas(windowWidth, windowHeight);
  cnv.parent("stage");
  canvasEl = cnv.elt;
  textAlign(LEFT, TOP);
  bindInput();
  Promise.all([
    loadGraph(),
    document.fonts ? Promise.all([
      document.fonts.load(`16px "${FONTS.concept}"`),
      document.fonts.load(`italic 16px "${FONTS.concept}"`),
      document.fonts.load(`italic 16px "${FONTS.quote}"`),
      document.fonts.load(`16px "${FONTS.ui}"`),
      document.fonts.load(`16px "${FONTS.note}"`),
    ]).catch(() => {}) : null,
  ]).then(([g]) => { graph = g; init(); })
    .catch(err => {
      console.error(err);
      const m = document.getElementById("message");
      m.hidden = false;
      m.innerHTML = `<div>Couldn't load the data (${err.message}).<br>
        Check that the Google Sheet is still published to the web and that you're online.</div>`;
    });
}

function windowResized() { resizeCanvas(windowWidth, windowHeight); }

function draw() {
  background(COLORS.paper);
  if (!graph) return;

  flyWithKeys();
  steerWithCursor();
  if (autoSpin) cam.yaw += 0.0007;
  tick();
  animateCamera();
  updateBasis();
  projectAll();
  updateHover();

  // what space would go to right now (closest linked thing to the middle)
  aimed = nearestToCenter();
  // highlighted: what you've gone to; before the first one, a preview of what's aimed at
  const center = selected || focus || aimed;
  // grey out the rest only once something has been chosen; the start preview leaves it white
  dimOthers = !!(selected || focus);
  const lit = linkedTo(center);

  drawConceptEdges(center);
  drawLinks(center, lit, false);
  drawNodes(center, lit, false);
  drawLinks(center, lit, true);
  drawTrail();
  drawNodes(center, lit, true);
  drawAim();
  drawOverlays(selected); // text flying over everything for certain quotes (overlay.js)

  canvasEl.style.cursor = "none"; // the cursor is hidden
}

// ---------------------------------------------------------------- graph setup
function init() {
  randomSeed(11);
  for (const q of graph.quotes) {
    // measure line breaks at a large size and scale down: tiny font sizes measure
    // too wide, which left cards with a gap on the right when zoomed in
    textFont(FONTS.quote); textSize(Q.size * MEASURE); textStyle(ITALIC);
    q.lines = wrap(q.text, (Q.width - Q.pad * 2) * MEASURE);
    textStyle(NORMAL);
    q.cite = q.note ? "" : citeOf(q);
    textFont(FONTS.ui); textSize(Q.citeSize * 0.85 * MEASURE);
    q.citeLines = wrap(q.cite.toUpperCase(), (Q.width - Q.pad * 2) * MEASURE);
    q.w = Q.width;
    q.h = Q.pad * 2 + q.lines.length * Q.lead + Q.citeSize * 0.35 + q.citeLines.length * Q.citeSize * 1.15;
    if (q.note) {
      // notes: handwritten, a little larger, no citation, slightly tilted
      textFont(FONTS.note); textStyle(NORMAL); textSize(NOTE.size * MEASURE);
      q.lines = wrap(q.text, (Q.width - Q.pad * 2) * MEASURE);
      q.citeLines = [];
      // fit the note's box to its handwriting, so it centres, clicks and clears concepts correctly
      // the unrotated text block…
      q.textW = Math.max(...q.lines.map(l => textWidth(l))) / MEASURE + Q.pad * 2;
      q.textH = Q.pad * 2 + q.lines.length * NOTE.lead;
      // …leaning at its own fixed angle
      const sign = hash(q.id * 3.3) < 0.5 ? -1 : 1;
      q.tilt = sign * (NOTE.minTilt + hash(q.id * 9.7) * (NOTE.maxTilt - NOTE.minTilt));
      // the box it occupies once tilted (used for clicks, spacing and where lines stop)
      const c = Math.abs(Math.cos(q.tilt)), sn = Math.abs(Math.sin(q.tilt));
      q.w = q.textW * c + q.textH * sn;
      q.h = q.textW * sn + q.textH * c;
      q.r = Math.hypot(q.w, q.h) * 0.42;
    }
    q.r = Math.hypot(q.w, q.h) * 0.42;
  }
  textFont(FONTS.concept);
  for (const c of graph.concepts) {
    c.size = 15 + Math.sqrt(c.quotes.length) * 4.2;
    textSize(c.size);
    const mainW = textWidth(c.label);
    textSize(c.size * SUB_SCALE);
    const subW = c.sub ? textWidth(c.sub) : 0;
    c.wRatio = Math.max(mainW, subW) / c.size;
    c.hRatio = 1.1 + (c.sub ? SUB_SCALE * 1.25 : 0);
    c.r = (c.wRatio * c.size) / 2 + 14;
  }

  // start on a sphere, quotes near their concepts
  const cs = graph.concepts;
  cs.forEach((c, i) => {
    const [x, y, z] = fibonacciDir(i, cs.length);
    c.x = x * 520; c.y = y * 520; c.z = z * 520;
  });
  for (const q of graph.quotes) {
    const n = q.concepts.length;
    const avg = k => n ? q.concepts.reduce((s, c) => s + c[k], 0) / n : random(-500, 500);
    q.x = avg("x") + random(-60, 60);
    q.y = avg("y") + random(-60, 60);
    q.z = avg("z") + random(-60, 60);
  }
  nodes = [...cs, ...graph.quotes];
  for (const n of nodes) { n.vx = n.vy = n.vz = 0; n.phase = random(1000); }

  for (let i = 0; i < 900; i++) settle(Math.max(0.05, 1 - i / 700));
  for (const n of nodes) { n.hx = n.x; n.hy = n.y; n.hz = n.z; }

  fitAll(true);
}

function fibonacciDir(i, n) {
  const y = 1 - (2 * (i + 0.5)) / n;
  const r = Math.sqrt(1 - y * y);
  const a = i * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(a) * r, y, Math.sin(a) * r];
}

// ---------------------------------------------------------------- layout forces (startup only)
function settle(alpha) {
  const N = nodes.length;
  for (let i = 0; i < N; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < N; j++) {
      const b = nodes[j];
      let dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      let d2 = dx * dx + dy * dy + dz * dz;
      if (d2 < 1) { dx = random(-1, 1); dy = random(-1, 1); dz = random(-1, 1); d2 = 1; }
      const d = Math.sqrt(d2);
      const strength =
        a.kind === "concept" && b.kind === "concept" ? 30000 :
        a.kind === "quote" && b.kind === "quote" ? 2000 : 5500;
      const f = (strength / d2) * alpha;
      a.vx -= (dx / d) * f; a.vy -= (dy / d) * f; a.vz -= (dz / d) * f;
      b.vx += (dx / d) * f; b.vy += (dy / d) * f; b.vz += (dz / d) * f;
    }
  }
  for (const q of graph.quotes)
    for (const c of q.concepts) spring(q, c, c.r + q.r * 0.75 + 18, 0.09 * alpha);
  for (const e of graph.edges) spring(e.a, e.b, 340, Math.min(0.012 * e.weight, 0.04) * alpha);
  for (const n of nodes) {
    const g = n.kind === "concept" ? (n.quotes.length ? 0.006 : 0.02) : (n.concepts.length ? 0.001 : 0.012);
    n.vx -= n.x * g * alpha; n.vy -= n.y * g * alpha; n.vz -= n.z * g * alpha;
  }
  for (const n of nodes) {
    n.vx *= 0.6; n.vy *= 0.6; n.vz *= 0.6;
    n.x += n.vx; n.y += n.vy; n.z += n.vz;
  }
  for (let i = 0; i < N; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < N; j++) {
      const b = nodes[j];
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const d = Math.hypot(dx, dy, dz) || 0.01;
      const min = (a.r + b.r) * 0.8;
      if (d < min) {
        const push = (min - d) / d / 2;
        a.x -= dx * push; a.y -= dy * push; a.z -= dz * push;
        b.x += dx * push; b.y += dy * push; b.z += dz * push;
      }
    }
  }
}

function spring(a, b, len, k) {
  const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
  const d = Math.hypot(dx, dy, dz) || 0.01;
  const f = (d - len) * k;
  a.vx += (dx / d) * f; a.vy += (dy / d) * f; a.vz += (dz / d) * f;
  b.vx -= (dx / d) * f; b.vy -= (dy / d) * f; b.vz -= (dz / d) * f;
}

// ---------------------------------------------------------------- per-frame motion
// every node eases toward its target: home (drifting slowly), orbit, or door. No collisions.
function tick() {
  const orbitT = orbitPlacement();
  const doorT = doorPlacement();
  const t = frameCount * 0.003;
  for (const n of nodes) {
    if (n === pointer.dragNode) continue;
    let p, k;
    // being pulled toward the chosen quote/note wins over orbiting the focus
    if (doorT.has(n)) { p = doorT.get(n); k = MOTION.door; }
    else if (orbitT.has(n)) { p = orbitT.get(n); k = MOTION.orbit; }
    else {
      p = [
        n.hx + Math.sin(t + n.phase) * MOTION.drift,
        n.hy + Math.cos(t * 0.8 + n.phase * 1.3) * MOTION.drift * 0.7,
        n.hz + Math.sin(t * 0.6 + n.phase * 0.7) * MOTION.drift,
      ];
      k = MOTION.home;
    }
    n.x += (p[0] - n.x) * k;
    n.y += (p[1] - n.y) * k;
    n.z += (p[2] - n.z) * k;
  }
}

// quotes of the focused concept gather around it in every direction, each at its own distance
function computeOrbit(c) {
  const qs = c.quotes;
  if (!qs.length) { c.orbit = null; return; }
  updateBasis();
  const view = basis.fwd;
  // start each direction toward the concepts the quote also belongs to
  let dirs = qs.map(q => {
    const others = q.concepts.filter(o => o !== c);
    let v = others.length
      ? [others.reduce((s, o) => s + o.x, 0) / others.length - c.x,
         others.reduce((s, o) => s + o.y, 0) / others.length - c.y,
         others.reduce((s, o) => s + o.z, 0) / others.length - c.z]
      : [q.x - c.x, q.y - c.y, q.z - c.z];
    v = unit(v);
    const h = hash(q.id * 3.1 + c.id);
    return unit([v[0] + (h - 0.5) * 0.4, v[1] + (hash(h * 91) - 0.5) * 0.4, v[2]]);
  });
  // spread them over the sphere, keeping them out of the line of sight in front of / behind the word
  for (let it = 0; it < 60; it++) {
    dirs = dirs.map((d, i) => {
      let f = [0, 0, 0];
      dirs.forEach((e, j) => {
        if (i === j) return;
        const diff = [d[0] - e[0], d[1] - e[1], d[2] - e[2]];
        const l2 = Math.max(dot(diff, diff), 0.01);
        f = add(f, mul(diff, 0.02 / l2));
      });
      // keep them off the line of sight (not straight in front of the word)
      // and mostly on the near side, so most are close enough to read
      const along = dot(d, view);
      if (along < -0.7) f = add(f, mul(view, 0.08));
      if (along > 0.15) f = add(f, mul(view, -0.06));
      return unit(add(d, f));
    });
  }
  const gaps = qs.map((q, i) => {
    const h = hash(q.id * 7.13 + c.id * 3.7);
    return i % 2 ? 60 + h * 110 : 10 + h * 45;
  });
  c.orbit = { dirs, gaps };
}

function clearance(c, q) {
  const rc = c.kind === "concept" ? (c.wRatio * c.size) / 2 * 0.9 : c.r * 0.85;
  return rc + q.r * 0.85 + 6;
}

function orbitPlacement() {
  const out = new Map();
  if (!focus || !focus.orbit) return out;
  const { dirs, gaps } = focus.orbit;
  focus.quotes.forEach((q, i) => {
    const pin = q.pins && q.pins[focus.id];
    if (pin) return out.set(q, [focus.x + pin[0], focus.y + pin[1], focus.z + pin[2]]);
    const d = clearance(focus, q) + gaps[i];
    out.set(q, [focus.x + dirs[i][0] * d, focus.y + dirs[i][1] * d, focus.z + dirs[i][2] * d]);
  });
  return out;
}

// the chosen quote's other concepts come toward it, fanning outward
// everything that comes toward the chosen quote or note: its other concepts,
// and the quote a note responds to (or the notes responding to a quote)
function doorNodes() {
  if (!selected) return [];
  return [...selected.concepts, ...(selected.refs || []), ...(selected.notes || [])].filter(n => n !== focus);
}

function doorPlacement() {
  const out = new Map();
  if (!selected) return out;
  const ds = doorNodes();
  if (!ds.length) return out;
  const q = selected;
  let base = focus ? unit([q.x - focus.x, q.y - focus.y, q.z - focus.z]) : [0, -1, 0];
  // two directions perpendicular to base
  let u = unit(cross(base, Math.abs(base[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const v = cross(base, u);
  ds.forEach((c, i) => {
    const cid = c.kind === "concept" ? c.id : c.id + 500;
    const h1 = hash(q.id * 5.31 + cid * 1.77);
    const h2 = hash(q.id * 2.17 + cid * 4.93);
    const a = (i / ds.length) * TWO_PI + h2;
    const spread = focus ? 0.7 : 1.6;
    const dir = unit(add(base, add(mul(u, Math.cos(a) * spread), mul(v, Math.sin(a) * spread))));
    const d = clearance(c, q) + 10 + h1 * 110;
    out.set(c, [q.x + dir[0] * d, q.y + dir[1] * d, q.z + dir[2] * d]);
  });
  return out;
}

// ---------------------------------------------------------------- navigation
function linkedTo(n) {
  const out = new Set();
  if (!n) return out;
  out.add(n);
  (n.kind === "concept" ? n.quotes : n.concepts).forEach(m => out.add(m));
  // a note and the quote it responds to are linked too
  if (n.kind === "quote") [...(n.refs || []), ...(n.notes || [])].forEach(m => out.add(m));
  return out;
}

function canReach(n) {
  const center = selected || focus;
  if (!center) return true;
  return linkedTo(center).has(n);
}

function setFocus(c, { fly = true } = {}) {
  if (c === focus) { selected = null; if (fly) frameFocus(); return; }
  const via = selected && selected.concepts.includes(c) ? selected : null;
  if (via) {
    if (trail[trail.length - 1] !== via) trail.push(via);
    trail.push(c);
  } else trail = [c];
  focus = c;
  selected = null;
  computeOrbit(c);
  if (fly) frameFocus();
}

function selectQuote(q, { fly = true } = {}) {
  if (selected === q) { if (focus) { selected = null; if (fly) frameFocus(); } return; }
  selected = q;
  if (!focus) trail = [q];
  if (!fly) return;
  // come close: the card should be large and readable
  let ext = q.r;
  doorPlacement().forEach((p, c) => {
    ext = Math.max(ext, Math.hypot(p[0] - q.x, p[1] - q.y, p[2] - q.z) + c.r);
  });
  const dist = constrain((ext * 1.15 * F) / (Math.min(width, height) / 2), F / 4.2, F / 2.8);
  flyTo(q, dist);
}

function frameFocus() {
  let ext = focus.r;
  orbitPlacement().forEach((p, q) => {
    ext = Math.max(ext, Math.hypot(p[0] - focus.x, p[1] - focus.y, p[2] - focus.z) + q.r);
  });
  const dist = constrain((ext * 1.1 * F) / (Math.min(width, height) / 2), F / 3, F / 2.1);
  flyTo(focus, dist);
}

// move the camera to look at a node from `dist` away, and keep following it
function flyTo(n, dist) {
  autoSpin = false;
  steer.armed = false;
  camTarget = { follow: n, dist };
}

function fitAll(instant = false) {
  let cx = 0, cy = 0, cz = 0;
  for (const n of nodes) { cx += n.hx; cy += n.hy; cz += n.hz; }
  cx /= nodes.length; cy /= nodes.length; cz /= nodes.length;
  let R = 0;
  for (const n of nodes) R = Math.max(R, Math.hypot(n.hx - cx, n.hy - cy, n.hz - cz));
  F = height * VIEW.focal;
  const dist = (R * 1.05 * F) / (Math.min(width, height) / 2);
  const t = { tx: cx, ty: cy, tz: cz, dist };
  if (instant) Object.assign(cam, t), camTarget = null;
  else camTarget = t;
}

function animateCamera() {
  if (!camTarget) return;
  const k = 0.08;
  let tx = camTarget.tx, ty = camTarget.ty, tz = camTarget.tz;
  const f = camTarget.follow;
  if (f) {
    if (f !== focus && f !== selected) { camTarget = null; return; }
    tx = f.x; ty = f.y; tz = f.z;
  }
  cam.tx = lerp(cam.tx, tx, k);
  cam.ty = lerp(cam.ty, ty, k);
  cam.tz = lerp(cam.tz, tz, k);
  cam.dist = Math.exp(lerp(Math.log(cam.dist), Math.log(camTarget.dist), k));
  if (!f && Math.hypot(cam.tx - tx, cam.ty - ty, cam.tz - tz) < 0.3 && Math.abs(cam.dist - camTarget.dist) < 0.3)
    camTarget = null;
}

// ---------------------------------------------------------------- steering with the cursor
const STEER = {
  dead: 0.06,   // no turning only in this small spot in the middle (fraction of half-screen)
  max: 0.026,   // fastest turn, at the edge of the screen (radians per frame)
  curve: 1.5,   // 1 = speed grows evenly toward the edge; higher = gentler near the middle, sharper at the edges
};
let steer = { inside: false, armed: true };

function steerWithCursor() {
  if (!graph || !steer.inside || !steer.armed || pointer.down) return;
  if (camTarget && !camTarget.follow) return; // during a reset / fit, let it finish
  const ox = (mouseX - width / 2) / (width / 2);
  const oy = (mouseY - height / 2) / (height / 2);
  const r = Math.hypot(ox, oy);
  if (r < STEER.dead) return;
  const k = Math.pow(Math.min(1, (r - STEER.dead) / (1 - STEER.dead)), STEER.curve) * STEER.max;
  autoSpin = false;
  updateBasis();
  const eye = basis.eye;
  cam.yaw += (ox / r) * k;
  cam.pitch = constrain(cam.pitch + (oy / r) * k, -1.45, 1.45);
  if (camTarget && camTarget.follow) return; // focused: circle around the focus
  // free: turn the view itself, keeping the camera where it is
  const cp = Math.cos(cam.pitch);
  const fwd = [cp * Math.sin(cam.yaw), Math.sin(cam.pitch), cp * Math.cos(cam.yaw)];
  cam.tx = eye[0] + fwd[0] * cam.dist;
  cam.ty = eye[1] + fwd[1] * cam.dist;
  cam.tz = eye[2] + fwd[2] * cam.dist;
}

function flyWithKeys() {
  if (!graph) return;
  const step = MOTION.fly * (cam.dist / 600);
  let mx = 0, my = 0, mz = 0;
  if (keyIsDown(87) || keyIsDown(UP_ARROW)) mz += 1;     // W
  if (keyIsDown(83) || keyIsDown(DOWN_ARROW)) mz -= 1;   // S
  if (keyIsDown(68) || keyIsDown(RIGHT_ARROW)) mx += 1;  // D
  if (keyIsDown(65) || keyIsDown(LEFT_ARROW)) mx -= 1;   // A
  if (keyIsDown(69)) my -= 1;                            // E up
  if (keyIsDown(81)) my += 1;                            // Q down
  if (!mx && !my && !mz) return;
  updateBasis();
  const m = add(add(mul(basis.fwd, mz * step), mul(basis.right, mx * step)), mul(basis.down, my * step));
  moveTarget(m);
}

function moveTarget(m) {
  camTarget = null;
  autoSpin = false;
  cam.tx += m[0]; cam.ty += m[1]; cam.tz += m[2];
}

// ---------------------------------------------------------------- projection
function updateBasis() {
  F = height * VIEW.focal;
  const cy = Math.cos(cam.yaw), sy_ = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
  const fwd = [cp * sy_, sp, cp * cy];
  const right = [cy, 0, -sy_];
  const down = [-sp * sy_, cp, -sp * cy];
  const eye = [cam.tx - fwd[0] * cam.dist, cam.ty - fwd[1] * cam.dist, cam.tz - fwd[2] * cam.dist];
  basis = { fwd, right, down, eye };
}

// world → camera space: [x right, y down, d depth]
function toCam(x, y, z) {
  const p = [x - basis.eye[0], y - basis.eye[1], z - basis.eye[2]];
  return [dot(p, basis.right), dot(p, basis.down), dot(p, basis.fwd)];
}

function camToScreen(c) {
  const s = F / c[2];
  return { x: width / 2 + c[0] * s, y: height / 2 + c[1] * s, d: c[2], s };
}

// fog: far things fade into the dark
function fog(d) {
  return 1 - smoothRamp(cam.dist * 1.4, cam.dist * 4, d) * 0.85;
}

function projectAll() {
  for (const n of nodes) {
    const c = toCam(n.x, n.y, n.z);
    n.cam = c;
    n.p = c[2] > VIEW.near ? camToScreen(c) : null;
  }
}

// screen-space line between two nodes, cut at the camera and short of concept labels
function linkLine(a, b) {
  let A = a.cam, B = b.cam;
  if (A[2] <= VIEW.near && B[2] <= VIEW.near) return;
  let clipA = false, clipB = false;
  if (A[2] <= VIEW.near) { A = cutNear(B, A); clipA = true; }
  if (B[2] <= VIEW.near) { B = cutNear(A, B); clipB = true; }
  const pa = camToScreen(A), pb = camToScreen(B);
  let x1 = pa.x, y1 = pa.y, x2 = pb.x, y2 = pb.y;
  const ba = clipA ? null : endBox(a), bb = clipB ? null : endBox(b);
  if (ba) { const p = exitPoint(ba, x2, y2); if (!p) return; [x1, y1] = p; }
  if (bb) { const p = exitPoint(bb, x1, y1); if (!p) return; [x2, y2] = p; }
  line(x1, y1, x2, y2);
}

function cutNear(inFront, behind) {
  const t = (inFront[2] - VIEW.near) / (inFront[2] - behind[2]);
  return [inFront[0] + (behind[0] - inFront[0]) * t, inFront[1] + (behind[1] - inFront[1]) * t, VIEW.near];
}

// the area a line should stay out of: a concept's word, or a quote's text once it's readable
function endBox(n) {
  if (n.kind === "concept") return labelBox(n);
  const s = n.p.s;
  if (smoothRamp(VIEW.cardsFrom, VIEW.cardsTo, s) < 0.3) return null; // still a dot
  const z = s;
  if (n.note) {
    // follow the tilted handwriting itself, hugging the letters
    return { x: n.p.x, y: n.p.y, rot: n.tilt,
      hw: (n.textW / 2 - Q.pad * 0.6) * z + 3, hh: (n.textH / 2 - Q.pad * 0.6) * z + 2 };
  }
  return { x: n.p.x, y: n.p.y, hw: (n.w / 2) * z + 4, hh: (n.h / 2) * z + 4 };
}

function labelSize(c) {
  return Math.max(c.size * c.p.s, 8);
}

function labelBox(c) {
  const s = labelSize(c);
  return { x: c.p.x, y: c.p.y, hw: (c.wRatio * s) / 2 + LABEL_PAD, hh: (c.hRatio * s) / 2 + LABEL_PAD };
}

function exitPoint(b, ox, oy) {
  const dx = ox - b.x, dy = oy - b.y;
  // a tilted box (notes): measure the ray in the box's own rotated frame
  let lx = dx, ly = dy;
  if (b.rot) {
    const c = Math.cos(-b.rot), s = Math.sin(-b.rot);
    lx = dx * c - dy * s;
    ly = dx * s + dy * c;
  }
  const t = Math.min(lx ? b.hw / Math.abs(lx) : Infinity, ly ? b.hh / Math.abs(ly) : Infinity);
  if (t >= 1) return null;
  return [b.x + dx * t, b.y + dy * t];
}

// ---------------------------------------------------------------- drawing
function drawConceptEdges(center) {
  strokeWeight(0.6);
  for (const e of graph.edges) {
    const d = (e.a.cam[2] + e.b.cam[2]) / 2;
    stroke(withAlpha(COLORS.faint, (center && dimOthers ? 0.14 : 0.22) * fog(d)));
    linkLine(e.a, e.b);
  }
}

function drawLinks(center, lit, front) {
  for (const q of graph.quotes) {
    for (const c of [...q.concepts, ...(q.refs || [])]) {
      const direct = !!center && (q === center || c === center);
      if (direct !== front) continue;
      const f = fog((q.cam[2] + c.cam[2]) / 2);
      if (direct) { stroke(withAlpha(COLORS.highlight, 0.85 * f)); strokeWeight(1.6); }
      else if (center && dimOthers) { stroke(withAlpha(COLORS.grey, (lit.has(q) || lit.has(c) ? 0.4 : 0.15) * f)); strokeWeight(0.7); }
      else { stroke(withAlpha(COLORS.ink, 0.14 * f)); strokeWeight(0.7); }
      linkLine(q, c);
    }
  }
}

function drawTrail() {
  if (trail.length < 2) return;
  stroke(withAlpha(COLORS.highlight, 0.5));
  strokeWeight(2.5);
  drawingContext.setLineDash([2, 6]);
  for (let i = 1; i < trail.length; i++) linkLine(trail[i - 1], trail[i]);
  drawingContext.setLineDash([]);
}

// nodes are painted far → near so closer things cover further ones
function drawNodes(center, lit, front) {
  const list = nodes.filter(n => n.p && lit.has(n) === front);
  list.sort((a, b) => b.p.d - a.p.d);
  if (front && center && center.p) { list.splice(list.indexOf(center), 1); list.push(center); }
  for (const n of list) {
    if (n.kind === "quote") drawQuote(n, center, lit);
    else drawConcept(n, center, lit);
  }
}

function nodeColor(n, center, lit) {
  return !center ? COLORS.ink : lit.has(n) ? COLORS.highlight : dimOthers ? COLORS.grey : COLORS.ink;
}

function drawQuote(q, center, lit) {
  const { x, y, s, d } = q.p;
  const on = lit.has(q);
  const col = nodeColor(q, center, lit);
  const f = fog(d) * (1 - smoothRamp(VIEW.tooCloseFrom, VIEW.tooCloseTo, s));
  const reveal = smoothRamp(VIEW.cardsFrom, VIEW.cardsTo, s);
  const hw = (q.w / 2) * s, hh = (q.h / 2) * s;
  q.screenBox = null;
  if (f < 0.01 || x + hw < 0 || x - hw > width || y + hh < 0 || y - hh > height) return;

  const dotA = (1 - reveal) * f;
  if (dotA > 0.01) {
    noStroke();
    fill(withAlpha(col, dotA * (center && !on && dimOthers ? 0.6 : 0.9)));
    const r = Math.max(1.5, Math.min(4, 2 + s)) * (q === center ? 1.6 : 1);
    circle(x, y, r * 2);
    q.screenBox = { x: x - 9, y: y - 9, w: 18, h: 18 };
  }
  const cardA = reveal * f * (!center ? 0.75 : on ? 1 : dimOthers ? 0.3 : 0.75);
  if (cardA < 0.01) return;
  q.screenBox = { x: x - hw, y: y - hh, w: hw * 2, h: hh * 2 };
  drawCard(q, x - hw, y - hh, cardA, col, q === center, s);
}

function drawCard(q, left, top, a, col, isCenter, z) {
  // no box: just the text
  if (Q.size * z < 3) return;
  if (q.note) return drawNote(q, left, top, a, col, z);
  noStroke();
  textFont(FONTS.quote);
  textStyle(ITALIC);
  textSize(Q.size * z);
  fill(withAlpha(col, a));
  const x0 = left + Q.pad * z;
  let y0 = top + Q.pad * z;
  for (const ln of q.lines) { text(ln, x0, y0); y0 += Q.lead * z; }
  textStyle(NORMAL);
  textFont(FONTS.ui);
  textSize(Q.citeSize * z * 0.85);
  fill(withAlpha(col, a * 0.7));
  y0 += Q.citeSize * z * 0.35;
  for (const ln of q.citeLines) { text(ln, x0, y0); y0 += Q.citeSize * z * 1.15; }
}

// a note: handwritten text, slightly rotated about its centre
function drawNote(q, left, top, a, col, z) {
  push();
  translate(left + (q.w * z) / 2, top + (q.h * z) / 2);
  rotate(q.tilt || 0);
  noStroke();
  textFont(FONTS.note);
  textStyle(NORMAL);
  textAlign(LEFT, TOP);
  textSize(NOTE.size * z);
  fill(withAlpha(col, a));
  const x0 = (-q.textW / 2 + Q.pad) * z;
  let y0 = (-q.textH / 2 + Q.pad) * z;
  for (const ln of q.lines) { text(ln, x0, y0); y0 += NOTE.lead * z; }
  pop();
}

function drawConcept(c, center, lit) {
  const { x, y, d } = c.p;
  const s = labelSize(c);
  const w = c.wRatio * s + s * 0.7, h = c.hRatio * s + s * 0.05;
  c.screenBox = { x: x - w / 2, y: y - h / 2, w, h };
  if (x + w < 0 || x - w > width || y + h < 0 || y - h > height) return;
  const f = fog(d) * (1 - smoothRamp(VIEW.tooCloseFrom * 1.5, VIEW.tooCloseTo * 1.5, c.p.s));
  if (f < 0.01) { c.screenBox = null; return; }
  const empty = c.quotes.length === 0;
  const base = !center || (!lit.has(c) && !dimOthers) ? (empty ? 0.45 : 1) : lit.has(c) ? 1 : 0.9;
  noStroke();
  fill(withAlpha(nodeColor(c, center, lit), base * f));
  textFont(FONTS.concept);
  textAlign(CENTER, CENTER);
  textStyle(empty ? ITALIC : NORMAL);
  textSize(s);
  const top = y - (c.hRatio * s) / 2;
  text(c.label, x, top + s * 0.55 - s * 0.06);
  if (c.sub) {
    textStyle(ITALIC);
    textSize(s * SUB_SCALE);
    text(c.sub, x, top + s * 1.1 + s * SUB_SCALE * 0.55);
  }
  textStyle(NORMAL);
  textAlign(LEFT, TOP);
}

// ---------------------------------------------------------------- focus by looking
// Press space to go to whatever is closest to the middle of the screen. The same
// rules as clicking apply: the first one is free, after that only things linked
// to the current focus. A faint ring marks what space would pick.
let aimed = null;

function nearestToCenter() {
  const cur = selected || focus;
  let best = null, bestOff = Infinity;
  for (const n of nodes) {
    if (!n.p || n === cur || !canReach(n)) continue;
    const { x, y, d } = n.p;
    if (x < 0 || x > width || y < 0 || y > height || fog(d) < 0.2) continue;
    const off = Math.hypot(x - width / 2, y - height / 2);
    if (off < bestOff) { bestOff = off; best = n; }
  }
  return best;
}

function goToAimed() {
  const n = nearestToCenter();
  if (!n) return;
  if (n.kind === "concept") setFocus(n);
  else selectQuote(n);
}

// a faint crosshair in the middle, and a ring around what space would go to
function drawAim() {
  const cx = width / 2, cy = height / 2;
  stroke(withAlpha(COLORS.ink, 0.18));
  strokeWeight(1);
  line(cx - 6, cy, cx + 6, cy);
  line(cx, cy - 6, cx, cy + 6);
  const n = aimed;
  if (!n) return;
  const r = n.kind === "quote" && n.screenBox ? Math.min(n.screenBox.w, n.screenBox.h) / 2 + 10 : labelSize(n) * 0.9 + 10;
  noFill();
  stroke(withAlpha(COLORS.highlight, 0.45));
  strokeWeight(1.2);
  circle(n.p.x, n.p.y, r * 2);
}

// ---------------------------------------------------------------- input
function bindInput() {
  canvasEl.addEventListener("wheel", e => {
    e.preventDefault();
    if (!graph) return;
    updateBasis();
    if (e.ctrlKey) {
      // pinch: closer to / further from the point you're looking at
      camTarget = null; autoSpin = false;
      cam.dist = constrain(cam.dist * Math.exp(e.deltaY * 0.01), 40, 6000);
    } else {
      // scroll: fly forward / back through the space
      moveTarget(mul(basis.fwd, -e.deltaY * cam.dist * 0.0012));
    }
  }, { passive: false });

  canvasEl.addEventListener("contextmenu", e => e.preventDefault());
  canvasEl.addEventListener("pointerleave", () => { steer.inside = false; });
  canvasEl.addEventListener("pointerenter", () => { steer.inside = true; });

  canvasEl.addEventListener("pointerdown", e => {
    if (!graph) return;
    canvasEl.setPointerCapture(e.pointerId);
    pointer = {
      down: true, moved: false, x: e.offsetX, y: e.offsetY, startX: e.offsetX, startY: e.offsetY,
      dragNode: null, mode: e.shiftKey || e.button === 2 || e.button === 1 ? "pan" : "none",
    };
    // only highlighted things (the focus and what's linked to it) can be dragged;
    // a drag anywhere else steers the camera
    const n = nodeAt(e.offsetX, e.offsetY);
    const center = selected || focus;
    if (n && center && linkedTo(center).has(n) &&
        (n.kind === "concept" || smoothRamp(VIEW.cardsFrom, VIEW.cardsTo, n.p.s) > 0.35)) pointer.dragNode = n;
  });

  canvasEl.addEventListener("pointermove", e => {
    steer.inside = true;
    if (Math.abs(e.movementX) + Math.abs(e.movementY) > 2) steer.armed = true;
    if (!pointer.down) return;
    const dx = e.offsetX - pointer.x, dy = e.offsetY - pointer.y;
    pointer.x = e.offsetX; pointer.y = e.offsetY;
    if (Math.hypot(e.offsetX - pointer.startX, e.offsetY - pointer.startY) > 4) pointer.moved = true;
    if (!pointer.moved) return;
    autoSpin = false;
    updateBasis();
    const n = pointer.dragNode;
    if (n) {
      // move the node in the plane facing the camera
      const k = n.cam[2] / F;
      const m = add(mul(basis.right, dx * k), mul(basis.down, dy * k));
      n.x += m[0]; n.y += m[1]; n.z += m[2];
      if (n.kind === "quote" && focus && focus.quotes.includes(n)) {
        n.pins = n.pins || {};
        n.pins[focus.id] = [n.x - focus.x, n.y - focus.y, n.z - focus.z];
      } else { n.hx = n.x; n.hy = n.y; n.hz = n.z; }
    } else if (pointer.mode === "pan") {
      const k = cam.dist / F;
      moveTarget(add(mul(basis.right, -dx * k), mul(basis.down, -dy * k)));
    }
    // a plain drag on empty space does nothing: the cursor's position steers the camera
  });

  const up = e => {
    if (!pointer.down) return;
    pointer.down = false;
    pointer.dragNode = null;
    // clicking doesn't select anything in 3D: use space to go to what's in the middle
  };
  canvasEl.addEventListener("pointerup", up);
  canvasEl.addEventListener("pointercancel", up);

  window.addEventListener("keydown", e => {
    if (e.key === "Escape") { focus = null; selected = null; trail = []; fitAll(); }
    if (e.key === " " && graph) { e.preventDefault(); autoSpin = false; goToAimed(); }
  });
}

function updateHover() {
  hoverNode = null;
  if (pointer.down && pointer.moved) { hoverNode = pointer.dragNode; return; }
  if (document.elementFromPoint(winMouseX, winMouseY) !== canvasEl) return;
  hoverNode = nodeAt(mouseX, mouseY);
}

// the nearest node (to the camera) under the pointer
function nodeAt(px, py) {
  let best = null;
  for (const n of nodes) {
    const b = n.screenBox;
    if (!n.p || !b) continue;
    if (px >= b.x && px <= b.x + b.w && py >= b.y && py <= b.y + b.h) {
      if (!best || n.p.d < best.p.d) best = n;
    }
  }
  return best;
}

// ---------------------------------------------------------------- helpers
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit(a) {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

function hash(n) {
  const x = Math.sin(n * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

function smoothRamp(e0, e1, x) {
  const t = constrain((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

const _rgbCache = new Map();
function withAlpha(hex, a) {
  let rgb = _rgbCache.get(hex);
  if (!rgb) {
    const n = parseInt(hex.slice(1), 16);
    rgb = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    _rgbCache.set(hex, rgb);
  }
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${constrain(a, 0, 1).toFixed(3)})`;
}

// word-wrap to maxW, keeping any line breaks already in the text
function wrap(str, maxW) {
  const lines = [];
  for (const para of str.split("\n")) {
    if (!para.trim()) { lines.push(""); continue; }
    let line = "";
    for (const w of para.split(" ")) {
      const test = line ? line + " " + w : w;
      if (textWidth(test) > maxW && line) { lines.push(line); line = w; }
      else line = test;
    }
    if (line) lines.push(line);
  }
  return lines;
}
