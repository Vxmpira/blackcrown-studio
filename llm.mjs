// llm.mjs: the one door every agent uses to reach the model. Corvid, Regent,
// Bard, Herald, Steward, their minions and the server's scheduled jobs all
// call through here, so caching, model choice, the spend meter and the daily
// budget live in one place instead of five copies of the same fetch.
//
// How a request is laid out, most stable first, because the cache matches on
// an exact prefix:
//   1. the company constitution (Institution.md). Byte for byte the same for
//      every agent, so agents on the same model share one cached copy. It is
//      cached for an hour and every read renews the hour, so it stays warm
//      around the clock.
//   2. the role prompt (who the agent is, its rules, the output shape). Cached
//      for an hour when the same prompt is in regular use; a prompt that only
//      runs now and then is sent plain, because a cache write nobody reads
//      costs more than not caching at all.
//   3. the live data and the task. Changes on every call, never cached.
//
// The default 5 minute cache was the old leak: the task engine waits at least
// 5 minutes between steps, so the cache had always just expired and every
// call paid the write premium without ever getting a read.
//
// THE KEEPER. A cached prompt dies an hour after its last read. The desks work
// in bursts with long quiet stretches (a cycle every two hours, work steps
// when there is a task), so prompts kept dying between uses: the next call
// either paid double to write the cache again or, for a prompt used less than
// hourly, was sent at full price every time. The keeper remembers every
// prompt that is used a few times a day and, shortly before its hour is up,
// sends a zero-output ping that reads it from the cache, which renews the
// hour. A ping costs a cache read (a tenth of the input price or less); the
// call it saves costs the full input price or a double-price rewrite.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { tune } from "./tuning.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SPEND_PATH = path.join(__dirname, "studio-spend.json");

// Three tiers. HEAD thinks (strategy cycles, reviews, anything the owner
// reads). HANDS does (task steps, scheduled reports). MINION fetches and
// drafts. Each agent file can still override its own model from .env.
export const MODELS = {
  head: (process.env.MODEL_HEAD || "claude-fable-5-2").trim(),
  hands: (process.env.MODEL_HANDS || "claude-sonnet-5-5").trim(),
  minion: (process.env.MINION_MODEL || "claude-haiku-5-5").trim(),
};

// USD per million tokens: input, output, cache read, 5 minute write, 1 hour write.
// From platform.claude.com/docs/en/about-claude/pricing, checked 2026-11-11.
const PRICES = {
  "claude-fable-5-2": [8, 40, 0.2, 10, 16],
  "claude-mythos-5-2": [8, 40, 0.2, 10, 16],
  "claude-fable-5-1": [10, 50, 0.25, 12.5, 20],
  "claude-fable-5": [10, 50, 1, 12.5, 20],
  "claude-opus-5-5": [4, 20, 0.2, 5, 8],
  "claude-opus-5": [5, 25, 0.5, 6.25, 10],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5, 4],
  "claude-sonnet-5": [2, 10, 0.2, 2.5, 4],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125, 0.2],
  "claude-haiku-4-5": [1, 5, 0.1, 1.25, 2],
};
function priceOf(model) {
  if (PRICES[model]) return PRICES[model];
  // dated ids such as claude-sonnet-5-5-20260801: longest known prefix wins
  const k = Object.keys(PRICES)
    .filter((p) => String(model).startsWith(p))
    .sort((a, b) => b.length - a.length)[0];
  // unknown model: assume the dearest so the budget errs on the safe side
  return PRICES[k] || PRICES["claude-fable-5"];
}
export function costOf(model, usage) {
  if (!usage) return 0;
  const [pin, pout, pread, pw5, pw1] = priceOf(model);
  const cc = usage.cache_creation || {};
  const w1 = cc.ephemeral_1h_input_tokens || 0;
  const w5 = cc.ephemeral_5m_input_tokens != null ? cc.ephemeral_5m_input_tokens : Math.max(0, (usage.cache_creation_input_tokens || 0) - w1);
  return (
    ((usage.input_tokens || 0) * pin +
      (usage.output_tokens || 0) * pout +
      (usage.cache_read_input_tokens || 0) * pread +
      w5 * pw5 +
      w1 * pw1) /
    1e6
  );
}

// ---------------------------------------------------------------------------
// spend meter: tokens and dollars per agent per day, kept for 14 days
// ---------------------------------------------------------------------------
function dayKey() {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}
let spend = null;
function loadSpend() {
  if (spend) return spend;
  try {
    spend = JSON.parse(fs.readFileSync(SPEND_PATH, "utf8"));
  } catch {
    spend = {};
  }
  return spend;
}
export function recordSpend(who, model, usage) {
  try {
    if (!usage) return;
    const all = loadSpend();
    const d = dayKey();
    all[d] = all[d] || {};
    const e = (all[d][who] = all[d][who] || { calls: 0, in: 0, out: 0, cacheRead: 0, cacheWrite: 0, usd: 0 });
    e.calls += 1;
    e.in += usage.input_tokens || 0;
    e.out += usage.output_tokens || 0;
    e.cacheRead += usage.cache_read_input_tokens || 0;
    e.cacheWrite += usage.cache_creation_input_tokens || 0;
    e.usd = Math.round(((e.usd || 0) + costOf(model, usage)) * 1e5) / 1e5;
    e.model = model;
    for (const k of Object.keys(all).sort().slice(0, -14)) delete all[k];
    fs.writeFileSync(SPEND_PATH, JSON.stringify(all));
    tally(costOf(model, usage));
  } catch {
    // the meter never takes an agent down
  }
}
export function getSpend() {
  return loadSpend();
}
export function spentToday() {
  const d = loadSpend()[dayKey()] || {};
  return Object.values(d).reduce((a, e) => a + (e.usd || 0), 0);
}

// ---------------------------------------------------------------------------
// monthly allowance: the model credit that comes with the owner's Claude plan
// arrives once a billing cycle and does not roll over. Left alone, a daily
// budget set by hand either drains it in the first week or leaves most of it
// unused. So when an allowance is set, each day's budget is paced from it:
// what is left in the cycle divided by the days left. A quiet day leaves more
// for the days after it; a heavy day (the owner's own messages always run)
// leaves less. The tally is this server's own meter, an estimate from the
// price table above. The real balance is in the Claude Console.
// ---------------------------------------------------------------------------
const ALLOW_PATH = process.env.ALLOWANCE_PATH || path.join(__dirname, "studio-allowance.json");
let allow = null;
function loadAllow() {
  if (allow) return allow;
  try {
    allow = JSON.parse(fs.readFileSync(ALLOW_PATH, "utf8")) || {};
  } catch {
    allow = {};
  }
  return allow;
}
function saveAllow() {
  try {
    fs.writeFileSync(ALLOW_PATH, JSON.stringify(allow));
  } catch {
    // the pacing falls back to the tally in memory; nothing breaks
  }
}
const ymd = (y, m, d) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m is 1 to 12
// The cycle that holds `today` (YYYY-MM-DD) for a renewal day of the month. A
// renewal day past the end of a short month falls on that month's last day.
export function cycleFor(today, day) {
  const [y, m, d] = today.split("-").map(Number);
  const at = (yy, mm) => Math.min(day, daysIn(yy, mm));
  let sy = y, sm = m;
  if (d < at(y, m)) {
    sm = m - 1;
    if (sm < 1) { sm = 12; sy = y - 1; }
  }
  let ny = sy, nm = sm + 1;
  if (nm > 12) { nm = 1; ny = sy + 1; }
  const start = ymd(sy, sm, at(sy, sm)), next = ymd(ny, nm, at(ny, nm));
  return { start, next, daysLeft: Math.max(1, Math.round((Date.parse(next) - Date.parse(today)) / 864e5)) };
}
// Brings the tally onto the current cycle. Returns the cycle, and whether the
// tally was just started (seeded from the daily meter, which already holds
// every call recorded so far today).
function ensureCycle(today) {
  const a = loadAllow();
  let day = tune.cycleDay();
  if (!(day >= 1)) {
    if (!a.anchorDay) a.anchorDay = Number(today.slice(8)); // no day set: the cycle starts the day pacing was first on
    day = a.anchorDay;
  }
  const c = cycleFor(today, Math.min(31, day));
  let seeded = false;
  if (a.start !== c.start) {
    const all = loadSpend();
    a.start = c.start;
    a.usd = Object.entries(all)
      .filter(([d]) => d >= c.start && d <= today)
      .reduce((sum, [, desks]) => sum + Object.values(desks).reduce((x, e) => x + (e.usd || 0), 0), 0);
    seeded = true;
    saveAllow();
  }
  return { ...c, seeded };
}
function tally(cost) {
  try {
    if (!(tune.monthlyUsd() > 0) || !(cost > 0)) return;
    const c = ensureCycle(dayKey());
    if (c.seeded) return; // the seed read the daily meter, and this call is already in it
    allow.usd = Math.round(((allow.usd || 0) + cost) * 1e5) / 1e5;
    saveAllow();
  } catch {
    // the meter never takes an agent down
  }
}
// Where the allowance stands, or null when none is set.
export function allowance(today = dayKey()) {
  const monthly = tune.monthlyUsd();
  if (!(monthly > 0)) return null;
  const c = ensureCycle(today);
  const spent = loadAllow().usd || 0;
  const left = Math.max(0, monthly - spent);
  // today's share is fixed at the day's start: what was left then, over the days left counting today
  const paced = Math.min(monthly, left + spentToday()) / c.daysLeft;
  const r2 = (n) => Math.round(n * 100) / 100;
  return { monthly, spent: r2(spent), left: r2(left), start: c.start, renews: c.next, daysLeft: c.daysLeft, paced: r2(paced) };
}

// ---------------------------------------------------------------------------
// daily budget: the wallet's guard rail. Owner-facing calls (his messages,
// reviews of what reaches him, executing what he approved) always run.
// Background work slows at 70 percent of the day's budget and pauses at 100
// percent until midnight New York time. AGENT_DAILY_BUDGET_USD=0 turns it off.
// ---------------------------------------------------------------------------
const rawBudget = Number(process.env.AGENT_DAILY_BUDGET_USD);
export const DAILY_BUDGET = Number.isFinite(rawBudget) && rawBudget >= 0 ? rawBudget : 5;
// the live cap: the owner's tuner value, else the .env default
export function budget() {
  const spent = spentToday();
  const tuned = tune.budgetUsd();
  let cap = Number.isFinite(tuned) && tuned >= 0 ? tuned : DAILY_BUDGET;
  // with a monthly allowance, the day's cap is the smaller of the owner's daily dial and the paced share
  let al = null;
  try {
    al = allowance();
  } catch {
    al = null;
  }
  if (al) cap = cap ? Math.min(cap, al.paced) : al.paced;
  const dry = Boolean(al) && al.left <= 0; // the cycle's allowance is used up: paused until it renews
  const level = dry ? "out" : !cap ? "off" : spent >= cap ? "out" : spent >= cap * 0.7 ? "tight" : "ok";
  return { cap, spent: Math.round(spent * 100) / 100, left: cap ? Math.max(0, Math.round((cap - spent) * 100) / 100) : null, level, allowance: al };
}
// No one desk may eat the whole day. Background work for a desk pauses once
// that desk alone has spent its share of the daily budget (owner calls still
// run). AGENT_SHARE_CORVID=0.4 means Corvid's background work stops at 40
// percent of the budget; the other desks default to 30 percent each.
const SHARE = { corvid: 0.4 };
function shareOf(who) {
  const tuned = tune.share(who);
  if (tuned) return tuned;
  const v = Number(process.env[`AGENT_SHARE_${String(who).toUpperCase().replace(/[^A-Z]/g, "_")}`]);
  return Number.isFinite(v) && v > 0 ? Math.min(1, v) : SHARE[who] || 0.3;
}
function deskSpent(who) {
  const d = loadSpend()[dayKey()] || {};
  return (d[who] && d[who].usd) || 0;
}
export function canSpend(who) {
  const b = budget();
  if (b.level === "out") return false;
  if (who && b.cap && deskSpent(who) >= b.cap * shareOf(who)) return false;
  return true;
}
export function thrift() {
  return budget().level === "tight" ? 2 : 1;
}
export function spendSummary() {
  try {
    const d = loadSpend()[dayKey()] || {};
    const k = (n) => (n >= 1000 ? Math.round(n / 1000) + "k" : String(n));
    const parts = Object.entries(d).map(([w, e]) => {
      const total = e.in + e.cacheRead + e.cacheWrite;
      const hit = total ? Math.round((e.cacheRead / total) * 100) : 0;
      return `${w} $${(e.usd || 0).toFixed(2)} (${k(total)} in, ${hit}% from cache, ${k(e.out)} out, ${e.calls} calls)`;
    });
    const b = budget();
    const pace = b.allowance
      ? b.allowance.left <= 0
        ? ` (the monthly allowance of $${b.allowance.monthly} is used up; background work is paused until it renews on ${b.allowance.renews})`
        : ` (paced from the monthly allowance: $${b.allowance.left.toFixed(2)} of $${b.allowance.monthly} left, ${b.allowance.daysLeft} day${b.allowance.daysLeft === 1 ? "" : "s"} to go)`
      : "";
    const head = (b.cap ? `TOKEN SPEND today: $${b.spent.toFixed(2)} of $${b.cap.toFixed(2)} budget` : `TOKEN SPEND today: $${b.spent.toFixed(2)}`) + pace;
    return parts.length ? `${head}. ${parts.join("; ")}` : `${head}, nothing yet`;
  } catch {
    return "TOKEN SPEND: unavailable";
  }
}
export function usageReport() {
  const all = loadSpend();
  const days = Object.keys(all).sort().slice(-14).map((day) => {
    const agents = Object.entries(all[day]).map(([who, e]) => {
      const total = e.in + e.cacheRead + e.cacheWrite;
      return { who, model: e.model || "", calls: e.calls, input: total, cached: e.cacheRead, written: e.cacheWrite, output: e.out, usd: Math.round((e.usd || 0) * 100) / 100, cacheHitPct: total ? Math.round((e.cacheRead / total) * 100) : 0 };
    });
    return { day, usd: Math.round(agents.reduce((a, x) => a + x.usd, 0) * 100) / 100, agents };
  });
  return { budget: budget(), models: MODELS, days };
}

// ---------------------------------------------------------------------------
// the call
// ---------------------------------------------------------------------------
const FALLBACK = { "claude-fable-5-2": "claude-fable-5", "claude-sonnet-5-5": "claude-sonnet-5" };
const swapped = new Map();
let institution = () => "";
export function setInstitution(fn) {
  institution = fn;
}
// A block must be about 512 tokens before the API will cache it. 2600
// characters clears that with room to spare for dense text.
const MIN_CACHE_CHARS = 2600;
let HOUR = { type: "ephemeral", ttl: "1h" };
const lastUse = new Map();
function inRegularUse(key) {
  const t = lastUse.get(key);
  lastUse.set(key, Date.now());
  return Boolean(t) && Date.now() - t < 55 * 60000;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------------
// the keeper's book: one entry per prompt (model + constitution + role)
// ---------------------------------------------------------------------------
const WARM_PATH = path.join(__dirname, "studio-warm.json");
const KEEP_USES = 3; // real uses in 24 hours before a prompt is worth keeping warm
const KEEP_IDLE_H = 10; // stop pinging a prompt nobody has really used in this long
const PING_AFTER_MIN = 50; // the cache lives 60 minutes from its last read
const DAY = 24 * 3600000;
let warm = null;
let warmDirty = false;
function warmBook() {
  if (warm) return warm;
  try {
    warm = JSON.parse(fs.readFileSync(WARM_PATH, "utf8"));
  } catch {
    warm = {};
  }
  return warm;
}
function saveWarm() {
  if (!warmDirty) return;
  warmDirty = false;
  try {
    fs.writeFileSync(WARM_PATH, JSON.stringify(warm));
  } catch {}
}
function usesIn24h(e, now = Date.now()) {
  e.uses = (e.uses || []).filter((t) => now - t < DAY);
  return e.uses.length;
}
// is this prompt in the keeper's care (so it is safe to cache it even though
// its next use may be more than an hour away)
function kept(key, now = Date.now()) {
  if (!keeperOn()) return false;
  const e = warmBook()[key];
  return Boolean(e) && usesIn24h(e, now) >= KEEP_USES - 1;
}
function keeperOn() {
  return (process.env.CACHE_KEEPER || "1").trim() !== "0" && tune.cacheKeeper() && Boolean(HOUR.ttl);
}
function noteUse(key, o, model, inst, role, cached, now = Date.now()) {
  const book = warmBook();
  const e = (book[key] = book[key] || { uses: [], pings: 0 });
  usesIn24h(e, now);
  e.uses.push(now);
  e.uses = e.uses.slice(-40);
  Object.assign(e, { model, who: o.who || "other", inst, role });
  if (cached) e.touched = now;
  warmDirty = true;
}
export function keeperState() {
  const now = Date.now();
  const rows = Object.values(warmBook()).map((e) => ({
    who: e.who, model: e.model, uses24h: usesIn24h(e, now), chars: (e.inst || "").length + (e.role || "").length,
    warm: Boolean(e.touched) && now - e.touched < 60 * 60000, pings: e.pings || 0,
  }));
  return { on: keeperOn(), prompts: rows.length, kept: rows.filter((r) => r.uses24h >= KEEP_USES).length, rows };
}
let zeroOut = 0; // max_tokens for a ping: 0 where the API allows a no-output request, else 1
// one pass: ping every kept prompt whose hour is nearly up. fetchFn and now
// are injectable for tests.
export async function keeperTick(now = Date.now(), fetchFn = fetch) {
  const key = process.env.ANTHROPIC_API_KEY;
  const out = { pinged: 0, dropped: 0 };
  if (!key || !keeperOn()) return out;
  const book = warmBook();
  for (const [k, e] of Object.entries(book)) {
    const n = usesIn24h(e, now);
    if (!n) {
      delete book[k]; // a day without a real use: forget it
      out.dropped++;
      warmDirty = true;
      continue;
    }
    const lastUse = e.uses[e.uses.length - 1];
    if (n < KEEP_USES || now - lastUse > KEEP_IDLE_H * 3600000) continue;
    if (e.touched && now - e.touched < PING_AFTER_MIN * 60000) continue;
    if (String(e.inst || "").length + String(e.role || "").length < MIN_CACHE_CHARS) continue;
    const system = [];
    if (String(e.inst || "").length >= MIN_CACHE_CHARS) system.push({ type: "text", text: e.inst, cache_control: HOUR });
    if (e.role) system.push({ type: "text", text: e.role, cache_control: HOUR });
    const send = () =>
      fetchFn("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: swapped.get(e.model) || e.model, max_tokens: zeroOut, system, messages: [{ role: "user", content: "." }] }),
      });
    try {
      let r = await send();
      if (r.status === 400 && zeroOut === 0) {
        const t = await r.text();
        if (/max_tokens/i.test(t)) {
          zeroOut = 1;
          r = await send();
        }
      }
      // touched either way, so a refused prompt is not retried every pass
      e.touched = now;
      warmDirty = true;
      if (r.ok) {
        const data = await r.json();
        recordSpend("cache keeper", e.model, data.usage);
        e.pings = (e.pings || 0) + 1;
        out.pinged++;
      }
    } catch {
      // the next pass tries again
    }
  }
  saveWarm();
  return out;
}
export function startKeeper() {
  const t = setInterval(() => keeperTick().catch(() => {}), 4 * 60000);
  if (t.unref) t.unref();
  return t;
}

// o: { who, model, system, user, maxTokens, hot, priority, bare }
//   hot       this prompt runs many times an hour, cache it from the first call
//   priority  "owner" for anything the owner is waiting on; skips the budget pause
//   bare      leave the constitution out (tiny utility calls)
export async function callLLM(o) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY missing in .env");
  if (o.priority !== "owner" && !canSpend(o.who)) {
    throw new Error(
      canSpend()
        ? `${o.who} has used its share of today's model budget, its background work is paused until midnight ET`
        : "daily model budget reached, background work is paused until midnight ET"
    );
  }
  let model = swapped.get(o.model || MODELS.head) || o.model || MODELS.head;
  const inst = o.bare ? "" : String(institution() || "").trim();
  let role = String(o.system || "");
  const system = [];
  const instBlock = inst.length >= MIN_CACHE_CHARS ? inst : "";
  if (!instBlock && inst) role = `${inst}\n\n${role}`;
  const useKey = crypto.createHash("sha1").update(`${model}\n${instBlock}\n${role}`).digest("hex");
  const regular = inRegularUse(useKey);
  const keep = kept(useKey);
  // the constitution is worth a cache write when something will read it back
  // within the hour: this prompt is in steady use, the keeper minds it, or
  // another prompt on the same model was used in the last hour
  const modelBusy = inRegularUse(`model:${model}`);
  if (instBlock) system.push(o.hot || regular || keep || modelBusy ? { type: "text", text: instBlock, cache_control: HOUR } : { type: "text", text: instBlock });
  let roleCached = false;
  if (role) {
    roleCached = (o.hot || regular || keep) && inst.length + role.length >= MIN_CACHE_CHARS;
    system.push(roleCached ? { type: "text", text: role, cache_control: HOUR } : { type: "text", text: role });
  }
  const build = () =>
    JSON.stringify({
      model,
      max_tokens: o.maxTokens || 1400,
      system: system.map((b) => (b.cache_control ? { ...b, cache_control: HOUR } : b)),
      messages: [{ role: "user", content: String(o.user || "") }],
    });
  let body = build();
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0 && lastErr && !/\(400\)/.test(lastErr.message)) await sleep(attempt === 1 ? 2500 : 8000);
    let r;
    try {
      r = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body,
      });
    } catch (e) {
      lastErr = new Error(`Anthropic unreachable: ${e.message || e}`);
      continue;
    }
    if (r.ok) {
      const data = await r.json();
      recordSpend(o.who || "other", model, data.usage);
      if (!o.bare && role) {
        noteUse(useKey, o, model, instBlock, role, roleCached);
        saveWarm();
      }
      const text = (data.content || [])
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
        .trim();
      return { text, usage: data.usage || {}, stop: data.stop_reason || "", model };
    }
    const t = await r.text();
    lastErr = new Error(`Anthropic (${r.status}): ${t.slice(0, 180)}`);
    // a model this key cannot reach: step down to the one it replaced for the
    // rest of the run, so a wrong id never takes every desk offline
    if ([400, 403, 404].includes(r.status) && /model/i.test(t) && FALLBACK[model] && !/ttl|cache_control/i.test(t)) {
      console.error(`[llm] ${model} refused (${r.status}), using ${FALLBACK[model]} instead`);
      swapped.set(model, FALLBACK[model]);
      model = FALLBACK[model];
      body = build();
      attempt = Math.min(attempt, 1) - 1;
      continue;
    }
    // if this account or model ever refuses the 1 hour lifetime, drop to the
    // default one for the rest of the run instead of failing every call
    if (r.status === 400 && HOUR.ttl && /ttl|cache_control/i.test(t)) {
      HOUR = { type: "ephemeral" };
      body = build();
      attempt = Math.min(attempt, 1) - 1;
      continue;
    }
    // only overload and rate limits are worth a second try; a refused request is not billed
    if (![429, 500, 502, 503, 529].includes(r.status)) break;
  }
  throw lastErr;
}

export function tidy(text) {
  return String(text || "")
    .trim()
    .replace(/^```(json)?/i, "")
    .replace(/```$/i, "")
    .trim()
    .replace(/\u2014|\u2013/g, ", ");
}

const REPAIR_SYSTEM =
  "You repair malformed JSON. The user message is one JSON object with syntax damage: stray prose around it, raw line breaks inside strings, unescaped quotes, a trailing comma, or a missing closing bracket. Return ONLY the corrected JSON object. Change nothing but the syntax: every key and every value stays word for word.";
const REMINDER =
  "\n\nREMINDER: your whole reply must be ONLY the JSON object, starting with { and ending with }. No prose, no code fences. Keep every string tight so the full object fits.";

// Ask for a JSON object. When the reply does not parse, the cheap fix comes
// first: the smallest model mends the syntax for a fraction of a cent. Only a
// reply that was cut off at the token limit, or that the mend could not save,
// is asked for again in full.
export async function callJSON(o, parse) {
  const first = await callLLM(o);
  const raw = tidy(first.text);
  try {
    return parse(raw);
  } catch (e) {
    if (raw && first.stop !== "max_tokens" && raw.length < 48000) {
      try {
        const fix = await callLLM({
          who: o.who,
          model: MODELS.minion,
          system: REPAIR_SYSTEM,
          user: raw,
          maxTokens: Math.min(16000, Math.ceil(raw.length / 2.4) + 500),
          priority: o.priority,
          bare: true,
        });
        return parse(tidy(fix.text));
      } catch {
        // fall through to the full second ask
      }
    }
    // an empty or cut-off reply usually means the token ceiling was too low
    // for this model; the second ask gets double the room
    const roomier = first.stop === "max_tokens" || !raw ? Math.min(16000, (o.maxTokens || 1400) * 2) : o.maxTokens;
    const second = await callLLM({ ...o, maxTokens: roomier, user: `${o.user}${REMINDER}` });
    try {
      return parse(tidy(second.text));
    } catch {
      const head = raw ? raw.slice(0, 140).replace(/\n/g, " ") : `(empty reply, stop reason ${first.stop || "unknown"}, ${first.usage.output_tokens || 0} output tokens, then ${second.stop || "unknown"})`;
      throw new Error(`${e.message}. Output head: ${head}`);
    }
  }
}
