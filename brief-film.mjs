// brief-film.mjs: the animated look of the Pre-market Brief.
//
// The first brief was type faded over a still picture. This one is drawn frame
// by frame so everything on screen moves for a reason:
//   - the backdrop is the brand's own black marble with pink ink moving through
//     it, flowing up on an up story and sinking on a down one
//   - every scene change is an ink front sweeping the frame, timed to the hit
//   - numbers roll up, bars grow out of a centre line (right for up, left for
//     down), headlines rise word by word from behind their baseline
//   - along the bottom sits the night itself: one tick for every headline
//     Korvus scored overnight, taller for impact, coloured by direction, with
//     the film's playhead crossing it
//   - the picture breathes with the music: the ink and the marks glow on the beat
// Nothing here is decoration with invented numbers. Every mark is a real figure
// from the Korvus feed.
//
// Two halves:
//   filmPlan(...)  pure and cheap; the scene list and timings (imported by premarket.mjs)
//   the renderer   run as its own process:  node brief-film.mjs job.json
//                  so a two minute render never stalls the server and a crash here
//                  can never take the server down with it
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawn } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const W = 1080, H = 1920, FPS = 30;
const L = 90, R = 930;                 // the right 150px stay clear for the platforms' buttons
const COL = { white: "#F7F2F5", gray: "#C6BDC9", dim: "#908598", pink: "#FF2D8F", green: "#3DDC97", red: "#FF4D6D", ink: "#07050A" };
const dirCol = (d) => (d === "up" ? COL.green : d === "down" ? COL.red : COL.gray);

// ---------------------------------------------------------------------------
// the plan: which scene plays when. Same lengths as the classic brief, so the
// sound hits land on the same cuts.
// ---------------------------------------------------------------------------
//
// cut "short" is the feed cut: the hook, the top story and the close, about
// 14 seconds. On a feed the viewer decides inside the first second and the
// platform ranks on how much of the film is watched, so the short cut says one
// thing and ends. The full brief is unchanged.
export function filmPlan({ brief, rows, calendar, cut }) {
  const scenes = [];
  let t = 0;
  const add = (type, len, data = {}) => { scenes.push({ type, t0: t, t1: t + len, ...data }); t += len; };
  if (cut === "short") {
    add("hook", 3.0);
    const top = (brief.stories || [])[0];
    if (top) add("story", 7.2, { story: top, n: 1 });
    add("close", 4.2);
    return { scenes, seconds: Math.ceil(t * 10) / 10, starts: scenes.map((s) => s.t0), cut: "short" };
  }
  add("hook", 4.4);
  if (rows && rows.length) add("board", 4.4);
  (brief.stories || []).forEach((s, i) => add("story", 7.2, { story: s, n: i + 1 }));
  add("calendar", 3.6, { cal: (calendar || []).slice(0, 4) });
  add("close", 4.2);
  return { scenes, seconds: Math.ceil(t * 10) / 10, starts: scenes.map((s) => s.t0) };
}

// ---------------------------------------------------------------------------
// small maths
// ---------------------------------------------------------------------------
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sm = (a, b, v) => { const x = clamp((v - a) / (b - a)); return x * x * (3 - 2 * x); };
const expoOut = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * clamp(x)));
const cubicOut = (x) => 1 - Math.pow(1 - clamp(x), 3);
const cubicInOut = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const backOut = (x) => { x = clamp(x); const c = 1.4; return 1 + (c + 1) * Math.pow(x - 1, 3) + c * Math.pow(x - 1, 2); };
const prog = (t, start, dur) => clamp((t - start) / dur);

// value noise: a fixed lattice of random numbers, smoothly blended. Fast enough
// to compute a whole ink field for every frame in plain JavaScript.
const PERM = new Uint8Array(512), LAT = new Float32Array(256);
{
  let s = 1337;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; }
  for (let i = 0; i < 512; i++) PERM[i] = p[i & 255];
  for (let i = 0; i < 256; i++) LAT[i] = rnd();
}
function noise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const X = xi & 255, Y = yi & 255;
  const a = LAT[PERM[PERM[X] + Y]], b = LAT[PERM[PERM[X + 1] + Y]];
  const c = LAT[PERM[PERM[X] + Y + 1]], d = LAT[PERM[PERM[X + 1] + Y + 1]];
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x, y, oct) {
  let f = 0, amp = 0.5, tot = 0;
  for (let i = 0; i < oct; i++) { f += amp * noise(x, y); tot += amp; x = x * 2.03 + 11.7; y = y * 2.03 + 5.3; amp *= 0.5; }
  return f / tot;
}

// ---------------------------------------------------------------------------
// the renderer
// ---------------------------------------------------------------------------
async function renderFilm(job) {
  const { createCanvas, GlobalFonts } = await import("@napi-rs/canvas");
  const fonts = path.join(__dirname, "assets", "fonts");
  GlobalFonts.registerFromPath(path.join(fonts, "SpaceGrotesk-Bold.ttf"), "SG");
  GlobalFonts.registerFromPath(path.join(fonts, "SpaceGrotesk-Medium.ttf"), "SGM");
  GlobalFonts.registerFromPath(path.join(fonts, "JetBrainsMono-Bold.ttf"), "JBM");
  GlobalFonts.registerFromPath(path.join(fonts, "JetBrainsMono-Regular.ttf"), "JBR");

  const { brief, rows = [], calendar = [], dateLabel = "", items = [], cut } = job;
  const plan = filmPlan({ brief, rows, calendar, cut });
  const total = plan.seconds;
  const frames = Math.round(total * FPS);
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");

  // ---- the music's loudness, frame by frame, so the picture can breathe with it ----
  const level = new Float32Array(frames + 2), thump = new Float32Array(frames + 2);
  if (job.envelope && fs.existsSync(job.envelope)) {
    try {
      const buf = fs.readFileSync(job.envelope);
      let off = buf.indexOf("data", 12) + 8;
      if (off < 8) off = 44;
      const rate = buf.readUInt32LE(24) || 8000;
      const n = Math.floor((buf.length - off) / 2);
      const per = rate / FPS;
      let lp = 0, peak = 1e-6, peakT = 1e-6;
      for (let f = 0; f < frames; f++) {
        let s = 0, sl = 0, c = 0;
        for (let i = Math.floor(f * per); i < Math.min(n, Math.floor((f + 1) * per)); i++) {
          const v = buf.readInt16LE(off + i * 2) / 32768;
          lp += (v - lp) * 0.08;                       // a gentle low pass: what is left is the kick and the hits
          s += v * v; sl += lp * lp; c++;
        }
        level[f] = c ? Math.sqrt(s / c) : 0; thump[f] = c ? Math.sqrt(sl / c) : 0;
        if (level[f] > peak) peak = level[f];
        if (thump[f] > peakT) peakT = thump[f];
      }
      let a = 0, b = 0;
      for (let f = 0; f < frames; f++) {               // quick to rise, slow to fall, like a meter needle
        const x = level[f] / peak, y = thump[f] / peakT;
        a = x > a ? lerp(a, x, 0.6) : lerp(a, x, 0.12);
        b = y > b ? lerp(b, y, 0.8) : lerp(b, y, 0.16);
        level[f] = a; thump[f] = b;
      }
    } catch { /* no envelope: the picture still moves, it just does not follow the music */ }
  }

  // ---- the marble: thin pale veins, computed once, drifting very slowly ----
  const MW = 600, MH = 1040;
  const marble = createCanvas(MW, MH);
  {
    const mx = marble.getContext("2d");
    const img = mx.createImageData(MW, MH), d = img.data;
    for (let y = 0; y < MH; y++) for (let x = 0; x < MW; x++) {
      const px = x / MW * 3.1, py = y / MH * 5.4;
      const wx = fbm(px * 0.9 + 3.1, py * 0.9 + 7.7, 3), wy = fbm(px * 0.9 + 9.4, py * 0.9 + 1.2, 3);
      const n1 = fbm(px + wx * 2.6, py + wy * 2.6, 4);
      const n2 = fbm(px * 2.2 - wy * 1.9 + 20, py * 2.2 + wx * 1.9 + 4, 3);
      const v1 = Math.pow(1 - Math.abs(2 * n1 - 1), 26);            // a hairline where the noise crosses its middle
      const v2 = Math.pow(1 - Math.abs(2 * n2 - 1), 34) * 0.55;
      const cloud = sm(0.42, 0.75, fbm(px * 0.6 + 40, py * 0.6 + 9, 3)) * 0.05;
      const a = clamp(v1 * 0.55 + v2 * 0.4 + cloud);
      const i = (y * MW + x) * 4;
      d[i] = 236; d[i + 1] = 214; d[i + 2] = 226; d[i + 3] = Math.round(a * 255);
    }
    mx.putImageData(img, 0, 0);
  }

  // ---- the ink: a small field, recomputed every frame and scaled up soft ----
  const FW = 180, FH = 320;
  const field = createCanvas(FW, FH), fx = field.getContext("2d");
  const fimg = fx.createImageData(FW, FH);
  function drawInk(t, mood, f) {
    const d = fimg.data;
    const beat = thump[f] || 0;
    const drift = mood.flow * t * 0.085;                // up stories rise, down stories sink
    const tt = t * 0.045;
    const gain = 0.9 + 0.25 * beat + mood.surge * 0.8;
    for (let y = 0; y < FH; y++) {
      const v0 = y / FH;
      for (let x = 0; x < FW; x++) {
        const u0 = x / FW;
        let px = u0 * 2.1, py = v0 * 3.7 + drift;
        if (mood.pull) {                                 // the close: everything drawn toward the mark
          const dx = u0 - 0.28, dy = v0 - 0.30, r = Math.sqrt(dx * dx + dy * dy) + 1e-4;
          const k = mood.pull * 0.55 * (0.4 + r);
          px += (dx / r) * k; py += (dy / r) * k * 1.7;
        }
        const qx = fbm(px + tt, py - tt * 0.6, 3), qy = fbm(px + 5.2 - tt * 0.7, py + 1.3 + tt, 3);
        const rx = fbm(px + 3.6 * qx + 1.7, py + 3.6 * qy + 9.2 - tt * 1.4, 3);
        const ry = fbm(px + 3.6 * qx + 8.3 + tt, py + 3.6 * qy + 2.8, 3);
        const v = fbm(px + 3.2 * rx, py + 3.2 * ry, 4);
        // where the ink is allowed to gather: two slow plumes, with the reading column kept dark
        const plume = Math.max(
          1 - Math.hypot((u0 - (0.92 + 0.08 * Math.sin(t * 0.21))) * 1.25, (v0 - (0.20 + 0.05 * Math.cos(t * 0.17))) * 0.95) * 1.5,
          1 - Math.hypot((u0 - (0.10 + 0.07 * Math.cos(t * 0.19))) * 1.3, (v0 - (0.86 + 0.04 * Math.sin(t * 0.23))) * 1.0) * 1.7,
          mood.pull ? 1 - Math.hypot((u0 - 0.28) * 1.3, (v0 - 0.30)) * 2.4 : 0
        );
        const pl = clamp(plume);
        const room = clamp(0.07 + 1.05 * pl * pl * (3 - 2 * pl) + mood.surge * 0.55);
        const body = sm(0.40, 0.78, v) * room;                              // the cloud
        const fil = Math.pow(1 - Math.abs(2 * rx - 1), 7) * sm(0.35, 0.7, v) * room;   // the bright threads inside it
        const hot = sm(0.70, 0.95, v) * room;
        let rr = 6 + body * 78 * gain + fil * 138 * gain + hot * 104 * gain;
        let gg = 4 + body * 6 * gain + fil * 22 * gain + hot * 34 * gain;
        let bb = 9 + body * 46 * gain + fil * 78 * gain + hot * 66 * gain;
        const i = (y * FW + x) * 4;
        d[i] = rr > 255 ? 255 : rr; d[i + 1] = gg > 255 ? 255 : gg; d[i + 2] = bb > 255 ? 255 : bb; d[i + 3] = 255;
      }
    }
    fx.putImageData(fimg, 0, 0);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = "high";
    ctx.drawImage(field, 0, 0, FW, FH, -6, -6, W + 12, H + 12);
  }

  const grain = createCanvas(256, 256);
  {
    const gx = grain.getContext("2d"), img = gx.createImageData(256, 256), d = img.data;
    let s = 99;
    for (let i = 0; i < d.length; i += 4) { s = (s * 1103515245 + 12345) >>> 0; const v = (s >>> 16) & 255; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
    gx.putImageData(img, 0, 0);
  }

  function backdrop(t, mood, f) {
    drawInk(t, mood, f);
    // the marble slab over it, moving a little slower than the ink for depth
    ctx.save();
    ctx.globalAlpha = 0.34;
    const ox = -70 + 34 * Math.sin(t * 0.05), oy = -90 + 46 * Math.cos(t * 0.04) - t * 1.2;
    ctx.drawImage(marble, 0, 0, MW, MH, ox, oy, MW * 2.05, MH * 2.05);
    ctx.restore();
    // a darker reading column down the left, so type always sits on near black
    const sc = ctx.createLinearGradient(0, 0, W, 0);
    sc.addColorStop(0, "rgba(5,3,7,0.62)"); sc.addColorStop(0.55, "rgba(5,3,7,0.34)"); sc.addColorStop(1, "rgba(5,3,7,0)");
    ctx.fillStyle = sc; ctx.fillRect(0, 0, W, H);
    const vg = ctx.createRadialGradient(W * 0.5, H * 0.46, H * 0.28, W * 0.5, H * 0.5, H * 0.74);
    vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(0,0,0,0.72)");
    ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    // a little film grain, new every other frame
    ctx.save();
    ctx.globalAlpha = 0.035; ctx.globalCompositeOperation = "overlay";
    const g = Math.floor(f / 2);
    const gxo = -((g * 97) % 256), gyo = -((g * 57) % 256);
    for (let y = gyo; y < H; y += 256) for (let x = gxo; x < W; x += 256) ctx.drawImage(grain, x, y);
    ctx.restore();
  }

  // ---- type helpers ----
  const font = (fam, px) => `${px}px ${fam}`;
  function wrapLines(text, fam, px, maxW, maxLines, spacing = 0) {
    ctx.font = font(fam, px); ctx.letterSpacing = `${spacing}px`;
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = []; let cur = [];
    for (const w of words) {
      const trial = [...cur, w].join(" ");
      if (cur.length && ctx.measureText(trial).width > maxW) { lines.push(cur); cur = [w]; } else cur.push(w);
    }
    if (cur.length) lines.push(cur);
    ctx.letterSpacing = "0px";
    if (lines.length > maxLines) { const kept = lines.slice(0, maxLines); kept[maxLines - 1] = [...kept[maxLines - 1].slice(0, -1), kept[maxLines - 1].slice(-1)[0].replace(/[.,;:]?$/, "…")]; return kept; }
    return lines;
  }
  // Poster setting: try every way of breaking the words into 1..maxLines lines, keep for each
  // count the break with the shortest longest line (then the most even), and take whichever
  // count lets the type be largest inside the box. No orphan words, no half-empty measure.
  function bestFit(text, fam, { maxW, maxH, maxPx, minPx, maxLines, lhMul = 1.06, spacing = 0 }) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const REF = 100;
    ctx.font = font(fam, REF); ctx.letterSpacing = `${spacing * REF / maxPx}px`;
    const wd = words.map((w) => ctx.measureText(w).width), sp = ctx.measureText(" ").width;
    ctx.letterSpacing = "0px";
    const width = (a, b) => { let t = 0; for (let k = a; k < b; k++) t += wd[k]; return t + sp * (b - a - 1); };
    let best = null;
    for (let n = 1; n <= Math.min(maxLines, words.length); n++) {
      let pick = null;
      const walk = (start, left, cuts) => {
        if (left === 1) {
          const all = [...cuts, words.length];
          const ws = all.map((c, k) => width(k ? all[k - 1] : 0, c));
          const mx = Math.max(...ws), mean = ws.reduce((x, y) => x + y, 0) / ws.length;
          const vr = ws.reduce((x, y) => x + (y - mean) * (y - mean), 0);
          const key = [mx, vr, ...ws.map((w) => -w)];
          if (!pick || key.some((v, k) => v !== pick.key[k]) && key.find((v, k) => v !== pick.key[k]) < pick.key[key.findIndex((v, k) => v !== pick.key[k])]) pick = { key, all, mx };
          return;
        }
        for (let c = start + 1; c <= words.length - (left - 1); c++) walk(c, left - 1, [...cuts, c]);
      };
      walk(0, n, []);
      if (!pick) continue;
      const px = Math.min(maxPx, (REF * maxW) / pick.mx, maxH / (0.82 + (n - 1) * lhMul));
      if (!best || px > best.px + 0.5) best = { px, lines: pick.all.map((c, k) => words.slice(k ? pick.all[k - 1] : 0, c)) };
    }
    if (best && best.px >= minPx) return { px: Math.floor(best.px), lines: best.lines };
    return { px: minPx, lines: wrapLines(text, fam, minPx, maxW, maxLines, spacing) };
  }
  // the largest size at which the text fits the width and the line budget
  function fitText(text, fam, sizes, maxW, maxLines, spacing = 0) {
    for (const px of sizes) {
      ctx.font = font(fam, px); ctx.letterSpacing = `${spacing}px`;
      const widest = Math.max(...String(text).split(/\s+/).map((w) => ctx.measureText(w).width));
      ctx.letterSpacing = "0px";
      const lines = wrapLines(text, fam, px, maxW, 99, spacing);
      if (widest <= maxW && lines.length <= maxLines) return { px, lines };
    }
    const px = sizes[sizes.length - 1];
    return { px, lines: wrapLines(text, fam, px, maxW, maxLines, spacing) };
  }
  // words rise into place from behind their own baseline, one after another
  function riseWords(lines, fam, px, x, y, lineH, t, { stagger = 0.055, dur = 0.55, color = COL.white, spacing = 0, glow = 0 } = {}) {
    ctx.font = font(fam, px); ctx.textBaseline = "alphabetic"; ctx.letterSpacing = `${spacing}px`;
    const space = ctx.measureText(" ").width;
    let k = 0;
    lines.forEach((words, li) => {
      const base = y + li * lineH;
      ctx.save();
      ctx.beginPath(); ctx.rect(x - 20, base - px * 0.98, W, px * 1.26); ctx.clip();
      let cx = x;
      for (const w of words) {
        const p = expoOut(prog(t, k * stagger, dur));
        if (p > 0) {
          ctx.globalAlpha = clamp(p * 1.6);
          ctx.fillStyle = color;
          if (glow) { ctx.shadowColor = color; ctx.shadowBlur = glow * p; }
          ctx.fillText(w, cx, base + (1 - p) * px * 1.05);
          ctx.shadowBlur = 0;
        }
        cx += ctx.measureText(w).width + space;
        k++;
      }
      ctx.restore();
    });
    ctx.globalAlpha = 1; ctx.letterSpacing = "0px";
    return k;
  }
  function label(text, fam, px, x, y, color, alpha = 1, spacing = 0, align = "left") {
    if (alpha <= 0) return 0;
    ctx.save();
    ctx.font = font(fam, px); ctx.letterSpacing = `${spacing}px`; ctx.textAlign = align; ctx.textBaseline = "alphabetic";
    ctx.globalAlpha = clamp(alpha); ctx.fillStyle = color; ctx.fillText(text, x, y);
    const w = ctx.measureText(text).width;
    ctx.restore();
    return w;
  }
  // typed on, one character at a time, with a block cursor while it types
  function typeOn(text, fam, px, x, y, color, t, cps = 34, spacing = 0) {
    const n = Math.floor(clamp(t * cps, 0, text.length));
    if (t <= 0) return;
    const w = label(text.slice(0, n), fam, px, x, y, color, 1, spacing);
    if (n < text.length || (t * 2) % 1 < 0.5 && t < text.length / cps + 0.9) { ctx.fillStyle = COL.pink; ctx.fillRect(x + w + 4, y - px * 0.78, px * 0.5, px * 0.92); }
  }
  // the crown, drawn by its own outline
  function crown(x, y, size, p, glow = 18, color = COL.pink, weight = 0.06) {
    if (p <= 0) return;
    const s = size / 36;
    ctx.save();
    ctx.translate(x, y); ctx.scale(s, s);
    ctx.lineWidth = Math.max(1.6, 36 * weight); ctx.lineJoin = "round"; ctx.lineCap = "round";
    ctx.strokeStyle = color; ctx.shadowColor = color; ctx.shadowBlur = glow;
    const len = 104;
    ctx.setLineDash([len, len]); ctx.lineDashOffset = len * (1 - cubicInOut(p));
    ctx.beginPath(); ctx.moveTo(4, 24); ctx.lineTo(4, 9); ctx.lineTo(12, 16); ctx.lineTo(18, 5); ctx.lineTo(24, 16); ctx.lineTo(32, 9); ctx.lineTo(32, 24); ctx.closePath(); ctx.stroke();
    ctx.setLineDash([22, 22]); ctx.lineDashOffset = 22 * (1 - cubicInOut(clamp(p * 1.6 - 0.6)));
    ctx.beginPath(); ctx.moveTo(8, 28.5); ctx.lineTo(28, 28.5); ctx.stroke();
    ctx.restore();
  }
  // a figure that rolls up to its value, every digit a little drum
  function rollNumber(value, decimals, fam, px, x, y, color, p, { prefix = "", suffix = "", glow = 0, align = "left" } = {}) {
    const shown = value * cubicOut(p);
    const str = Math.abs(shown).toFixed(decimals);
    ctx.save();
    ctx.font = font(fam, px); ctx.textBaseline = "alphabetic"; ctx.fillStyle = color;
    if (glow) { ctx.shadowColor = color; ctx.shadowBlur = glow; }
    const adv = ctx.measureText("0").width;
    const full = prefix + Math.abs(value).toFixed(decimals) + suffix;
    let cx = align === "right" ? x - ctx.measureText(full).width : x;
    ctx.fillText(prefix, cx, y); cx += ctx.measureText(prefix).width;
    const scale = Math.pow(10, decimals);
    const whole = Math.abs(shown) * scale;
    const target = Math.abs(value).toFixed(decimals);
    for (let i = 0; i < target.length; i++) {
      const ch = str.padStart(target.length, "0")[i];
      if (ch === ".") { ctx.fillText(".", cx, y); cx += ctx.measureText(".").width; continue; }
      const digitsRight = target.length - 1 - i - (target.indexOf(".") > i ? 1 : 0);
      const place = Math.pow(10, digitsRight);
      const frac = p >= 1 ? 0 : (whole / place) % 1;
      const roll = digitsRight === 0 ? frac : 0;
      const dgt = Math.floor((whole / place) % 10);
      ctx.save();
      ctx.beginPath(); ctx.rect(cx - 4, y - px * 0.92, adv + 8, px * 1.16); ctx.clip();
      ctx.fillText(String(dgt), cx, y - roll * px * 1.05);
      if (roll > 0) ctx.fillText(String((dgt + 1) % 10), cx, y + (1 - roll) * px * 1.05);
      ctx.restore();
      cx += adv;
    }
    ctx.fillText(suffix, cx, y);
    ctx.restore();
  }
  function roundRect(x, y, w, h, r) { ctx.beginPath(); ctx.roundRect(x, y, w, h, r); }
  function arrowGlyph(dir, x, y, s, color) {
    ctx.save(); ctx.fillStyle = color; ctx.beginPath();
    if (dir === "up") { ctx.moveTo(x, y + s); ctx.lineTo(x + s / 2, y); ctx.lineTo(x + s, y + s); }
    else if (dir === "down") { ctx.moveTo(x, y); ctx.lineTo(x + s / 2, y + s); ctx.lineTo(x + s, y); }
    else { ctx.moveTo(x + s / 2, y); ctx.lineTo(x + s, y + s / 2); ctx.lineTo(x + s / 2, y + s); ctx.lineTo(x, y + s / 2); }
    ctx.closePath(); ctx.fill(); ctx.restore();
  }

  // ---- the night, scored: one tick per headline, the film's playhead crossing it ----
  const night = (() => {
    const pts = (items || []).map((i) => ({ at: Date.parse(i.utc || ""), impact: i.impact, dir: i.dir })).filter((p) => Number.isFinite(p.at)).sort((a, b) => a.at - b.at);
    if (pts.length < 3) return null;
    const a = pts[0].at, b = Math.max(pts[pts.length - 1].at, a + 3600000);
    return { pts: pts.map((p) => ({ ...p, u: (p.at - a) / (b - a) })), a, b, high: pts.filter((p) => p.impact === "high").length };
  })();
  const NY = 1500;                                       // baseline of the strip
  function nightStrip(t, f, intro) {
    const playU = clamp(t / total);
    const beat = thump[f] || 0;
    ctx.save();
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = "rgba(247,242,245,0.16)"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(L, NY); ctx.lineTo(L + (R - L) * cubicOut(intro), NY); ctx.stroke();
    if (night) {
      for (const p of night.pts) {
        const x = L + p.u * (R - L);
        const born = cubicOut(prog(intro, p.u * 0.75, 0.25));       // the strip writes itself left to right
        if (born <= 0) continue;
        const passed = playU >= p.u;
        const h = (p.impact === "high" ? 64 : p.impact === "med" ? 36 : 16) * born * (passed ? 1 + 0.12 * beat : 1);
        const c = p.dir === "up" || p.dir === "bull" ? COL.green : p.dir === "down" || p.dir === "bear" ? COL.red : COL.gray;
        ctx.globalAlpha = passed ? 0.95 : 0.34;
        ctx.strokeStyle = c; ctx.lineWidth = p.impact === "high" ? 5 : 3; ctx.lineCap = "round";
        if (passed && p.impact === "high") { ctx.shadowColor = c; ctx.shadowBlur = 14; } else ctx.shadowBlur = 0;
        ctx.beginPath(); ctx.moveTo(x, NY - 4); ctx.lineTo(x, NY - 4 - h); ctx.stroke();
      }
      ctx.shadowBlur = 0;
    }
    // the playhead
    const px = L + playU * (R - L);
    ctx.globalAlpha = intro;
    ctx.strokeStyle = COL.pink; ctx.lineWidth = 3; ctx.shadowColor = COL.pink; ctx.shadowBlur = 16 + 14 * beat;
    ctx.beginPath(); ctx.moveTo(px, NY + 10); ctx.lineTo(px, NY - 84); ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = COL.pink; ctx.beginPath(); ctx.arc(px, NY - 84, 5 + 2 * beat, 0, 7); ctx.fill();
    ctx.restore();
    if (night) {
      const hr = (ms) => new Date(ms).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric" }).replace(" ", "");
      label(`${night.pts.length} HEADLINES SCORED OVERNIGHT`, "JBM", 26, L, NY + 48, COL.dim, intro * 0.95, 2);
      label(`${hr(night.a)} TO ${hr(night.b)} ET`, "JBR", 26, R, NY + 48, COL.dim, intro * 0.8, 1, "right");
    }
  }

  // ---- the ink front that carries one scene into the next ----
  function inkWipe(t) {
    for (const c of plan.starts.slice(1)) {
      const a = c - 0.34, b = c + 0.50;
      if (t < a || t > b) continue;
      const rise = cubicInOut(prog(t, a, 0.34));               // the front climbs and covers
      const leave = cubicInOut(prog(t, c - 0.05, 0.50));       // its tail follows at once and uncovers
      const edge = (base, seed, amp) => {
        const pts = [];
        for (let x = -20; x <= W + 20; x += 20) pts.push([x, base + (fbm(x * 0.004 + seed, t * 1.3 + seed, 3) - 0.5) * amp + (fbm(x * 0.018 + seed * 3, t * 2.1, 2) - 0.5) * amp * 0.35]);
        return pts;
      };
      const top = edge(lerp(H + 260, -320, rise), c * 1.7, 420);
      const bot = edge(lerp(H + 320, -260, leave), c * 2.9 + 4, 420);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(top[0][0], top[0][1]);
      for (const [x, y] of top) ctx.lineTo(x, y);
      for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i][0], bot[i][1]);
      ctx.closePath();
      ctx.save();
      ctx.clip();
      ctx.fillStyle = "#0E0309"; ctx.fillRect(0, 0, W, H);
      // the band is the ink itself, run hot and stretched the way it is travelling
      ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = 0.6;
      const slip = ((t - a) / (b - a)) * 620;
      ctx.drawImage(field, 0, 0, FW, FH, -40, -520 - slip, W + 80, H * 1.7);
      ctx.drawImage(field, 0, 0, FW, FH, W + 60, H * 1.5 - slip * 0.6, -(W + 120), -H * 1.9);
      ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
      ctx.restore();
      for (const [line, wgt] of [[top, 5], [bot, 3]]) {         // both edges burn pink
        ctx.beginPath(); ctx.moveTo(line[0][0], line[0][1]);
        for (const [x, y] of line) ctx.lineTo(x, y);
        ctx.strokeStyle = COL.pink; ctx.lineWidth = wgt; ctx.shadowColor = COL.pink; ctx.shadowBlur = 38; ctx.stroke();
        ctx.strokeStyle = "rgba(255,190,220,0.9)"; ctx.lineWidth = 1.5; ctx.shadowBlur = 0; ctx.stroke();
      }
      ctx.restore();
    }
  }

  // ---- the standing furniture: the mark, the scene counter ----
  // Drawn whole from the first frame: frame zero is the cover and the only
  // frame most of a feed ever sees, so nothing on it waits to arrive.
  function hud(t, sceneIndex) {
    crown(L - 4, 236, 62, 1, 16);
    const a = 1;
    label("KORVUS", "SG", 34, L + 76, 280, COL.white, a, 9);
    label(`${String(sceneIndex + 1).padStart(2, "0")} / ${String(plan.scenes.length).padStart(2, "0")}`, "JBR", 26, R, 276, COL.dim, a * 0.9, 2, "right");
  }

  // ---- the scenes. Each draws itself from its own clock (lt = seconds since it began). ----
  const topRow = (() => {
    const big = (list) => list.slice().sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))[0];
    const idx = big(rows.filter((r) => ["S&P 500", "NASDAQ 100", "DOW"].includes(r.label)));
    const top = idx && Math.abs(idx.pct) >= 0.05 ? idx : big(rows);
    return top && Math.abs(top.pct) >= 0.05 ? top : null;
  })();
  const pctDir = (p) => (p > 0.02 ? "up" : p < -0.02 ? "down" : "mixed");

  // The hook opens complete. The headline and the overnight figure are on
  // screen, at their true values, in frame zero: a viewer who gives the film
  // one second has read both, and the cover a platform takes from the first
  // frame is the film's best frame. What moves in that first second is around
  // the words, not the words themselves: the rule draws, the figure settles
  // from a size too large, the night strip writes itself, the ink swells.
  function sceneHook(lt, f) {
    label("PRE-MARKET BRIEF", "JBM", 36, L, 388, COL.pink, 1, 5);
    label(dateLabel.toUpperCase(), "JBR", 30, L, 438, COL.gray, 1, 2);
    const fit = bestFit(brief.hook.toUpperCase(), "SG", { maxW: R - L, maxH: 560, maxPx: 168, minPx: 90, maxLines: 4, lhMul: 1.02, spacing: -2 });
    const lh = fit.px * 1.02;
    const y0 = 500 + fit.px * 0.82;
    riseWords(fit.lines, "SG", fit.px, L, y0, lh, 99, { spacing: -2 });
    const endY = y0 + (fit.lines.length - 1) * lh;
    // a pink rule draws itself under the headline
    const rp = cubicInOut(prog(lt, 0.05, 0.55));
    ctx.fillStyle = COL.pink; ctx.shadowColor = COL.pink; ctx.shadowBlur = 14; ctx.fillRect(L, endY + 44, 220 * rp, 6); ctx.shadowBlur = 0;
    if (topRow) {
      const d = pctDir(topRow.pct), c = dirCol(d);
      const ny = 1340;
      // a soft bloom of the move's own colour behind the figure
      const g = ctx.createRadialGradient(L + 300, ny - 60, 10, L + 300, ny - 60, 460);
      g.addColorStop(0, d === "down" ? "rgba(255,77,109,0.20)" : "rgba(61,220,151,0.17)"); g.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = g; ctx.fillRect(0, ny - 520, W, 900);
      label(`${topRow.label}  ·  OVERNIGHT`, "JBM", 32, L, ny - 176, COL.gray, 1, 4);
      // the figure is never shown part way to its value: it lands from a size
      // a little too large and settles, so it moves without ever being wrong
      const settle = 1 + 0.10 * (1 - expoOut(prog(lt, 0, 0.5)));
      arrowGlyph(d, L, ny - 116, 90, c);
      rollNumber(topRow.pct, 2, "JBM", Math.round(176 * settle), L + 116, ny, c, 1, { prefix: topRow.pct > 0 ? "+" : "-", suffix: "%", glow: 26 + 20 * (thump[f] || 0) });
    } else {
      const sub = wrapLines("What moved overnight and why it matters before the open.", "SGM", 56, R - L, 3);
      riseWords(sub, "SGM", 56, L, endY + 190, 70, 99, { color: COL.gray });
    }
  }

  function sceneBoard(lt, f) {
    typeOn("OVERNIGHT FUTURES", "JBM", 36, L, 388, COL.pink, lt - 0.1, 34, 5);
    const list = rows.slice(0, 5);
    const span = Math.max(...list.map((r) => Math.abs(r.pct)), 0.25);
    const mid = (L + R) / 2, half = (R - L) / 2;
    const lead = list.slice().sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))[0];
    const beat = thump[f] || 0;
    // the centre line the bars grow out of: right is up, left is down
    const sp = cubicInOut(prog(lt, 0.15, 0.6));
    ctx.strokeStyle = "rgba(247,242,245,0.22)"; ctx.lineWidth = 2; ctx.setLineDash([6, 10]);
    ctx.beginPath(); ctx.moveTo(mid, 470); ctx.lineTo(mid, 470 + (list.length * 172 - 30) * sp); ctx.stroke(); ctx.setLineDash([]);
    list.forEach((r, i) => {
      const y = 540 + i * 172;
      const st = 0.3 + i * 0.13;
      const a = cubicOut(prog(lt, st, 0.5));
      if (a <= 0) return;
      const slide = (1 - expoOut(prog(lt, st, 0.7))) * 90;
      const d = pctDir(r.pct), c = dirCol(d);
      const isLead = r === lead && list.length > 1;
      ctx.save();
      ctx.translate(slide, 0);
      if (isLead) {                                       // the biggest move sits on a faint band of its own colour
        const g = ctx.createLinearGradient(L, 0, R, 0);
        g.addColorStop(0, "rgba(255,45,143,0)"); g.addColorStop(0.5, `rgba(255,45,143,${0.10 * a})`); g.addColorStop(1, "rgba(255,45,143,0)");
        ctx.fillStyle = g; ctx.fillRect(L - 40, y - 78, R - L + 80, 150);
      }
      const lw = label(r.label, "SG", 66, L, y, COL.white, a, -1);
      if (isLead) {
        const ca = cubicOut(prog(lt, st + 0.7, 0.4));
        ctx.globalAlpha = ca; ctx.strokeStyle = COL.pink; ctx.lineWidth = 2;
        roundRect(L + lw + 22, y - 42, 176, 40, 8); ctx.stroke();
        label("LEAD MOVE", "JBM", 22, L + lw + 36, y - 14, COL.pink, ca, 2);
        ctx.globalAlpha = 1;
      }
      ctx.globalAlpha = a;
      rollNumber(r.pct, 2, "JBM", 56, R, y, c, prog(lt, st + 0.1, 0.9), { prefix: r.pct > 0 ? "+" : r.pct < 0 ? "-" : "", suffix: "%", align: "right", glow: isLead ? 16 : 0 });
      ctx.globalAlpha = 1;
      // the bar
      const bp = expoOut(prog(lt, st + 0.18, 1.0));
      const len = Math.max(10, (Math.abs(r.pct) / span) * half) * bp * (isLead ? 1 + 0.02 * beat : 1);
      const by = y + 34, sign = r.pct >= 0 ? 1 : -1;
      ctx.fillStyle = "rgba(247,242,245,0.07)"; roundRect(L, by, R - L, 18, 9); ctx.fill();
      const x0 = sign > 0 ? mid : mid - len;
      const g = ctx.createLinearGradient(mid, 0, mid + sign * len, 0);
      g.addColorStop(0, d === "down" ? "rgba(255,77,109,0.35)" : d === "up" ? "rgba(61,220,151,0.35)" : "rgba(198,189,201,0.35)"); g.addColorStop(1, c);
      ctx.fillStyle = g; ctx.shadowColor = c; ctx.shadowBlur = isLead ? 22 + 12 * beat : 10;
      roundRect(x0, by, len, 18, 9); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = "#fff"; ctx.globalAlpha = bp; ctx.beginPath(); ctx.arc(mid + sign * len, by + 9, 10, 0, 7); ctx.fill(); ctx.globalAlpha = 1;
      ctx.restore();
    });
    const na = cubicOut(prog(lt, 1.7, 0.5));
    label("DOWN", "JBR", 22, L, 470 + list.length * 172 + 6, COL.dim, na * 0.9, 3);
    label("UP", "JBR", 22, R, 470 + list.length * 172 + 6, COL.dim, na * 0.9, 3, "right");
    label("Micro contracts shown, same index moves.", "JBR", 26, L, 470 + list.length * 172 + 62, COL.dim, na, 0);
  }

  function sceneStory(lt, f, sc) {
    const s = sc.story, c = dirCol(s.dir);
    // the story's number, huge and hollow, sitting behind everything and drifting
    ctx.save();
    const np = cubicInOut(prog(lt, 0.0, 1.1));
    ctx.font = font("SG", 520); ctx.textAlign = "right"; ctx.textBaseline = "alphabetic"; ctx.letterSpacing = "-12px";
    ctx.strokeStyle = COL.pink; ctx.lineWidth = 4; ctx.globalAlpha = 0.30 * np;
    ctx.setLineDash([2400, 2400]); ctx.lineDashOffset = 2400 * (1 - np);
    ctx.strokeText(`0${sc.n}`, R + 70 - lt * 6, 1404 - lt * 4);
    ctx.restore();
    // the chip: which market, which way
    const ka = cubicOut(prog(lt, 0.1, 0.45));
    ctx.save(); ctx.globalAlpha = ka;
    ctx.font = font("JBM", 34); ctx.letterSpacing = "3px";
    const name = s.index.toUpperCase(), nw = ctx.measureText(name).width;
    const chipW = nw + 92;
    roundRect(L, 350, chipW, 62, 10); ctx.fillStyle = "rgba(7,5,10,0.55)"; ctx.fill();
    ctx.strokeStyle = c; ctx.lineWidth = 2.5; ctx.stroke();
    arrowGlyph(s.dir, L + 20, 368, 26, c);
    ctx.fillStyle = COL.white; ctx.textBaseline = "alphabetic"; ctx.fillText(name, L + 62, 393);
    ctx.restore();
    // the impact meter: three cells, filled to the score Korvus gave it
    const lvl = s.impact === "high" ? 3 : s.impact === "med" ? 2 : 1;
    const mx0 = L + chipW + 28;
    for (let i = 0; i < 3; i++) {
      const on = i < lvl, p = backOut(prog(lt, 0.45 + i * 0.12, 0.35));
      ctx.save(); ctx.globalAlpha = ka;
      ctx.fillStyle = on ? COL.pink : "rgba(247,242,245,0.14)";
      if (on) { ctx.shadowColor = COL.pink; ctx.shadowBlur = 12 * p + 10 * (thump[f] || 0); }
      const hh = (20 + i * 12) * (on ? p : 1);
      roundRect(mx0 + i * 20, 404 - hh, 12, hh, 3); ctx.fill();
      ctx.restore();
    }
    label(s.impact === "high" ? "HIGH IMPACT" : s.impact === "med" ? "MEDIUM IMPACT" : "LOW IMPACT", "JBM", 26, mx0 + 74, 393, COL.pink, cubicOut(prog(lt, 0.6, 0.4)), 3);
    // the headline
    const fit = bestFit(s.headline, "SG", { maxW: R - L, maxH: 470, maxPx: 116, minPx: 76, maxLines: 4, lhMul: 1.1, spacing: -1.5 });
    const lh = fit.px * 1.1;
    const y0 = 470 + fit.px * 0.86;
    const n = riseWords(fit.lines, "SG", fit.px, L, y0, lh, lt - 0.3, { stagger: 0.06, dur: 0.65, spacing: -1.5 });
    const endY = y0 + (fit.lines.length - 1) * lh;
    // the direction rail: a line beside the headline that travels the way the market did
    const rp = cubicInOut(prog(lt, 0.35, 0.9));
    const top = 470, bot = endY + 18, rx = L - 38;
    ctx.save();
    ctx.strokeStyle = c; ctx.lineWidth = 5; ctx.lineCap = "round"; ctx.shadowColor = c; ctx.shadowBlur = 14;
    if (s.dir === "mixed") ctx.setLineDash([10, 14]);
    ctx.beginPath();
    if (s.dir === "down") { ctx.moveTo(rx, top); ctx.lineTo(rx, lerp(top, bot, rp)); } else { ctx.moveTo(rx, bot); ctx.lineTo(rx, lerp(bot, top, rp)); }
    ctx.stroke();
    ctx.restore();
    if (rp > 0.92 && s.dir !== "mixed") arrowGlyph(s.dir, rx - 13, s.dir === "down" ? bot + 2 : top - 26, 26, c);
    // why it matters
    const ws = 0.3 + n * 0.06 + 0.35;
    const dp = cubicInOut(prog(lt, ws - 0.1, 0.5));
    ctx.fillStyle = "rgba(247,242,245,0.28)"; ctx.fillRect(L, endY + 52, (R - L) * dp, 2);
    label("WHY IT MATTERS", "JBM", 24, L, endY + 104, COL.pink, cubicOut(prog(lt, ws, 0.4)), 4);
    const why = wrapLines(s.why, "SGM", 54, R - L, 5);
    why.forEach((words, i) => {
      const p = cubicOut(prog(lt, ws + 0.15 + i * 0.12, 0.5));
      label(words.join(" "), "SGM", 54, L, endY + 176 + i * 70 + (1 - p) * 22, COL.gray, p);
    });
  }

  function sceneCalendar(lt, f, sc) {
    typeOn("ON TODAY'S CALENDAR", "JBM", 36, L, 388, COL.pink, lt - 0.1, 34, 5);
    const cal = sc.cal || [];
    if (!cal.length) {
      const fit = fitText("No major US releases on the calendar today.", "SG", [100, 88], R - L, 3, -1);
      riseWords(fit.lines, "SG", fit.px, L, 560, fit.px * 1.1, lt - 0.3, { stagger: 0.06 });
      return;
    }
    const x = L + 10, y0 = 500, gap = 196;
    const lp = cubicInOut(prog(lt, 0.2, 0.9));
    ctx.strokeStyle = "rgba(255,45,143,0.55)"; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x, y0 - 20); ctx.lineTo(x, y0 - 20 + ((cal.length - 1) * gap + 60) * lp); ctx.stroke();
    cal.forEach((c, i) => {
      const y = y0 + i * gap, st = 0.3 + i * 0.2;
      const p = backOut(prog(lt, st, 0.4)), a = cubicOut(prog(lt, st, 0.45));
      if (a <= 0) return;
      ctx.fillStyle = COL.ink; ctx.beginPath(); ctx.arc(x, y, 15 * p, 0, 7); ctx.fill();
      ctx.strokeStyle = COL.pink; ctx.lineWidth = 4; ctx.shadowColor = COL.pink; ctx.shadowBlur = 14 + 10 * (thump[f] || 0); ctx.beginPath(); ctx.arc(x, y, 13 * p, 0, 7); ctx.stroke(); ctx.shadowBlur = 0;
      label(String(c.time || "").slice(0, 9).toUpperCase(), "JBM", 38, x + 46, y - 6, COL.pink, a, 2);
      const fit = fitText(String(c.title || "").slice(0, 44), "SG", [70, 62, 54, 48], R - x - 46, 1, -1);
      label(fit.lines[0].join(" "), "SG", fit.px, x + 46 + (1 - cubicOut(prog(lt, st, 0.6))) * 50, y + 70, COL.white, a, -1);
    });
  }

  function sceneClose(lt, f) {
    const beat = thump[f] || 0;
    crown(L, 430, 250, prog(lt, 0.1, 1.2), 34 + 26 * beat, COL.pink, 0.045);
    // the wordmark, letter by letter
    ctx.font = font("SG", 138); ctx.textBaseline = "alphabetic";
    let cx = L;
    "KORVUS".split("").forEach((ch, i) => {
      const p = expoOut(prog(lt, 0.7 + i * 0.07, 0.6));
      if (p > 0) { ctx.save(); ctx.beginPath(); ctx.rect(cx - 6, 760 - 132, 200, 160); ctx.clip(); ctx.globalAlpha = clamp(p * 1.5); ctx.fillStyle = COL.white; ctx.fillText(ch, cx, 760 + (1 - p) * 140); ctx.restore(); }
      cx += ctx.measureText(ch).width + 16;
    });
    const fit = fitText("Get this every morning. Free.", "SG", [84, 76], R - L, 2, -1);
    riseWords(fit.lines, "SG", fit.px, L, 900, fit.px * 1.1, lt - 1.25, { stagger: 0.06, color: COL.white, spacing: -1 });
    // the address, on a pink plate that wipes in
    const pp = expoOut(prog(lt, 1.9, 0.7));
    if (pp > 0) {
      ctx.save();
      ctx.font = font("SG", 62); const tw = ctx.measureText("korvus.industries").width;
      const pw = tw + 80, py = 1060;
      ctx.beginPath(); ctx.rect(L, py - 10, pw * pp, 130); ctx.clip();
      ctx.fillStyle = COL.pink; ctx.shadowColor = COL.pink; ctx.shadowBlur = 30 + 20 * beat; roundRect(L, py, pw, 104, 16); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = "#0B0409"; ctx.textBaseline = "alphabetic"; ctx.fillText("korvus.industries", L + 40, py + 72);
      ctx.restore();
    }
    label("Education only. Not financial advice.", "JBR", 28, L, 1250, COL.dim, cubicOut(prog(lt, 2.4, 0.5)), 0);
  }

  // what the ink does during each scene
  function moodAt(t, sc) {
    let flow = -0.35;                                     // a slow rise by default
    if (sc.type === "story") flow = sc.story.dir === "up" ? -1.5 : sc.story.dir === "down" ? 1.5 : -0.2;
    if (sc.type === "hook" && topRow) flow = topRow.pct > 0 ? -1.0 : 1.0;
    let surge = 0;
    for (const c of plan.starts) surge = Math.max(surge, Math.exp(-Math.abs(t - c) * 3.2) * 0.22);     // the ink swells at every cut
    const pull = sc.type === "close" ? cubicInOut(prog(t - sc.t0, 0, 3.2)) : 0;
    return { flow, surge, pull };
  }

  function drawFrame(f) {
    const t = f / FPS;
    let si = plan.scenes.findIndex((s) => t >= s.t0 && t < s.t1);
    if (si < 0) si = plan.scenes.length - 1;
    const sc = plan.scenes[si], lt = t - sc.t0;
    backdrop(t, moodAt(t, sc), f);
    // a slow push in on every scene, so the frame is never parked
    ctx.save();
    const z = 1 + 0.018 * (lt / (sc.t1 - sc.t0));
    ctx.translate(L, 700); ctx.scale(z, z); ctx.translate(-L, -700);
    if (sc.type === "hook") sceneHook(lt, f);
    else if (sc.type === "board") sceneBoard(lt, f);
    else if (sc.type === "story") sceneStory(lt, f, sc);
    else if (sc.type === "calendar") sceneCalendar(lt, f, sc);
    else sceneClose(lt, f);
    ctx.restore();
    hud(t, si);
    nightStrip(t, f, prog(t, 0.1, 1.3));
    inkWipe(t);
    // out to black at the tail. There is no fade in: the film opens lit, because
    // a black first frame reads as nothing there and is swiped past
    const fade = prog(t, total - 0.7, 0.7);
    if (fade > 0) { ctx.fillStyle = `rgba(0,0,0,${fade})`; ctx.fillRect(0, 0, W, H); }
  }

  // stills only: draw the named moments and stop (used to check the look before a full render)
  if (job.stills) {
    for (const sec of job.stills) {
      drawFrame(Math.round(sec * FPS));
      fs.writeFileSync(path.join(job.stillsDir, `still-${String(sec).replace(".", "_")}.jpg`), await canvas.encode("jpeg", 90));
    }
    return { stills: job.stills.length };
  }

  // ---- film it: raw frames down a pipe to ffmpeg, one encode, sound copied in ----
  const tmp = job.out.replace(/\.mp4$/, ".part.mp4");
  const args = ["-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(FPS), "-i", "pipe:0"];
  if (job.audio) args.push("-i", job.audio);
  args.push("-map", "0:v");
  if (job.audio) args.push("-map", "1:a", "-c:a", "copy");
  args.push("-t", String(total), "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p", "-r", String(FPS), "-movflags", "+faststart", tmp);
  const ff = spawn(job.ffmpeg || "ffmpeg", args, { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  ff.stderr.on("data", (d) => { err = (err + d).slice(-1200); });
  const done = new Promise((res, rej) => { ff.on("error", rej); ff.on("close", (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited ${code}: ${err.split("\n").filter(Boolean).slice(-2).join(" | ")}`)))); });
  ff.stdin.on("error", () => {});
  for (let f = 0; f < frames; f++) {
    drawFrame(f);
    const ok = ff.stdin.write(canvas.data());
    if (!ok) await new Promise((r) => ff.stdin.once("drain", r));
  }
  ff.stdin.end();
  await done;
  fs.renameSync(tmp, job.out);
  return { frames, seconds: total, cut: plan.cut || "full" };
}

// run as a program:  node brief-film.mjs job.json
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const job = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const t0 = Date.now();
  renderFilm(job).then((r) => { console.log(JSON.stringify({ ok: true, ...r, ms: Date.now() - t0 })); process.exit(0); })
    .catch((e) => { console.error(String(e && e.stack || e)); process.exit(1); });
}
