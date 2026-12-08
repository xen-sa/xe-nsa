// overlay.js — text that flies across the whole screen while a particular quote is chosen.
// Shared by the 2D (sketch.js) and 3D (sketch3d.js) versions; each calls drawOverlays(selected)
// at the end of draw().
//
// To add another: put the text file in this folder and add { quote, file } below.
// `quote` must match the quote's text in the sheet (case and surrounding spaces don't matter).

const OVERLAYS = [
  { quote: "Capitalism is profoundly illiterate.", file: "capitalismisilliterate.txt" },
];

const OVERLAY_STYLE = {
  chunk: 360,          // characters per streaming line
  minSize: 9, maxSize: 30,
  minSpeed: 1.2, maxSpeed: 6,
  redShare: 0.2,       // share of lines drawn in the highlight colour
  fade: 0.05,          // how quickly it fades in / out
};

const _overlays = new Map(); // file → { text, loading, alpha, lanes, cursor, h }

function overlayFor(q) {
  if (!q || q.kind !== "quote") return null;
  const t = q.text.replace(/\s+/g, " ").trim().toLowerCase();
  return OVERLAYS.find(o => o.quote.replace(/\s+/g, " ").trim().toLowerCase() === t) || null;
}

function drawOverlays(selectedQuote) {
  const active = overlayFor(selectedQuote);
  for (const o of OVERLAYS) {
    let st = _overlays.get(o.file);
    if (!st) { st = { text: "", loading: false, alpha: 0, lanes: null, cursor: 0, h: 0 }; _overlays.set(o.file, st); }
    const on = active === o;
    if (on && !st.text && !st.loading) loadOverlay(o, st);
    st.alpha += ((on && st.text ? 1 : 0) - st.alpha) * OVERLAY_STYLE.fade;
    if (st.alpha < 0.01) { if (!on) st.lanes = null; continue; }
    if (!st.lanes || st.h !== height) makeLanes(st);
    drawLanes(st);
  }
}

function loadOverlay(o, st) {
  st.loading = true;
  fetch(encodeURI(o.file), { cache: "no-store" })
    .then(r => { if (!r.ok) throw new Error(r.status); return r.text(); })
    .then(t => { st.text = t.replace(/\s+/g, " "); })
    .catch(err => console.warn("overlay text could not load:", o.file, err))
    .finally(() => { st.loading = false; });
}

function nextChunk(st) {
  const n = OVERLAY_STYLE.chunk;
  if (st.cursor >= st.text.length) st.cursor = 0;
  const s = st.text.slice(st.cursor, st.cursor + n);
  st.cursor += n;
  return s;
}

function makeLanes(st) {
  st.h = height;
  const count = Math.round(height / 34) + 6;
  st.lanes = [];
  for (let i = 0; i < count; i++) {
    const size = OVERLAY_STYLE.minSize + Math.pow(Math.random(), 1.8) * (OVERLAY_STYLE.maxSize - OVERLAY_STYLE.minSize);
    const lane = {
      y: Math.random() * height,
      size,
      speed: (OVERLAY_STYLE.minSpeed + Math.random() * (OVERLAY_STYLE.maxSpeed - OVERLAY_STYLE.minSpeed)) * (size / 16),
      dir: Math.random() < 0.5 ? -1 : 1,
      red: Math.random() < OVERLAY_STYLE.redShare,
      alpha: 0.25 + Math.random() * 0.6,
      str: nextChunk(st),
      w: 0,
      x: 0,
    };
    textFont(FONTS.ui); textSize(size);
    lane.w = textWidth(lane.str);
    // start scattered across the screen so it doesn't begin empty
    lane.x = Math.random() * (width + lane.w) - lane.w;
    st.lanes.push(lane);
  }
}

function drawLanes(st) {
  push();
  noStroke();
  textFont(FONTS.ui);
  textStyle(NORMAL);
  textAlign(LEFT, CENTER);
  for (const l of st.lanes) {
    l.x += l.speed * l.dir;
    const gone = l.dir < 0 ? l.x + l.w < 0 : l.x > width;
    textSize(l.size);
    if (gone) {
      l.str = nextChunk(st);
      l.w = textWidth(l.str);
      l.x = l.dir < 0 ? width + Math.random() * 200 : -l.w - Math.random() * 200;
      l.y = Math.random() * height;
    }
    fill(withAlpha(l.red ? COLORS.highlight : COLORS.ink, l.alpha * st.alpha));
    text(l.str, l.x, l.y);
  }
  pop();
}
