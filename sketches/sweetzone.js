/*
 Vintage VU-style Half-Moon Meter with Editable "UNCERTAINTY"
 - Click / tap the curved "UNCERTAINTY" word to edit it (desktop & touch)
 - Press anywhere along a zone border to drag it; press elsewhere to move the needle
*/

// ---------------- TWEAKABLES ----------------
let canvasW = 800, canvasH = 480;   // cropped tight to the dial + its labels, so it scales up as large as possible
let dialRadius = 340;                 // size of dial
let dialCenterX, dialCenterY;         // computed in setup
let canvasElem;                       // will hold canvas reference for DOM positioning
let viewScale = 1;                    // on-screen size / drawing size (<1 when shrunk to fit a small screen)

// Colors (vintage-ish palette)
const DIAL_BG = [245, 230, 150];
const Z_TOO_LITTLE = [250, 230, 160];
const Z_SWEET = [240, 70, 120];
const Z_TOO_MUCH = [250, 210, 110];
const TICK_COLOR = '#111';
const NEEDLE_COLOR = '#222';

// Scale & zones (0..100)
let lowBoundary = 30;   // "Too Little" -> "Sweet" boundary
let highBoundary = 70;  // "Sweet" -> "Too Much" boundary

// needle value (0..100)
let needleValue = 28;

// ---------------- Needle history graph ----------------
let showGraph = false;
let graphHistory = [];              // {t, v} samples, newest last
const GRAPH_H = 170;                // height of graph panel, appended below the meter
const MAX_HISTORY_SEC = 60;         // recording buffer — always retained, regardless of current zoom
const MIN_WINDOW_SEC = 3;           // zoom-in limit
let GRAPH_WINDOW_SEC = 20;          // seconds of history currently *visible* — zoomable with the scroll wheel
let graphToggleBtn;                 // p5 DOM button
let paused = false;
let pauseBtn;                       // p5 DOM button

// Virtual recording clock: only advances while NOT paused. This is what
// history timestamps are measured against, instead of real wall-clock time
// (millis()), so a pause never scrolls or interpolates the trace — it just
// stops the clock. On resume we add one fixed jump (PAUSE_BREAK_MS) so the
// break is always the same visual width no matter how long the pause was,
// and mark the next sample so rendering starts a new, unconnected segment.
let recTime = 0;
let justResumed = false;
const PAUSE_BREAK_MS = 700;

// dragging state
let draggingNeedle = false;
let draggingLow = false;
let draggingHigh = false;

// ---------------- Editable text state ----------------
let uncertaintyText = "DEMAND ON THE SYSTEM"; // the live, editable string
let inputUnc;                        // p5 DOM input element
let editingUnc = false;              // currently editing?

function setup() {
  canvasElem = createCanvas(canvasW, canvasH);
  angleMode(DEGREES);
  textAlign(CENTER, CENTER);
  textFont("Short Stack"); // hand-lettered, loaded from Google Fonts in sweetzone.html
  if (document.fonts) document.fonts.load("16px 'Short Stack'"); // canvas text alone may not trigger the web font download

  dialCenterX = width / 2;
  dialCenterY = canvasH - 80;           // leaves room for the title just below the dial
  noSmooth();

  inputUnc = createInput(uncertaintyText);
  inputUnc.hide();
  inputUnc.elt.style.background = "rgba(0,0,0,0)";
  inputUnc.elt.style.border = "none";
  inputUnc.elt.style.outline = "none";
  inputUnc.elt.style.color = "white";
  inputUnc.elt.style.textAlign = "center";
  inputUnc.elt.style.fontFamily = "'Short Stack', sans-serif";
  inputUnc.elt.style.padding = "0px";
  inputUnc.elt.style.margin = "0px";

  inputUnc.elt.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { finishEditingUnc(); }
    else if (e.key === "Escape") { cancelEditingUnc(); }
  });
  inputUnc.elt.addEventListener("blur", () => { finishEditingUnc(); });

  graphToggleBtn = createButton('Show graph');
  styleToolbarButton(graphToggleBtn);
  graphToggleBtn.elt.addEventListener('click', toggleGraph);

  pauseBtn = createButton('Pause');
  styleToolbarButton(pauseBtn);
  pauseBtn.elt.addEventListener('click', togglePause);
  pauseBtn.hide(); // only relevant once the graph is shown

  // Full screen hides the browser's address bar (Chrome on Android, desktop).
  // iPhone Safari has no full-screen API for pages, so the button only appears
  // where it can work.
  if (document.fullscreenEnabled) {
    fullscreenBtn = createButton('Full screen');
    styleToolbarButton(fullscreenBtn);
    fullscreenBtn.elt.addEventListener('click', toggleFullscreen);
    document.addEventListener('fullscreenchange', () => {
      let on = !!document.fullscreenElement;
      fullscreenBtn.html(on ? 'Exit full screen' : 'Full screen');
      if (!on) autoFullscreenDeclined = true; // user left full screen: don't force it back...
      positionToolbar();
    });
    // ...until they've turned the phone back to portrait
    matchMedia('(orientation: portrait)').addEventListener('change', (e) => {
      if (e.matches) autoFullscreenDeclined = false;
    });
    document.addEventListener('touchend', maybeAutoFullscreen, true);
  }

  fitCanvas();

  // p5 1.9.4 bug on touchscreen+mouse devices: each touch sets internal
  // `touchstart` / `touchend` flags that p5 only clears when the browser follows
  // up with emulated mouse events. We preventDefault touches, so those never
  // come, the flags stick, and p5 then swallows every real mouse press/release
  // (drags never end). A real mouse event means no touch is in progress, so
  // clear both flags in the capture phase, before p5's own handlers run.
  const clearTouchFlags = () => {
    if (p5.instance) { p5.instance.touchstart = false; p5.instance.touchend = false; }
  };
  window.addEventListener('mousedown', clearTouchFlags, true);
  window.addEventListener('mouseup', clearTouchFlags, true);

  // switching window/tab mid-drag means the release never arrives
  window.addEventListener('blur', endInteraction);
  document.addEventListener('touchcancel', endInteraction);
}

// ---------------- Fit to screen / full screen ----------------
let fullscreenBtn = null;
let autoFullscreenDeclined = false;

// Scale the meter to fit the window: shrink on small screens, enlarge on big
// ones (keeping a small margin so it isn't edge to edge). It keeps drawing at
// its 800×480 layout; only its on-screen CSS size changes, and p5 maps pointer
// positions back to drawing coordinates for us. When enlarged, the canvas is
// rendered at a matching higher pixel density so it stays sharp.
const FIT_MARGIN = 0.95;   // fraction of the window used when enlarging
function fitCanvas() {
  // the on-screen keyboard resizes the window while the label is being typed;
  // hold the layout still until editing finishes (finish/cancel re-fit)
  if (editingUnc) return;
  let h = showGraph ? canvasH + GRAPH_H : canvasH;
  let fit = Math.min(window.innerWidth / canvasW, window.innerHeight / h);
  viewScale = fit > 1 ? Math.max(1, fit * FIT_MARGIN) : fit;

  let density = Math.min(4, Math.round((window.devicePixelRatio || 1) * Math.max(1, viewScale) * 4) / 4);
  if (density !== pixelDensity()) pixelDensity(density); // resets the canvas's CSS size, so set it after

  canvasElem.elt.style.width  = (canvasW * viewScale) + 'px';
  canvasElem.elt.style.height = (h * viewScale) + 'px';
  positionToolbar();
}

function windowResized() { fitCanvas(); } // also fires on rotation and entering/leaving full screen

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

// Phone turned to landscape: go full screen on the next tap. Browsers only allow
// full screen in response to a tap, so this can't happen on rotation itself.
// Taps on buttons, links and the label editor are left alone, so this never
// fights the Full screen button.
function maybeAutoFullscreen(e) {
  if (e && e.target.closest && e.target.closest('a, button, input')) return;
  if (!fullscreenBtn || document.fullscreenElement || autoFullscreenDeclined) return;
  if (!matchMedia('(pointer: coarse) and (orientation: landscape)').matches) return;
  document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}

function styleToolbarButton(btn) {
  btn.elt.style.position = 'fixed';
  btn.elt.style.zIndex = '10';
  btn.elt.style.background = 'rgba(0,0,0,0.55)';
  btn.elt.style.color = '#ddd';
  btn.elt.style.border = '1px solid rgba(255,255,255,0.28)';
  btn.elt.style.borderRadius = '100px';
  btn.elt.style.padding = '6px 14px';
  btn.elt.style.fontFamily = 'monospace';
  btn.elt.style.fontSize = '11px';
  btn.elt.style.letterSpacing = '0.05em';
  btn.elt.style.textTransform = 'uppercase';
  btn.elt.style.cursor = 'pointer';
}

function drawArcWord(str, centerAng, radius, txtSize, col) {
  push();
  translate(dialCenterX, dialCenterY);
  textSize(txtSize);
  textAlign(CENTER, CENTER);
  fill(col);
  noStroke();

  let totalW = textWidth(str);
  let arcSpan = degrees(totalW / radius);
  let startAng = centerAng - arcSpan / 2;

  for (let i = 0; i < str.length; i++) {
    let letter = str[i];
    let lw = textWidth(letter);
    let midAng = startAng + degrees(lw / 2 / radius);
    let x = cos(midAng) * radius;
    let y = sin(midAng) * radius;
    push();
    translate(x, y);
    rotate(midAng + 90);
    text(letter, 0, 0);
    pop();
    startAng += degrees(lw / radius);
  }
  pop();
}

function draw() {
  background(17); // = the page's #111, so the canvas edge is invisible

  noStroke();
  fill(DIAL_BG);
  arc(dialCenterX, dialCenterY, dialRadius * 2, dialRadius * 2, -180, 0, PIE);

  drawZones();
  drawTicks();
  drawNeedle();

  fill(20);
  ellipse(dialCenterX, dialCenterY, 22);

  drawLabels();
  drawHandles();
  updateCursor();

  recordHistory();
  if (showGraph) drawGraphPanel();
}

function drawZones() {
  let startAng = -180;
  let lowAng = map(lowBoundary, 0, 100, -180, 0);
  let highAng = map(highBoundary, 0, 100, -180, 0);

  noStroke();
  fill(Z_TOO_LITTLE);
  arc(dialCenterX, dialCenterY, dialRadius * 2, dialRadius * 2, startAng, lowAng, PIE);

  fill(Z_SWEET);
  arc(dialCenterX, dialCenterY, dialRadius * 2, dialRadius * 2, lowAng, highAng, PIE);

  fill(Z_TOO_MUCH);
  arc(dialCenterX, dialCenterY, dialRadius * 2, dialRadius * 2, highAng, 0, PIE);
}

function drawTicks() {
  push();
  translate(dialCenterX, dialCenterY);
  stroke(TICK_COLOR);

  let major = 10;
  strokeWeight(2);
  for (let i = 0; i <= major; i++) {
    let ang = map(i, 0, major, -180, 0);
    let rOut = dialRadius - 8;
    let rIn = dialRadius - 32;
    let x1 = cos(ang) * rOut, y1 = sin(ang) * rOut;
    let x2 = cos(ang) * rIn,  y2 = sin(ang) * rIn;
    line(x1, y1, x2, y2);

    noStroke();
    fill(10);
    textSize(12);
    let labelR = dialRadius - 56;
    text(int(map(i, 0, major, 0, 100)), cos(ang) * labelR, sin(ang) * labelR);
    stroke(TICK_COLOR);
  }

  strokeWeight(1);
  let minorPerMajor = 4;
  for (let i = 0; i <= major * minorPerMajor; i++) {
    let ang = map(i, 0, major * minorPerMajor, -180, 0);
    if (i % minorPerMajor === 0) continue;
    let rOut = dialRadius - 8;
    let rIn = dialRadius - 22;
    line(cos(ang) * rOut, sin(ang) * rOut, cos(ang) * rIn, sin(ang) * rIn);
  }
  pop();
}

function drawNeedle() {
  let ang = map(constrain(needleValue, 0, 100), 0, 100, -90, +90);
  push();
  translate(dialCenterX, dialCenterY);
  rotate(ang);
  noStroke();
  fill(NEEDLE_COLOR);
  beginShape();
  vertex(-8, 8);
  vertex(8, 8);
  vertex(3, -(dialRadius - 50));
  vertex(-3, -(dialRadius - 50));
  endShape(CLOSE);
  stroke(255, 80);
  strokeWeight(1);
  line(0, 6, 0, -(dialRadius - 56));
  noStroke();
  pop();
}

function drawLabels() {
  push();
  fill(240, 70, 120);
  textSize(32);
  text('RETRAINING FOR CHANGE', dialCenterX, dialCenterY + 48);

  textSize(22);
  text('+', dialCenterX + dialRadius - 28, dialCenterY - 8);
  text('–', dialCenterX - dialRadius + 28, dialCenterY - 8);

  textSize(25);
  noStroke();
  fill(10, 180);

  let lowMid   = lowBoundary / 2;
  let sweetMid = (lowBoundary + highBoundary) / 2;
  let highMid  = (highBoundary + 100) / 2;

  let lowAng   = map(lowMid, 0, 100, -180, 0);
  let sweetAng = map(sweetMid, 0, 100, -180, 0);
  let highAng  = map(highMid, 0, 100, -180, 0);

  let labelR = dialRadius * 0.50;

  text('TOO LITTLE', dialCenterX + cos(lowAng) * labelR, dialCenterY + sin(lowAng) * labelR);
  text('SWEET ZONE', dialCenterX + cos(sweetAng) * labelR, dialCenterY + sin(sweetAng) * labelR);
  text('TOO MUCH', dialCenterX + cos(highAng) * labelR, dialCenterY + sin(highAng) * labelR);

  let outerR = dialRadius + 20;
  drawArcWord("LESS", -160, outerR, 28, color(220, 90, 50));
  drawArcWord(uncertaintyText, -90, outerR, 32, color(255));
  drawArcWord("MORE", -20, outerR, 28, color(220, 90, 50));

  pop();
}

function drawHandles() {
  let lowAng = map(lowBoundary, 0, 100, -180, 0);
  let lx = dialCenterX + cos(lowAng) * dialRadius;
  let ly = dialCenterY + sin(lowAng) * dialRadius;

  fill(230, 200, 80);
  noStroke();
  ellipse(lx, ly, 12);

  let highAng = map(highBoundary, 0, 100, -180, 0);
  let hx = dialCenterX + cos(highAng) * dialRadius;
  let hy = dialCenterY + sin(highAng) * dialRadius;

  fill(200, 80, 80);
  ellipse(hx, hy, 12);
}

// Mouse users get a grab cursor over a border so they can see it's draggable.
function updateCursor() {
  let c;
  if (draggingLow || draggingHigh) c = 'grabbing';
  else if (!editingUnc && borderAt(mouseX, mouseY, BORDER_GRAB_MOUSE / viewScale)) c = 'grab';
  else c = 'default';
  if (canvasElem.elt.style.cursor !== c) canvasElem.elt.style.cursor = c;
}

function recordHistory() {
  if (paused) return;
  recTime += deltaTime; // virtual clock — frozen while paused, see declaration above

  // record the needle value AND the current sweet-zone boundaries together,
  // so the graph can show how the zone itself moved over time, not just its
  // present-moment position re-applied retroactively across all of history.
  graphHistory.push({t: recTime, v: needleValue, lo: lowBoundary, hi: highBoundary, brk: justResumed});
  justResumed = false;

  // prune to the recording buffer, NOT the current view window — this way
  // zooming out reveals already-recorded history immediately, rather than
  // needing to wait for it to accumulate again at the new zoom level.
  while (graphHistory.length && recTime - graphHistory[0].t > MAX_HISTORY_SEC * 1000) {
    graphHistory.shift();
  }
}

function getSegments() {
  // splits graphHistory into runs that should be drawn as separate,
  // unconnected shapes — a new segment starts at each post-pause sample
  let segments = [];
  let current = [];
  for (let p of graphHistory) {
    if (p.brk && current.length) { segments.push(current); current = []; }
    current.push(p);
  }
  if (current.length) segments.push(current);
  return segments;
}

function drawGraphPanel() {
  push();
  translate(0, canvasH);

  noStroke();
  fill(12);
  rect(0, 0, canvasW, GRAPH_H);

  const padL = 46, padR = 20, padT = 14, padB = 22;
  const plotW = canvasW - padL - padR;
  const plotH = GRAPH_H - padT - padB;
  const valToY = v => padT + map(v, 0, 100, plotH, 0);

  // recTime is frozen while paused (it only advances inside recordHistory,
  // which returns early when paused) — so "now" naturally stops scrolling
  // during a pause without any extra bookkeeping here.
  let now = recTime;
  let tMin = now - GRAPH_WINDOW_SEC * 1000;
  const xAt = p => map(p.t, tMin, now, 0, plotW);
  const segments = getSegments();

  push();
  translate(padL, 0);

  // time-varying zone bands: each boundary is traced from its own recorded
  // history, so a dragged boundary shows up as a moving edge rather than
  // the whole band jumping to match the current position. Drawn per
  // segment so a pause break is a genuine gap, not an interpolated line.
  for (let seg of segments) {
    noStroke();
    fill(Z_TOO_MUCH);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(100));
    for (let i = seg.length - 1; i >= 0; i--) vertex(xAt(seg[i]), valToY(seg[i].hi));
    endShape(CLOSE);

    fill(Z_SWEET);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(p.hi));
    for (let i = seg.length - 1; i >= 0; i--) vertex(xAt(seg[i]), valToY(seg[i].lo));
    endShape(CLOSE);

    fill(Z_TOO_LITTLE);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(p.lo));
    for (let i = seg.length - 1; i >= 0; i--) vertex(xAt(seg[i]), valToY(0));
    endShape(CLOSE);
  }

  // gridlines + labels at 0/25/50/75/100
  stroke(255, 40);
  strokeWeight(1);
  fill(190);
  textSize(10);
  textAlign(RIGHT, CENTER);
  for (let v = 0; v <= 100; v += 25) {
    let y = valToY(v);
    line(0, y, plotW, y);
    noStroke();
    text(v, -6, y);
    stroke(255, 40);
  }

  for (let seg of segments) {
    // boundary traces (thin lines along the edges of the sweet zone),
    // colour-matched to the drag handles on the dial itself
    noFill();
    strokeWeight(1.5);
    stroke(230, 200, 80);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(p.lo));
    endShape();
    stroke(200, 80, 80);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(p.hi));
    endShape();

    // needle-value trace
    stroke(NEEDLE_COLOR);
    strokeWeight(2);
    beginShape();
    for (let p of seg) vertex(xAt(p), valToY(p.v));
    endShape();
  }

  // live value marker at the right edge (only while live, not while paused)
  if (graphHistory.length && !paused) {
    let last = graphHistory[graphHistory.length - 1];
    noStroke();
    fill(NEEDLE_COLOR);
    ellipse(plotW, valToY(last.v), 7);
  }

  pop(); // padL translate

  noStroke();
  fill(180);
  textSize(11);
  textAlign(LEFT, CENTER);
  text('Needle history · last ' + formatWindowLabel(GRAPH_WINDOW_SEC) + ' · scroll to zoom', padL, GRAPH_H - 8);

  if (paused) {
    fill(230, 200, 80);
    textAlign(RIGHT, CENTER);
    text('PAUSED', canvasW - padR, GRAPH_H - 8);
  }

  pop(); // canvasH translate
}

function toggleGraph() {
  showGraph = !showGraph;
  graphToggleBtn.html(showGraph ? 'Hide graph' : 'Show graph');
  resizeCanvas(canvasW, showGraph ? canvasH + GRAPH_H : canvasH);
  if (showGraph) pauseBtn.show(); else pauseBtn.hide();
  fitCanvas(); // resizeCanvas resets the CSS size; re-fit for the new height
}

function togglePause() {
  paused = !paused;
  if (!paused) {
    // fixed-width break, regardless of how long the pause actually was
    recTime += PAUSE_BREAK_MS;
    justResumed = true;
  }
  pauseBtn.html(paused ? 'Resume' : 'Pause');
}

function positionToolbar() {
  let rect = canvasElem.elt.getBoundingClientRect();
  // one row along the canvas's top-left, kept clear of the page's Back link
  // (which can overlap the canvas once it is shrunk to fill a phone screen)
  let back = document.getElementById('back');
  let x = rect.left + 14;
  if (back) x = Math.max(x, back.getBoundingClientRect().right + 8);
  let y = Math.max(rect.top + 14, 14);
  for (let btn of [graphToggleBtn, pauseBtn, fullscreenBtn]) {
    if (!btn || btn.elt.style.display === 'none') continue;
    btn.position(x, y);
    x += btn.elt.getBoundingClientRect().width + 8;
  }
}

function getPointer(e) {
  if (touches.length > 0) { return {x: touches[0].x, y: touches[0].y}; }
  return {x: mouseX, y: mouseY};
}

function hitTestArcWord(str, centerAng, radius, txtSize, mx, my) {
  push();
  textSize(txtSize);
  let totalW = textWidth(str);
  let arcSpan = degrees(totalW / radius);
  let startAng = centerAng - arcSpan / 2;

  for (let i = 0; i < str.length; i++) {
    let letter = str[i];
    let lw = textWidth(letter);
    let midAng = startAng + degrees(lw / 2 / radius);
    let x = dialCenterX + cos(midAng) * radius;
    let y = dialCenterY + sin(midAng) * radius;
    let hitR = max(18, txtSize * 0.6);
    if (dist(mx, my, x, y) < hitR) { pop(); return true; }
    startAng += degrees(lw / radius);
  }
  pop();
  return false;
}

// Grab tolerance (px, measured perpendicular to the border line). Fingers get
// a wider band than a mouse pointer. Close to the hub every border converges,
// so presses there always go to the needle instead.
const BORDER_GRAB_MOUSE = 10;
const BORDER_GRAB_TOUCH = 20;
const BORDER_MIN_R = 45;

// Which zone border (if any) lies under (x, y)? Returns 'low', 'high' or null.
// The whole radial border counts, from near the hub out past the rim.
function borderAt(x, y, tol) {
  let dx = x - dialCenterX, dy = y - dialCenterY;
  let best = null, bestDist = tol;
  for (let which of ['low', 'high']) {
    let ang = map(which === 'low' ? lowBoundary : highBoundary, 0, 100, -180, 0);
    let ux = cos(ang), uy = sin(ang);
    let along = dx * ux + dy * uy;               // distance out along the border
    if (along < BORDER_MIN_R || along > dialRadius + tol) continue;
    let across = abs(dx * uy - dy * ux);         // distance off the border line
    if (across < bestDist) { bestDist = across; best = which; }
  }
  return best;
}

function startInteraction(x, y, isTouch) {
  if (editingUnc) return;
  endInteraction(); // never carry a drag over from a missed release

  // a press on (or near) a zone border drags that border; anywhere else moves the needle
  // tolerances are on-screen pixels, so widen them when the meter is shrunk
  let border = borderAt(x, y, (isTouch ? BORDER_GRAB_TOUCH : BORDER_GRAB_MOUSE) / viewScale);
  if (border === 'low')  { draggingLow = true;  return true; }
  if (border === 'high') { draggingHigh = true; return true; }

  let d = dist(x, y, dialCenterX, dialCenterY);
  if (d < dialRadius + 8 && y < dialCenterY + 20) {
    draggingNeedle = true;
    updateNeedleFromPos(x, y);
    return true;
  }
  return false;
}

function dragInteraction(x, y) {
  if (draggingNeedle) updateNeedleFromPos(x, y);
  if (draggingLow) updateBoundaryFromPos(x, y, 'low');
  if (draggingHigh) updateBoundaryFromPos(x, y, 'high');
}

function endInteraction() {
  draggingNeedle = false;
  draggingLow = false;
  draggingHigh = false;
}

function mousePressed() {
  let p = getPointer();
  let outerR = dialRadius + 20;
  if (hitTestArcWord(uncertaintyText, -90, outerR, 32, p.x, p.y)) {
    // return false so p5 prevents the mousedown default, which would otherwise
    // move focus back to the page and immediately blur (close) the input
    startEditingUnc(); return false;
  }
  // When a drag starts, block the mousedown default: otherwise a double-click
  // selects page text and the next press-and-drag becomes a native drag-and-drop,
  // which stops normal mouse events (and the release) from reaching the sketch.
  if (startInteraction(p.x, p.y, false)) return false;
}
function mouseDragged(e) {
  // button no longer held (released outside the window): drop the drag
  if (e && e.buttons === 0) { endInteraction(); return; }
  let p = getPointer(); dragInteraction(p.x, p.y);
}
function mouseReleased() { endInteraction(); }

// p5 delivers every touch on the page here. Only handle touches that start on
// the meter: returning false (preventDefault) for a touch on a toolbar button
// would swallow its click, so buttons never responded to touch.
const onMeter = (e) => !e || e.target === canvasElem.elt;

function touchStarted(e) {
  if (!onMeter(e)) return;
  let p = getPointer();
  let outerR = dialRadius + 20;
  if (hitTestArcWord(uncertaintyText, -90, outerR, 32, p.x, p.y)) {
    startEditingUnc(); return false;
  }
  startInteraction(p.x, p.y, true);
  return false;
}
function touchMoved(e)  { if (!onMeter(e)) return; let p = getPointer(); dragInteraction(p.x, p.y); return false; }
function touchEnded(e)  { if (!onMeter(e)) return; endInteraction(); return false; }

// Dial value (0..100) for a pointer position. Below the dial's flat edge the
// pointer pins to the nearer end: atan2 gives +90..180 on the lower left, which
// a plain constrain(-180, 0) would clamp to 0° (= 100), flinging a left-side
// drag over to the far right.
function valueFromPos(mx, my) {
  let ang = atan2(my - dialCenterY, mx - dialCenterX);
  if (ang > 90) ang = -180;
  else if (ang > 0) ang = 0;
  return constrain(map(ang, -180, 0, 0, 100), 0, 100);
}

function updateNeedleFromPos(mx, my) {
  needleValue = valueFromPos(mx, my);
}

function updateBoundaryFromPos(mx, my, which) {
  let val = valueFromPos(mx, my);
  if (which === 'low') { lowBoundary = constrain(val, 0, highBoundary - 5); }
  else if (which === 'high') { highBoundary = constrain(val, lowBoundary + 5, 100); }
}

function startEditingUnc() {
  if (editingUnc) return;
  editingUnc = true;
  inputUnc.value(uncertaintyText);
  inputUnc.show();

  textSize(32);
  let w = max(80, textWidth(uncertaintyText) + 20) * viewScale;
  inputUnc.size(w, 36 * viewScale);
  inputUnc.elt.style.fontSize = (32 * viewScale) + "px";

  let outerR = dialRadius + 20;
  let centerAng = -90;
  let cx = dialCenterX + cos(centerAng) * outerR;
  let cy = dialCenterY + sin(centerAng) * outerR;

  let rect = canvasElem.elt.getBoundingClientRect();
  let pageX = rect.left + cx * viewScale;
  let pageY = rect.top + (cy - 34) * viewScale;

  inputUnc.position(pageX - w / 2, pageY);
  inputUnc.elt.focus();
  inputUnc.elt.select();
}

function finishEditingUnc() {
  if (!editingUnc) return;
  uncertaintyText = inputUnc.value();
  editingUnc = false;
  inputUnc.hide();
  fitCanvas();
}

function cancelEditingUnc() {
  editingUnc = false;
  inputUnc.hide();
  fitCanvas();
}

function keyPressed() {
  if (editingUnc) return; // don't hijack keys while typing in the label field

  if (key === ' ') {
    if (showGraph) togglePause();
    return false; // prevent the browser's default page-scroll-on-space
  }

  const step = 2;
  const minWidth = 10;
  let center = (lowBoundary + highBoundary) / 2;
  let half = (highBoundary - lowBoundary) / 2;

  if (keyCode === RIGHT_ARROW) {
    let maxMove = 100 - highBoundary;
    let move = min(step, maxMove);
    lowBoundary += move; highBoundary += move;
  } else if (keyCode === LEFT_ARROW) {
    let maxMove = lowBoundary;
    let move = min(step, maxMove);
    lowBoundary -= move; highBoundary -= move;
  } else if (keyCode === DOWN_ARROW) {
    let desiredHalf = half + step / 2.0;
    let maxHalf = min(center, 100 - center);
    let newHalf = min(desiredHalf, maxHalf);
    lowBoundary = center - newHalf; highBoundary = center + newHalf;
  } else if (keyCode === UP_ARROW) {
    let desiredHalf = half - step / 2.0;
    let minHalf = minWidth / 2.0;
    let newHalf = max(desiredHalf, minHalf);
    let maxHalf = min(center, 100 - center);
    newHalf = constrain(newHalf, minHalf, maxHalf);
    lowBoundary = center - newHalf; highBoundary = center + newHalf;
  }
}

// Touchpads send a rapid stream of small pixel deltas; mouse wheels send discrete
// notches (line mode, or large pixel jumps). Once a touchpad gesture is detected,
// stay in touchpad mode briefly so large momentum deltas aren't mistaken for a wheel.
let lastTouchpadWheel = -Infinity;

function isTouchpadWheel(event) {
  if (event.deltaMode !== 0) return false;                          // line/page mode = mouse wheel
  if (Math.abs(event.deltaY) < 50) { lastTouchpadWheel = millis(); return true; }
  return millis() - lastTouchpadWheel < 150;                        // momentum tail of a touchpad gesture
}

const NEEDLE_WHEEL_DIVISOR = 25;   // scroll px per needle unit (0–100); lower = more sensitive

function mouseWheel(event) {
  if (showGraph && mouseY > canvasH) {
    // scrolling over the graph panel zooms the time axis instead of the needle
    let zoomFactor = event.delta > 0 ? 1.12 : 1 / 1.12;
    GRAPH_WINDOW_SEC = constrain(GRAPH_WINDOW_SEC * zoomFactor, MIN_WINDOW_SEC, MAX_HISTORY_SEC);
    return false;
  }
  // Touchpad (natural scrolling) is inverted so the needle follows the fingers
  const dir = isTouchpadWheel(event) ? -1 : 1;
  needleValue = constrain(needleValue - dir * event.delta / NEEDLE_WHEEL_DIVISOR, 0, 100);
  return false;
}

function formatWindowLabel(sec) {
  if (sec < 60) return Math.round(sec) + 's';
  let m = Math.floor(sec / 60);
  let s = Math.round(sec % 60);
  return s ? (m + 'm ' + s + 's') : (m + 'm');
}
