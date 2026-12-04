// recaps.mjs: the words of a trade recap post in the Eclipse-X #trade-recaps forum.
//
// One closed trade from the Korvus futures lab goes in, the post comes out. Nothing here
// calls a model and nothing is guessed: every sentence is built from that trade's own
// numbers (entry, exit, target, stop, how far it ran for and against, how long it was
// held, and the note the strategy wrote when it entered).
//
// Owner's note, 2026-12-04: "Why did you enter" and "Lesson's learned" needed better
// descriptions. The old lines repeated the strategy's shorthand ("2.1 deviations cheap to
// its sister index") and gave every gap trade the same lesson. Now:
//   why     what the strategy saw, in plain words with the numbers; the bet it was making;
//           and what the plan risked to make
//   lesson  what this trade did (how long, how far, how close to the stop, how much of the
//           target) and what that shows. Two trades with different numbers read differently
// These posts are a simulated record that members learn from. They describe what one trade
// did. They never tell anyone what to do.

const num = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
export const money = (n) => `${n < 0 ? "-" : "+"}$${Math.abs(Number(n) || 0).toFixed(2)}`;
// an index futures price: points with two decimals, no dollar sign
export const px = (n) => (num(n) == null ? "n/a" : Number(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const pts = (n) => `${Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} points`;
const pct = (x) => `${Math.max(0, Math.round(x * 100))}%`;
export const etClock = (iso) => {
  try {
    return new Date(iso).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
  } catch {
    return "";
  }
};
const span = (min) => {
  const m = Math.max(1, Math.round(min)), h = Math.floor(m / 60), r = m % 60;
  const hh = h ? `${h} hour${h === 1 ? "" : "s"}` : "", mm = r ? `${r} minute${r === 1 ? "" : "s"}` : "";
  return [hh, mm].filter(Boolean).join(" ");
};
const hoursOf = (h) => `${Number(h)} hour${Number(h) === 1 ? "" : "s"}`;
const INDEX = { MNQ: "the Nasdaq", MES: "the S&P 500" };
const SISTER = { MNQ: "the S&P 500", MES: "the Nasdaq" };

// the numbers every sentence is built from
export function recapFacts(t) {
  const long = (t.side || "long") === "long", dir = long ? 1 : -1;
  const entry = num(t.entry_px), exit = num(t.exit_px), target = num(t.target_px), stop0 = num(t.init_stop_px ?? t.stop_px);
  const stopDist = entry != null && stop0 != null ? Math.abs(entry - stop0) : 0;
  const tgtDist = entry != null && target != null ? Math.abs(target - entry) : 0;
  const move = entry != null && exit != null ? (exit - entry) * dir : 0;           // points in the trade's favor at the exit
  const mfe = num(t.mfe) == null ? null : Math.abs(num(t.mfe)), mae = num(t.mae) == null ? null : Math.abs(num(t.mae));
  const best = Math.max(mfe || 0, move > 0 ? move : 0);                            // the furthest it ran in favor
  let hold = num(t.hold_min);
  if (hold == null && t.entry_utc && t.exit_utc) {
    const d = (Date.parse(t.exit_utc) - Date.parse(t.entry_utc)) / 60000;
    hold = Number.isFinite(d) && d > 0 ? d : null;
  }
  return {
    long, dir, sym: String(t.sym || ""), entry, exit, target, stop0, stopDist, tgtDist, move, mfe, mae, best, hold,
    win: (Number(t.pnl) || 0) > 0,
    frac: tgtDist > 0 ? move / tgtDist : null,                                     // how much of the way to the target
    heat: mae != null && stopDist > 0 ? mae / stopDist : null,                     // how much of the way to the stop, at its worst
    lost: stopDist > 0 && move < 0 ? -move / stopDist : null,                      // share of the planned risk given up
    sister: SISTER[String(t.sym || "")] || "its sister index",
  };
}

// Why the strategy took the trade. The lab's note is shorthand written at the entry; this
// reads it and says the same thing the way a person would explain it to another trader.
export function recapWhy(t) {
  const f = recapFacts(t);
  const note = String(t.note || "").trim().replace(/\.+$/, "");
  const side = f.long ? "long" : "short";
  let m, text = "";
  if ((m = note.match(/^([\d.]+) deviations (cheap|rich) to its sister index over ([\d.]+) hour/i))) {
    const cheap = m[2].toLowerCase() === "cheap";
    text = `${f.sym} had ${cheap ? "fallen behind" : "run ahead of"} ${f.sister}. Measured against how the two indexes moved together over the last ${hoursOf(m[3])}, it sat ${m[1]} standard deviations ${cheap ? "below" : "above"} where ${f.sister} said it should be. The strategy's bet is that a gap that wide closes, so the trade went ${side} ${f.sym} for the ${cheap ? "catch-up" : "give-back"}, to be closed as soon as the gap closed`;
  } else if ((m = note.match(/^(up|down) ([\d.]+) over ([\d.]+) hour\(s\), ([\d.]+)x what normal noise gives/i))) {
    const up = m[1].toLowerCase() === "up";
    text = `${f.sym} had ${up ? "climbed" : "dropped"} ${pts(m[2])} over the last ${hoursOf(m[3])}, ${m[4]} times what ordinary back and forth produces in that time. The strategy's bet is that a move that much bigger than noise has real ${up ? "buying" : "selling"} behind it and keeps going, so the trade went ${side} with it`;
  } else if ((m = note.match(/^cleared the first (\d+) minute (high|low) of the (.+?) session \(([\d.]+)\)/i))) {
    const hi = m[2].toLowerCase() === "high";
    text = `Price broke ${hi ? "above" : "below"} ${px(m[4])}, the ${hi ? "high" : "low"} of the first ${m[1]} minutes of the ${m[3]} session. The strategy's bet is that a break of the opening range sets the session's first real direction, so the trade went ${side} with the break`;
  } else if ((m = note.match(/^cleared the ([\d.]+) hour (high|low) \(([\d.]+)\)/i))) {
    const hi = m[2].toLowerCase() === "high";
    text = `Price broke ${hi ? "above" : "below"} ${px(m[3])}, the ${hi ? "highest" : "lowest"} it had traded in the last ${hoursOf(m[1])}. The strategy's bet is that a clean break of a range that old keeps running, so the trade went ${side} with the break`;
  } else if ((m = note.match(/^([\d.]+) deviations (below|above) its ([\d.]+) hour average/i))) {
    text = `Price had stretched ${m[1]} standard deviations ${m[2].toLowerCase()} its ${Number(m[3])} hour average. The strategy's bet is that a stretch that far snaps back, so the trade went ${side}, back toward the average`;
  } else if ((m = note.match(/^(\S+) (\S+) story: (.+)$/i))) {
    const way = /^bull/i.test(m[2]) ? 1 : /^bear/i.test(m[2]) ? -1 : 0;
    const fade = /fade/i.test(String(t.family || "")) || (way !== 0 && way !== f.dir);
    const story = `A ${m[1].toLowerCase()} impact ${m[2].toLowerCase()} story hit the wire: "${m[3].trim()}"`;
    text = fade
      ? `${story}. Price ran further on it than the strategy allows for a first reaction, so the trade went ${side}, against the move, for the give-back`
      : `${story}. Price then moved the same way, which is the confirmation the strategy waits for, so the trade went ${side} with the news`;
  } else {
    text = [t.family ? `${t.family} setup` : "", note].filter(Boolean).join(": ") || "The strategy's entry rule fired";
  }
  const plan = f.stopDist > 0 && f.tgtDist > 0 ? ` The plan risked ${pts(f.stopDist)} to make ${pts(f.tgtDist)}.` : "";
  return `${text}.${plan}`;
}

// What this one trade teaches: first what happened, in its own numbers, then what that shows.
export function recapLesson(t) {
  const f = recapFacts(t);
  const why = String(t.reason || "").toLowerCase().replace(/_/g, " ");
  const after = f.hold ? ` ${span(f.hold)} after the entry` : "";
  const toTarget = f.frac != null && f.move > 0 ? `, ${pct(f.frac)} of the way to the target` : "";
  const where = f.move >= 0.005 ? `${pts(f.move)} in favor` : f.move <= -0.005 ? `${pts(f.move)} against the entry` : "at the entry price";
  // how close it came to being wrong while it was open
  const worst = f.mae == null ? "" : f.mae < 0.25 ? " It never traded against the entry." : ` At its worst it was ${pts(f.mae)} against the entry${f.heat != null ? `, ${pct(f.heat)} of the way to the stop` : ""}.`;
  const risked = f.lost != null ? `${pct(f.lost)} of the planned risk` : "a loss";

  if (why === "target") {
    return `Price reached the target${f.hold ? ` in ${span(f.hold)}` : ""}, ${pts(f.tgtDist)} from the entry.${worst} ` + (f.heat != null && f.heat >= 0.5
      ? "It was more than halfway to the stop before it turned, and the plan was left alone the whole time. That is what earned the full target."
      : "The read was right from the start and the trade was left alone until the target was hit. Nothing was taken early.");
  }
  if (why === "stop at entry") {
    return `It ran ${f.best >= 0.25 ? pts(f.best) : "one stop distance"} in favor, enough for the stop to be moved to the entry, then came all the way back and was closed there${after}. Moving the stop turned what could have been a full loss into a scratch. The price of that protection is that a trade which only needed a second push gets closed before it comes.`;
  }
  if (why === "stop") {
    return f.stopDist > 0 && f.best >= f.stopDist * 0.5
      ? `It ran ${pts(f.best)} in favor, then turned and hit the stop${after}. The read was right at first, and a trade that starts right can still lose. The stop kept the loss to the planned ${pts(f.stopDist)}.`
      : `Price never followed the setup. ${f.best >= 0.25 ? `The best it showed was ${pts(f.best)} in favor before the stop was hit${after}` : `It never traded in favor, and the stop was hit${after}`}. The market disagreed with the read early, and the stop ended the trade at the planned loss${f.stopDist > 0 ? ` of ${pts(f.stopDist)}` : ""} instead of letting it grow.`;
  }
  if (why === "gap closed") {
    if (f.win) {
      const tail = f.heat != null && f.heat >= 0.5
        ? "Price went more than halfway to the stop before the gap closed. The stop left room for that, and the trade only worked because it was given that room."
        : f.frac != null && f.frac < 0.35
          ? "This trade is a bet that the gap closes, not that price reaches the target. Once the gap closed the reason to hold was gone, so the gain was taken there."
          : `The gap closing carried price ${f.frac != null && f.frac >= 0.6 ? "most" : "a good part"} of the way to the target. Leaving on the reason for the trade, not on a price, kept the exit simple.`;
      return `The gap to ${f.sister} closed${after}, with ${f.sym} ${where}${toTarget}.${worst} ${tail}`;
    }
    if (f.move >= 0) return `The gap to ${f.sister} closed${after}, with ${f.sym} ${where}, not enough to cover the cost of the trade.${worst} The gap closed without ${f.sym} doing much of the moving, so there was little to take when the reason for the trade was gone.`;
    return `The gap to ${f.sister} closed${after}, but ${f.sym} was ${where} when it did.${worst} Being right that a gap will close is not the same as being right about which index does the moving. The reason for the trade was gone, so it was closed for ${risked} instead of waiting for the stop.`;
  }
  if (why.includes("time") || why.includes("flat")) {
    const limit = why.includes("flat") ? "The end of the session" : "The time limit";
    const head = `Neither the target nor the stop was reached. ${limit} closed the trade${after}, ${where}${toTarget}.`;
    if (f.win || f.move > 0) {
      if (f.frac != null && f.frac < 0.1) return `${head}${worst} Price barely moved, so the setup never turned into a trade either way. The limit closed it near the entry instead of leaving risk on for nothing.`;
      const gaveBack = f.best - Math.max(f.move, 0);
      return gaveBack >= Math.max(f.best * 0.5, 1)
        ? `${head} It had been up ${pts(f.best)} at its best and gave back ${pts(gaveBack)} of that while waiting. The limit is what kept a fading gain from turning into a loss.`
        : `${head}${worst} The idea was right but the move was slow, and the limit took what was there instead of holding on for more.`;
    }
    return `${head} ${f.best >= 0.25 ? `The best it showed was ${pts(f.best)} in favor.` : "It never traded in favor."} The setup did not move price enough to matter, and the limit ended it for ${risked} instead of the full stop.`;
  }
  if (why.includes("retired")) return "The strategy that opened this trade was retired while it was open, so the trade was closed at the entry price. It says nothing about the setup either way.";
  return `Closed ${where}${after}.${worst}`.trim();
}

// the two lines this file owns, as they sit in a post
export const whyLine = (t) => `> Why did you enter: ${recapWhy(t)}`;
export const lessonLine = (t) => `> Lesson's learned: ${recapLesson(t)}`;

export function recapPost(t) {
  const f = recapFacts(t);
  const planned = f.tgtDist > 0 && f.stopDist > 0 ? f.tgtDist / f.stopDist : null;
  const ratio = (x) => (Math.abs(x - Math.round(x)) < 0.05 ? String(Math.round(x)) : x.toFixed(1));
  const qty = Number(t.qty) || 1;
  // the forum's own template: plain labels, one per line
  const lines = [
    `> Ticker: **${t.sym}**`,
    `> Direction: ${f.long ? "Long" : "Short"}`,
    `> Entry: ${px(t.entry_px)}, ${etClock(t.entry_utc)}`,
    `> Exit: ${px(t.exit_px)}, ${etClock(t.exit_utc)}${t.reason ? ` (${String(t.reason).replace(/_/g, " ")})` : ""}`,
    `> RR: ${planned != null ? `1:${ratio(planned)}` : "n/a"}`,
    `> TP: ${px(t.target_px)}`,
    `> SL: ${px(f.stop0)}`,
    `> CMP: ${px(t.cmp)}`,
    `> Net PnL: ${money(t.pnl)}${t.r != null ? ` (${Number(t.r) >= 0 ? "+" : ""}${Number(t.r).toFixed(2)}R)` : ""}, ${qty} contract${qty === 1 ? "" : "s"}`,
    whyLine(t),
    lessonLine(t),
    t.simTag ? "" : `-# Korvus futures lab · simulated`,
  ].filter(Boolean);
  return {
    title: `${t.sym} ${f.long ? "Long" : "Short"} · ${money(t.pnl)}${t.family ? ` · ${t.family}` : ""}`.slice(0, 96),
    content: lines.join("\n").slice(0, 1990),
    win: (Number(t.pnl) || 0) > 0,
  };
}

// Posts that went out before the wording changed keep their numbers and get the new two
// lines. Everything else in the post is left exactly as it was written (the CMP on an old
// post is the price at the time it was posted, and stays that).
export function rewriteLines(content, t) {
  let hit = 0;
  const out = String(content || "").split("\n").map((line) => {
    if (/^>\s*Why did you enter:/i.test(line)) { hit++; return whyLine(t); }
    if (/^>\s*Lesson'?s learned:/i.test(line)) { hit++; return lessonLine(t); }
    return line;
  }).join("\n");
  return hit === 2 && out.length <= 1990 ? out : null;                               // not one of ours, or it would not fit: leave it alone
}
// api(method, path, body) -> { ok, status, json }. Returns what it did, for the log.
export async function refreshPosted({ api, guildId, forumId, trades, maxAgeDays = 21, now = Date.now(), wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const me = await api("GET", "/users/@me");
  const act = await api("GET", `/guilds/${guildId}/threads/active`);
  if (!me.ok || !act.ok || !me.json?.id) return { ok: false, what: `could not list the forum's posts (${me.status}/${act.status})`, edited: 0, threads: {} };
  const mine = (act.json?.threads || []).filter((th) => th.parent_id === forumId && th.owner_id === me.json.id);
  const threads = {};
  let edited = 0, same = 0, missing = 0;
  for (const t of trades) {
    if (!(now - Date.parse(t.exit_utc) < maxAgeDays * 86400000)) continue;
    const title = recapPost(t).title;
    let found = null;
    for (const th of mine.filter((x) => x.name === title)) {
      const msg = await api("GET", `/channels/${th.id}/messages/${th.id}`);            // a forum post's first message carries the thread's own id
      await wait(350);
      // the same strategy can make the same dollars twice; the entry line settles which post is which
      if (msg.ok && String(msg.json?.content || "").includes(`Entry: ${px(t.entry_px)}, ${etClock(t.entry_utc)}`)) { found = { th, content: msg.json.content }; break; }
    }
    if (!found) { missing++; continue; }
    threads[t.id] = found.th.id;
    const next = rewriteLines(found.content, t);
    if (!next || next === found.content) { same++; continue; }
    const r = await api("PATCH", `/channels/${found.th.id}/messages/${found.th.id}`, { content: next, allowed_mentions: { parse: [] } });
    await wait(350);
    if (!r.ok) return { ok: false, what: `Discord refused an edit (${r.status})`, edited, threads };
    edited++;
  }
  return { ok: true, what: `recap wording refreshed: ${edited} post${edited === 1 ? "" : "s"} rewritten, ${same} already current, ${missing} not found among the open posts`, edited, threads };
}
