// xlab.mjs: THE X LAB. X exists to pull strangers toward the products, so
// every post is also a test. Each post is filed under one sales ANGLE, the
// server records which angle each published post used, reads the numbers back
// from X, and keeps a scoreboard by angle. The desks write the next posts off
// that scoreboard: more of what is working, and a steady share on angles that
// have not had a fair try yet.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = path.join(__dirname, "studio-xlab.json");

// the sales approaches a post can take; one per post
export const ANGLES = {
  curiosity: "an open loop: a surprising fact or question the click answers",
  pain: "names a problem the trader already feels (missed the overnight move, nine tabs open)",
  proof: "a specific result or number from the product itself, shown not claimed",
  contrarian: "disagrees with something traders commonly believe, then backs it",
  story: "a short scene: one trader, one morning, what happened",
  howto: "teaches one useful thing in the post itself, the product is the next step",
  news: "ties the product to something happening in the market today",
  offer: "the plain deal: what is free, what it costs, what you get",
  question: "asks the reader something they want to answer or argue with",
  community: "invites people into Eclipse-X or shows what happens there",
};
export const ANGLE_LIST = Object.keys(ANGLES);

let state = load();
function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { posts: [], readAt: 0, readErr: "" };
  }
}
function save() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch {}
}

// How X itself weighs a post: any link counts 23 whatever its length, plain
// Latin text counts 1 a character, and emoji, arrows and most symbols count 2.
// The cap is 280.
// Desks sometimes write a line break as the two characters backslash and n.
// Posted as is, X shows them literally and stops seeing the link beside them
// as a link, so the whole address counts against the 280. Make them real.
// A desk's working notes are not part of the post. A post went out with
// the desk's own length check on the end ("Raw about 185 with the full link,
// about 121 on X's count.") and a "Link:" label in front of the link. The
// server does the counting, so any trailing note about length is dropped, and
// so is the label. Only the tail is touched, and never the whole post.
const LEN_NOTE = /x['\u2019]?s count|\b280\b|\bchar(?:acter)?s?\b|\braw (?:about|length|count|is|was)\b|\bweighs? (?:about |in at )?\d|\b(?:length|count|weight)\s*[:=]\s*\d/i;
const X_URL = "(?:https?:\\/\\/)?(?:[a-z0-9-]+\\.)+[a-z]{2,}";
export function xStripNotes(text) {
  let t = String(text || "").trim();
  for (let pass = 0; pass < 4; pass++) {
    // where the last sentence, line or bracketed aside begins
    let keep = -1, tail = -1;
    for (const m of t.matchAll(/[.!?]["')\]]?\s+|\n+|\s+(?=[(\[])/g)) {
      if (m.index + m[0].length >= t.length) continue;
      keep = /^\s/.test(m[0]) ? m.index : m.index + m[0].trimEnd().length;
      tail = m.index + m[0].length;
    }
    if (tail < 0) break;
    const last = t.slice(tail);
    if (!(LEN_NOTE.test(last) && /\d{2,3}/.test(last))) break;
    t = t.slice(0, keep).trim();
  }
  return t
    .replace(new RegExp(`\\b(?:link|url)s?:\\s*(?=${X_URL})`, "gi"), "")
    .replace(new RegExp(`(${X_URL}\\S*)\\s+[.,;:]+(?=\\s|$)`, "gi"), "$1")
    .trim();
}
export function xClean(text) {
  return xStripNotes(
    String(text || "")
      .replace(/\\r?\\n|\\n/g, "\n")
      .replace(/\\t/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
  );
}
export function xWeight(text) {
  let t = xClean(text).normalize("NFC");
  let w = 0;
  t = t.replace(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:[\/?#][^\s]*)?/gi, () => {
    w += 23;
    return "";
  });
  for (const ch of t) {
    const c = ch.codePointAt(0);
    w += (c <= 4351) || (c >= 8192 && c <= 8205) || (c >= 8208 && c <= 8223) || (c >= 8242 && c <= 8247) ? 1 : 2;
  }
  return w;
}
export function angleOf(detail) {
  const a = ((String(detail || "").match(/^\s*ANGLE:\s*([a-z-]+)/im) || [])[1] || "").toLowerCase();
  return ANGLE_LIST.includes(a) ? a : "";
}

export function recordPost({ id, angle, number, text, at }) {
  if (!id || (state.posts || []).some((p) => p.id === String(id))) return;
  state.posts = [...(state.posts || []), { id: String(id), angle: angle || "unlabeled", number: number || 0, at: at || Date.now(), text: String(text || "").replace(/\s+/g, " ").slice(0, 300) }].slice(-600);
  save();
}
// which posts still need their numbers read: young ones every pass, and each
// post one last time after it is two days old, then never again
export function idsToRead(max = 40) {
  const now = Date.now();
  return (state.posts || [])
    .filter((p) => !p.final && now - p.at < 21 * 86400000)
    .sort((a, b) => b.at - a.at)
    .slice(0, max)
    .map((p) => p.id);
}
export function storeMetrics(rows) {
  const now = Date.now();
  for (const r of rows || []) {
    const p = (state.posts || []).find((x) => x.id === String(r.id));
    if (!p) continue;
    p.m = { imp: r.imp ?? null, likes: r.likes ?? 0, reposts: r.reposts ?? 0, replies: r.replies ?? 0, clicks: r.clicks ?? null, profile: r.profile ?? null };
    p.mAt = now;
    if (now - p.at > 48 * 3600000) p.final = true;
  }
  state.readAt = now;
  state.readErr = "";
  save();
}
export function noteReadError(msg) {
  state.readAt = Date.now();
  state.readErr = String(msg || "").slice(0, 160);
  save();
}
export function lastRead() {
  return { at: state.readAt || 0, err: state.readErr || "" };
}

export function scoreboard(days = 14) {
  const since = Date.now() - days * 86400000;
  const posts = (state.posts || []).filter((p) => p.at >= since);
  const by = {};
  for (const p of posts) {
    const a = (by[p.angle] = by[p.angle] || { angle: p.angle, n: 0, read: 0, imp: 0, clicks: 0, profile: 0, engage: 0, best: null });
    a.n++;
    if (!p.m || p.m.imp == null) continue;
    a.read++;
    a.imp += p.m.imp;
    a.clicks += p.m.clicks || 0;
    a.profile += p.m.profile || 0;
    a.engage += (p.m.likes || 0) + (p.m.reposts || 0) + (p.m.replies || 0);
    if (!a.best || p.m.imp > a.best.imp) a.best = { imp: p.m.imp, text: p.text, id: p.id };
  }
  const rows = Object.values(by).map((a) => ({ ...a, avg: a.read ? a.imp / a.read : null })).sort((x, y) => (y.avg ?? -1) - (x.avg ?? -1));
  return { rows, total: posts.length, untested: ANGLE_LIST.filter((k) => !by[k] || by[k].n < 5) };
}
export function scoreboardText() {
  const { rows, total, untested } = scoreboard();
  const lr = lastRead();
  const head = `X LAB, the last 14 days by sales angle (X exists to pull strangers to the products; every post is a test):`;
  if (!total) return `${head}\nNo post has been filed under an angle yet. Every X ask now carries ANGLE: one of ${ANGLE_LIST.join(", ")}.`;
  const lines = rows.map((a) => `- ${a.angle}: ${a.n} posts${a.read ? `, ${a.avg.toFixed(1)} impressions a post, ${a.clicks} link clicks, ${a.profile} profile clicks, ${a.engage} likes+reposts+replies${a.best && a.best.imp > 0 ? `; best (${a.best.imp}): "${a.best.text.slice(0, 70)}"` : ""}` : ", numbers not read yet"}`);
  const labelled = rows.filter((a) => a.angle !== "unlabeled" && a.read >= 3);
  const lead = labelled[0];
  const verdict = !lead
    ? "No angle has 3 measured posts yet, so there is no leader. Spread the next posts across angles."
    : lead.avg < 20
    ? `Nothing is breaking through: the best angle (${lead.angle}) averages ${lead.avg.toFixed(1)} impressions a post. At that level the account has no audience to test on, and the words are not the problem; reach is. Keep rotating angles, lean on what X shows to non-followers (a tag a trader searches, a post tied to today's market, a video), and say so if this holds for a week.`
    : `LEADER: ${lead.angle} at ${lead.avg.toFixed(1)} impressions a post. Put two of every three posts on the top two angles and the third on an untested one.`;
  return [head, ...lines, verdict, untested.length ? `Angles with fewer than 5 posts, each still owed a fair test: ${untested.join(", ")}.` : "", lr.err ? `X would not give numbers on the last read: ${lr.err}` : ""].filter(Boolean).join("\n");
}
export function xlabState() {
  return { ...scoreboard(), angles: ANGLES, lastRead: lastRead(), posts: (state.posts || []).slice(-40).reverse(), queue: state.queue || [], hold: xHold(), nextAt: state.nextAt || 0 };
}

// ---------------------------------------------------------------------------
// PACING. X locked the brand account three times in a week. The record showed
// why: approved posts went out in bursts a second apart, six of them were the
// placeholder "see below" instead of a post, and nothing stopped a repeat.
// X's automation rules forbid duplicative or substantially similar posts and
// spammy bulk posting. So: every approved post waits in a queue and goes out
// one at a time with a real gap, a post that is not a post never gets in, and
// when X says the account is locked everything stops until the owner unlocks.
// ---------------------------------------------------------------------------
const WORDS = (t) => new Set(xClean(t).toLowerCase().replace(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\S*/g, " ").replace(/[^a-z0-9$ ]/g, " ").split(/\s+/).filter((w) => w.length > 3));
function alike(a, b) {
  const A = WORDS(a), B = WORDS(b);
  if (A.size < 4 || B.size < 4) return 0;
  let both = 0;
  for (const w of A) if (B.has(w)) both++;
  return both / (A.size + B.size - both);
}
// "" when the text is a real post, otherwise why it is not one
export function postProblem(text) {
  const t = xClean(text);
  const bare = t.replace(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}\S*/gi, " ").trim();
  const short = bare.split(/\s+/).filter(Boolean).length <= 8;
  if (short && /^\W*(see|exact|final|full|the)?\s*(exact\s+|final\s+|full\s+)*(text|post|copy)?\s*(is\s+)?(see\s+)?(below|above|attached|follows|inline|as (filed|written))\b/i.test(bare) || (short && /^\W*(tbd|todo|placeholder|same as (above|before))\b/i.test(bare)))
    return `NEW must BE the post, word for word. "${t.slice(0, 40)}" is a pointer to text that is not there, and it would be posted exactly like that`;
  if (bare.split(/\s+/).filter((w) => /[a-z]{2,}/i.test(w)).length < 6) return `NEW must BE the finished post. "${t.slice(0, 40)}" is only ${bare.split(/\s+/).filter(Boolean).length} words, which is not a post`;
  const cash = t.match(/\$[A-Za-z]{1,6}\b/g) || [];
  if (new Set(cash.map((c) => c.toUpperCase())).size > 1) return `X allows one cashtag a post and this has ${cash.join(" ")}. Keep one and write the others as plain words`;
  return "";
}
// the recent or waiting post this one repeats, if any. X treats near copies as spam.
export function repeatOf(text, days = 14) {
  const since = Date.now() - days * 86400000;
  const pool = [...(state.posts || []).filter((p) => p.at >= since && p.angle !== "unlabeled"), ...(state.queue || [])];
  let worst = null;
  for (const p of pool) {
    const s = alike(text, p.text || p.content || "");
    if (s >= 0.55 && (!worst || s > worst.s)) worst = { s, text: String(p.text || p.content || "").replace(/\s+/g, " ").slice(0, 70), queued: !p.id };
  }
  return worst;
}
const etDay = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
const etClock = (t) => new Date(t).toLocaleTimeString("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
export function sentToday() {
  const d = etDay(Date.now());
  return (state.posts || []).filter((p) => etDay(p.at) === d).length;
}
export function xHold() {
  const h = state.hold;
  return h && h.until > Date.now() ? h : null;
}
export function setHold(reason, hours = 12) {
  state.hold = { until: Date.now() + hours * 3600000, reason: String(reason).slice(0, 200), since: Date.now() };
  save();
}
export function clearHold() {
  state.hold = null;
  save();
}
// when the item at this place in the queue should go out, given the gap and the daily cap
function etaFor(place, cfg) {
  let t = Math.max(Date.now(), state.nextAt || 0) + place * cfg.minGapMin * 60000;
  const room = Math.max(0, cfg.dailyMax - sentToday());
  if (place >= room) t = Math.max(t, Date.now() + 86400000 * Math.ceil((place - room + 1) / Math.max(1, cfg.dailyMax)));
  return t;
}
// -> { ok, msg }. Approved posts wait here; the server's minute tick sends them.
export function enqueue(item, cfg) {
  const q = state.queue || [];
  if (q.length >= cfg.dailyMax * 2) return { ok: false, msg: `the X queue is full (${q.length} approved posts are already waiting and ${cfg.dailyMax} go out a day). Hold this one and refile when the queue drains` };
  const eta = etaFor(q.length, cfg);
  state.queue = [...q, { ...item, content: String(item.content || ""), queuedAt: Date.now() }];
  save();
  const h = xHold();
  return {
    ok: true,
    msg: h
      ? `queued for X, but X has the account locked, so nothing goes out until the owner unlocks it (${q.length} ahead of it)`
      : `queued for X: goes out around ${etClock(eta)} ET${etDay(eta) !== etDay(Date.now()) ? " tomorrow or later" : ""}, ${q.length} ahead of it. Posts are spaced at least ${cfg.minGapMin} minutes apart so X does not flag the account`,
  };
}
// the next post to send right now, or null. Does not remove it: call sent() or dropped() after.
export function dueNow(cfg) {
  const q = state.queue || [];
  if (!q.length || xHold()) return null;
  if (Date.now() < (state.nextAt || 0)) return null;
  if (sentToday() >= cfg.dailyMax) return null;
  return q[0];
}
export function shiftQueue(cfg, pace = true) {
  state.queue = (state.queue || []).slice(1);
  // a real gap with some drift, so the account does not post on a metronome
  if (pace) state.nextAt = Date.now() + Math.round(cfg.minGapMin * 60000 * (1 + Math.random() * 0.35));
  save();
}
// a send that never reached X: keep the post at the front and wait ten minutes. False once it has had its tries.
export function retryLater(number, max = 3) {
  const q = state.queue || [];
  if (!q.length || q[0].number !== number) return false;
  q[0].tries = (q[0].tries || 0) + 1;
  if (q[0].tries >= max) return false;
  state.nextAt = Date.now() + 10 * 60000;
  save();
  return true;
}
export function removeQueued(number) {
  const before = (state.queue || []).length;
  state.queue = (state.queue || []).filter((q) => q.number !== number);
  save();
  return before - state.queue.length;
}
export function queueLine(cfg) {
  const q = state.queue || [], h = xHold();
  if (h) return `X HAS LOCKED THE BRAND ACCOUNT (${h.reason}). Nothing can post until the owner unlocks it at x.com. Do NOT file X posts until this line is gone; work on something else. ${q.length} approved post${q.length === 1 ? " is" : "s are"} waiting.`;
  return `X PACING: at most ${cfg.dailyMax} posts a day, at least ${cfg.minGapMin} minutes apart. ${sentToday()} sent today, ${q.length} approved and waiting${q.length ? `, next around ${etClock(etaFor(0, cfg))} ET` : ""}. File only what the queue has room for and make each one the best post you have.`;
}

export const X_RULES = `X IS THE COMPANY'S TRAFFIC ENGINE, the owner's standing order: its one job is to make a stranger curious enough to click through to us. X LOCKED THE ACCOUNT three times for posting like a bot, so these are hard rules: NEW is the finished post itself, word for word, never "see below" or any pointer to text elsewhere (six posts went out to the public reading "see below"); never post what is the same or nearly the same as a post from the last 14 days, say a new thing or say it a new way; one cashtag at most; approved posts are queued and sent one at a time with a long gap (the X PACING line on the Board has the numbers), so file fewer and better, never a batch of five at once. Every post is a test. EVERY X ask carries a line ANGLE: with exactly one of ${ANGLE_LIST.join(", ")} (${Object.entries(ANGLES).map(([k, v]) => `${k} = ${v}`).join("; ")}). Put the ANGLE line above NEW, never inside it. Read X LAB on the Board before you write: two of every three posts go to the angles winning on impressions and link clicks, the third to an angle with fewer than 5 posts, so every approach gets a fair test and the winners get more room. CRAFT: the first line is the hook and has to stand alone in a feed; one idea a post; talk to one trader, not to "traders"; never reuse a line that already ran; one or two tags a futures trader actually searches ($NQ $ES #futures #daytrading), never more; end on the link with utm_source=x&utm_medium=social&utm_content=<the angle> so clicks can be traced to the angle. NEW HOLDS ONLY THE WORDS THAT GO ON X, exactly as a stranger will read them: no label in front of the link (never Link: or URL:), no note about length, counts or how it weighs, no comment to the reviewer. Put any such note in WHY. The server counts the post itself and prints the count on the owner's card. LENGTH is weighed the way X weighs it: any link counts 23 whatever its length, emoji and arrows count 2 each, the cap is 280 and the server refuses anything over. Herald runs X as the company's social desk; any other desk with an idea for a post sends it to Herald with a memo instead of filing its own. THE ECLIPSE-X LINK: a post that sends people to Eclipse-X uses https://discord.gg/eclipse-x and no other Discord link; older invite codes in pages and notes are retired for posts, and the server swaps any it finds.`;
