// guide-readers.mjs: how many people read the Korvus guide pages.
//
// Since Dec 16th, 2026 every guide under korvus.industries/p/ reports one
// "seen_p_<name>" when a real browser renders it and one "guide_signup" when a
// reader presses a link to the signup page (korvus-engine, korvus_server.py).
// The Korvus feed carries those as view_js keys starting "p_" and as the click
// key "guide_signup". The Board printed neither as people: its "human page
// views" count by user agent, which includes scripts posing as browsers.
//
// This module turns the feed into one clause for the Board's Korvus traffic
// line. Pure function, counts only, no network call and no model call, so it
// can be checked under node without starting the server.

const num = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);

// the view_js keys that are guide pages, as { "p/<name>": count }
export function guideCounts(viewJs) {
  const out = {};
  for (const [k, v] of Object.entries(viewJs && typeof viewJs === "object" ? viewJs : {})) {
    if (!/^p_[a-z0-9_]+$/.test(k) || !num(v)) continue;
    // the page reports its name with underscores; guide names use hyphens
    out[`p/${k.slice(2).replace(/_/g, "-")}`] = num(v);
  }
  return out;
}

// The day the counter went live on korvus.industries (korvus-engine pull
// request 54, merged and serving Dec 16th, 2026). A week that began before it
// was only partly counted and is not a fair "before".
export const GUIDE_COUNTER_LIVE = "2026-12-16";

// true when the whole 14 day window (last 7 and the 7 before) was counted.
// today is the feed's own day, "YYYY-MM-DD".
export function priorWeekCounted(today) {
  const t = Date.parse(`${/^\d{4}-\d\d-\d\d$/.test(String(today)) ? today : new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const start = new Date(t - 13 * 86400000).toISOString().slice(0, 10);
  return start >= GUIDE_COUNTER_LIVE;
}

// the clause the Board prints. feed is the Korvus traffic feed as received.
export function guideReadersClause(feed, top = 5) {
  const f = feed && typeof feed === "object" ? feed : {};
  const w = f.last7 || {}, p = f.prior7 || {};
  const now = guideCounts(w.view_js), before = guideCounts(p.view_js);
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  const clicks = num((w.click || {}).guide_signup), clicksBefore = num((p.click || {}).guide_signup);
  const fair = priorWeekCounted(f.today);
  const head = `GUIDE READERS (guide pages under /p/ that a real browser rendered, reported by the page's own script, one count per page opened, so one person reading three guides counts three times; the "human page views" above count by user agent and are not people)`;
  if (!sum(now) && !(fair && sum(before))) {
    return `${head}: 0, no real browser has reported a guide page in the days this feed covers; signup link clicks from guides ${clicks}`;
  }
  const list = Object.entries(now)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, Math.max(1, top))
    .map(([k, v]) => `${k} ${v}${fair ? ` (${before[k] || 0})` : ""}`)
    .join(", ");
  return (
    `${head}, last 7 days${fair ? ", the 7 before in brackets" : `, counted since ${GUIDE_COUNTER_LIVE} so the 7 days before are not comparable yet`}: ` +
    `${sum(now)}${fair ? ` (${sum(before)})` : ""} across ${Object.keys(now).length} guides; ` +
    `most read: ${list || "none"}; ` +
    `signup link clicks from guides ${clicks}${fair ? ` (${clicksBefore})` : ""}`
  );
}
