// brief-rules.mjs (draft, not live): writes the Pre-market Brief's words from
// Korvus's scored stories with templates, no model call. It returns the same
// object the WRITER prompt asks the model for, so premarket.mjs keeps its own
// clean() pass, its renderer and its asks exactly as they are.
//
// Wiring (see INTEGRATION.md): in premarket.mjs writeBrief(), when
// process.env.BRIEF_WRITER === "rules", call
//   rulesBrief(items, boardRows(feed.board), feed.calendar || [], dateLabel)
// in place of deps.callJSON(...).

const INDEX_OF = [
  [/^(MNQ|NQ|QQQ)$/, "Nasdaq"],
  [/^(MES|ES|SPY)$/, "S&P"],
  [/^(MYM|YM|DIA)$/, "Dow"],
  [/^(CL|BZ)$/, "Crude"],
  [/^(GC|MGC)$/, "Gold"],
  [/^(ZN|ZB|ZF|ZT)$/, "Bonds"],
  [/^(6J)$/, "Yen"],
  [/^(DX|DXY)$/, "Dollar"],
];
const RANK = { high: 3, med: 2, low: 1 };

function indexFor(instruments) {
  const list = Array.isArray(instruments) ? instruments : String(instruments || "").split(/[,\s]+/);
  for (const sym of list) {
    for (const [re, label] of INDEX_OF) if (re.test(String(sym).toUpperCase())) return label;
  }
  return "Index futures";
}
function dirOf(d) {
  const s = String(d || "").toLowerCase();
  if (s === "bull" || s === "up") return "up";
  if (s === "bear" || s === "down") return "down";
  return "mixed";
}
function cut(text, max) {
  const t = String(text || "").replace(/\s+/g, " ").replace(/["—–]/g, "").trim();
  if (t.length <= max) return t;
  return t.slice(0, max).replace(/\s+\S*$/, "");
}
// A line on screen must read as a whole thought. cut() stops at the character
// limit wherever that falls, which left the film saying "MARKETS PRICE IN TWO
// ECB HIKES BY" and "State Dept. cable revealed systemic,". fit() keeps the
// limit and looks for an honest place to stop:
//   1. the whole text, when it fits
//   2. the longest opening clause that fits, when what follows the break is a
//      trailing clause that can go without changing what the opening says
//      ("..., easing fears of", "... as export curbs widen")
//   3. otherwise the words that fit, with any dangling connector taken off the
//      end and an ellipsis, so a cut reads as a cut and never as a broken line
// It never drops a clause that turns the meaning around (but, despite, unless...).
const DANGLING = new Set(("a an the and or but nor so yet of in on at to by for with from as into onto over under about against between during " +
  "amid after before since until while than that which who whose its their his her our is are was were be been will would could should may might " +
  "most more less this these those not no vs per via").split(" "));
const TURNS = /^(but|not|unless|despite|although|though|except|if|however|yet|without|only)$/i;
const TRAILS = /^(and|as|after|amid|while|with|the|a|an|which|who|sending|leaving|ahead|following|according)$/i;
const lastWord = (t) => (String(t).trim().split(/\s+/).pop() || "").toLowerCase().replace(/[^a-z'&]/g, "");
function clauseCut(text, max, min) {
  // every place a trailing clause could begin: after , ; : or a spaced hyphen, or before "as", "after", "amid", "while".
  // Not before "and": it joins nouns as often as clauses ("Stocks and bonds"), and half a subject is not a line.
  const re = /([,;:]\s+|\s+-\s+|\s+(?=(?:as|after|amid|while)\s))/gi;
  let best = "", m;
  while ((m = re.exec(text))) {
    const head = text.slice(0, m.index).trim();
    if (head.length > max) break;
    if (head.length < min) continue;
    const next = (text.slice(m.index + m[0].length).trim().split(/\s+/)[0] || "").replace(/[^A-Za-z]/g, "");
    if (!next || TURNS.test(next)) continue;                       // the rest reverses or limits the opening: keep it or cut honestly
    const punct = /^[,;:]/.test(m[0]) || /-/.test(m[0]);
    if (punct && !(TRAILS.test(next) || /ing$/i.test(next))) continue; // a comma inside a list or a name, not the end of a clause
    if (DANGLING.has(lastWord(head))) continue;
    best = head;
  }
  return best;
}
function fit(text, max, { ellipsis = true, min = Math.round(max * 0.45) } = {}) {
  const t = String(text || "").replace(/\s+/g, " ").replace(/["\u2014\u2013]/g, "").trim();
  if (t.length <= max) return t;
  const clause = clauseCut(t, max, min);
  if (clause) return clause;
  if (!ellipsis) return "";
  let words = t.slice(0, max - 1).replace(/\s+\S*$/, "").split(" ");
  while (words.length > 1 && DANGLING.has(lastWord(words[words.length - 1]))) words.pop();
  return words.join(" ").replace(/[,;:.\s]+$/, "") + "\u2026";
}
// The film's opening line. A headline that fits whole, or its opening clause;
// when neither reads as a whole thought, the line the brief answers every day.
const HOOK_FALLBACK = "What moved NQ and ES overnight";
function hookLine(headline) {
  return fit(headline, 44, { ellipsis: false, min: 16 }) || HOOK_FALLBACK;
}
function firstSentence(text) {
  const m = String(text || "").match(/^(.+?[.!?])(\s|$)/);
  return m ? m[1] : String(text || "");
}

export function rulesBrief(items, board, calendar, dateLabel) {
  const ranked = (items || [])
    .filter((i) => i && i.headline)
    .slice()
    .sort((a, b) => (RANK[b.impact] || 0) - (RANK[a.impact] || 0));
  // one story per market, so the three cards are not all about the Fed
  const seen = new Set();
  const picks = [];
  for (const i of ranked) {
    const idx = indexFor(i.instruments || i.inst);
    if (seen.has(idx) && ranked.length > 3) continue;
    seen.add(idx);
    picks.push(i);
    if (picks.length === 3) break;
  }
  if (!picks.length) throw new Error("Korvus returned no scored stories for the overnight window");

  const stories = picks.map((i) => ({
    index: indexFor(i.instruments || i.inst),
    dir: dirOf(i.direction || i.dir),
    impact: RANK[i.impact] ? i.impact : "med",
    headline: fit(i.headline, 56),
    why: fit(firstSentence(i.why || i.impact_desc || i.summary), 100),
  }));
  const lead = stories[0];
  const movers = (board || [])
    .slice()
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .slice(0, 2)
    .map((r) => `${r.label} ${r.pct > 0 ? "+" : ""}${Number(r.pct).toFixed(2)}%`)
    .join(", ");
  const events = (calendar || [])
    .slice(0, 2)
    .map((e) => cut(`${e.time || e.t || ""} ${e.event || e.name || e.title || ""}`, 40))
    .filter(Boolean)
    .join(", ");

  // from the story as Korvus wrote it, not from the copy already shortened for the card
  const hook = hookLine(picks[0].headline);
  const caption = [
    "ES and NQ futures news before the open",
    `${lead.index}: ${lead.headline}`,
    stories[1] ? `${stories[1].index}: ${stories[1].headline}` : movers ? `Overnight: ${movers}` : "",
    "Free overnight read at korvus.industries",
    "Education only, not financial advice.",
    "#futures #nasdaq #daytrading #premarket",
  ].filter(Boolean).join("\n");
  // X rules in xlab.mjs: one cashtag at most, end on the tagged link.
  // Kept under 240 characters so clean() in premarket.mjs never cuts the link.
  const link = "https://korvus.industries/?utm_source=x&utm_medium=social&utm_content=news";
  const xPost = `${cut(`Before the open: ${lead.headline}${/\u2026$/.test(lead.headline) ? " " : ". "}${events ? `On deck: ${events}. ` : ""}Not financial advice. $NQ`, 150)}\n${link}`;
  const ytTitle = cut(`Pre-market Brief ${dateLabel}: ${lead.headline}`, 90);
  const ytDescription = [
    ...stories.map((s) => `${s.index}: ${s.headline}`),
    "Free overnight read at korvus.industries",
    "Education only, not financial advice.",
  ].join("\n");

  return { hook, stories, caption, x_post: xPost, yt_title: ytTitle, yt_description: ytDescription };
}

// quick self test: node brief-rules.mjs
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const out = rulesBrief(
    [
      { impact: "high", dir: "bear", inst: ["ES", "NQ"], headline: "Hotter CPI print lifts Treasury yields overnight", why: "Rate cut odds fell, which weighs on index futures. More text." },
      { impact: "med", dir: "bull", inst: ["NQ"], headline: "Nvidia guides above estimates after the bell", why: "Megacap tech carries the Nasdaq." },
      { impact: "low", dir: "neut", inst: ["CL"], headline: "Crude flat ahead of EIA inventories", why: "Energy quiet." },
    ],
    [{ label: "Nasdaq", pct: -0.62 }, { label: "S&P", pct: -0.41 }],
    [{ time: "8:30", event: "CPI" }],
    "Dec 15"
  );
  console.log(JSON.stringify(out, null, 1));
}
