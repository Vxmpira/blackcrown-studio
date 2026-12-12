// daily-desk-ingest.mjs (draft, not live)
//
// The Daily Desk session (a scheduled Claude Code run on the Claude plan, not
// on API credit) already writes each market day's video script, overlays,
// caption and three X posts, with a JSON block at the end of
// claude-sessions/daily/YYYY-MM-DD.md in the brain repo. Today Herald and Bard
// spend API credit writing the same kind of thing again.
//
// This script turns that JSON block into the proposals the server already
// knows how to handle, with no model call:
//   - up to 3 X posts, kind "post", PLATFORM: x, with an ANGLE line and the
//     UTM tag utm_content=<angle> the X lab scores on
//   - 1 video creative, kind "creative", format "video", with the overlay
//     lines in the server's own overlay shape
// The owner's green light in the boardroom still decides every one of them.
//
// Wiring (see INTEGRATION.md): call ingestDailyDesk({ vaultRoot, fileProposals })
// once a day after the brain sync, for example at 07:30 ET on market days.

import fs from "fs";
import path from "path";

// Daily Desk approach names -> the X lab's ten angles (xlab.mjs ANGLES)
const ANGLE_RULES = [
  [/news peg|news|peg/i, "news"],
  [/proof|stat|admission|side by side|teardown|record/i, "proof"],
  [/problem|pain/i, "pain"],
  [/curiosity|anticipation|open loop/i, "curiosity"],
  [/contrarian|disqualifier|who it is not for/i, "contrarian"],
  [/lesson|how ?to|teach/i, "howto"],
  [/story|scene/i, "story"],
  [/question/i, "question"],
  [/offer|free|price/i, "offer"],
  [/community|discord|eclipse/i, "community"],
];
export function angleFor(approach) {
  for (const [re, angle] of ANGLE_RULES) if (re.test(String(approach || ""))) return angle;
  return "news";
}

// The X lab scores clicks by utm_content=<angle>; the Daily Desk tags by date.
export function retagLink(text, angle) {
  return String(text).replace(/https:\/\/korvus\.industries\/\S*/g, (url) => {
    try {
      const u = new URL(url);
      u.searchParams.set("utm_source", "x");
      u.searchParams.set("utm_medium", "social");
      u.searchParams.set("utm_content", angle);
      return u.toString();
    } catch {
      return url;
    }
  });
}

export function readDailyJson(markdown) {
  const blocks = [...String(markdown).matchAll(/```json\s*\n([\s\S]*?)```/g)];
  if (!blocks.length) throw new Error("no json block in the daily note");
  return JSON.parse(blocks[blocks.length - 1][1]);
}

const NO_DASH = (s) => String(s || "").replace(/\s*[—–]\s*/g, ", ");

export function proposalsFromDaily(d) {
  const out = [];
  for (const p of (Array.isArray(d.x_posts) ? d.x_posts : []).slice(0, 3)) {
    const angle = angleFor(p.approach);
    const text = NO_DASH(retagLink(p.text, angle)).trim();
    if (!text || /see below/i.test(text)) continue;
    out.push({
      kind: "post",
      page: "x",
      summary: `X post, ${angle} angle, Daily Desk ${d.date}`.slice(0, 60),
      detail: [
        `WHAT: post the Daily Desk's ${p.approach} draft for ${d.date} on X`,
        "WHY: written by the Daily Desk session, no API credit spent on the copy",
        "CURRENT: (new post)",
        "PLATFORM: x",
        `ANGLE: ${angle}`,
        `NEW: ${text}`,
        "GREEN LIGHT MEANS: the post joins the X queue and goes out at the normal pacing",
      ].join("\n"),
    });
  }
  const v = d.video || {};
  if (v.script && Array.isArray(v.shots) && v.shots.length) {
    const overlay = (Array.isArray(v.overlays) ? v.overlays : []).slice(0, 6).map((o) => ({
      text: NO_DASH(o.text).slice(0, 44),
      t: Number(o.start ?? o.t) || 0,
      d: Math.max(1, (Number(o.end) || 0) - (Number(o.start) || 0)) || 2.5,
    }));
    out.push({
      kind: "creative",
      format: "video",
      target: "korvus",
      page: "video",
      summary: NO_DASH(`Video: ${v.title || "Daily Desk clip"}`).slice(0, 60),
      video: NO_DASH(v.shots.join(" ")).slice(0, 1200),
      overlay,
      caption: NO_DASH([v.caption, (v.hashtags || []).join(" ")].filter(Boolean).join("\n")).slice(0, 900),
      detail: [
        `WHAT: render the Daily Desk video for ${d.date}`,
        `WHY: script and shot list written by the Daily Desk session. Voiceover: ${NO_DASH(v.script).slice(0, 600)}`,
        "CURRENT: (new creative)",
        `NEW: ${NO_DASH(v.title)}`,
        "GREEN LIGHT MEANS: the server renders it on the usual route and files the post ask after",
      ].join("\n"),
    });
  }
  return out;
}

function nyDate(now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

// fileProposals is agent.mjs's own function; the list is capped at 3 per call there,
// so the posts and the creative go in two calls.
export function ingestDailyDesk({ vaultRoot, fileProposals, date = nyDate(), statePath }) {
  const state = (() => { try { return JSON.parse(fs.readFileSync(statePath, "utf8")); } catch { return {}; } })();
  if (state.lastDate === date) return { ok: true, msg: `already ingested ${date}` };
  const file = path.join(vaultRoot, "claude-sessions", "daily", `${date}.md`);
  if (!fs.existsSync(file)) return { ok: false, msg: `no Daily Desk note for ${date} on main yet (its pull request may be unmerged)` };
  const list = proposalsFromDaily(readDailyJson(fs.readFileSync(file, "utf8")));
  const posts = list.filter((p) => p.kind === "post");
  const rest = list.filter((p) => p.kind !== "post");
  const filed = [...fileProposals(posts, "daily-desk"), ...fileProposals(rest, "daily-desk")];
  try { fs.writeFileSync(statePath, JSON.stringify({ lastDate: date })); } catch {}
  return { ok: true, msg: `filed ${filed.length} asks from the Daily Desk note for ${date}` };
}

// dry run: node daily-desk-ingest.mjs /path/to/claude-sessions/daily/2026-12-11.md
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop()) && process.argv[2]) {
  const list = proposalsFromDaily(readDailyJson(fs.readFileSync(process.argv[2], "utf8")));
  console.log(JSON.stringify(list, null, 1));
}
