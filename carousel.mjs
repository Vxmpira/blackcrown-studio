// carousel.mjs: THE CAROUSEL. One TikTok photo post a day, six slides.
//
// The run, in order:
//   1. the day's product comes off a fixed rotation (Korvus leads it)
//   2. one model call writes the six slides, the caption, and its hashtag picks
//   3. Bloom paints one picture per slide with the company's API key, and the
//      pictures carry NO wording
//   4. this server typesets the words over each picture with the house fonts
//      and cuts every slide to exactly 1080 x 1920, TikTok's photo size
//   5. the six files, the caption and five hashtags land in the owner's
//      TikTok channel on Discord, in swipe order, to post by hand
//
// Why the words are typeset here and not painted by the image model: an image
// model misspells. The owner retired slide posts once over a misspelled brand
// name. Text set by this server is spelled the way it was written, every time.
//
// The hashtags: five, taken first from the live TikTok trend list (the same
// Creative Center feed the desks read) and filled from evergreen tags for the
// product when the list does not hold five that fit. The drop says how many
// of the five came off the trend list, so nobody mistakes a filler for a trend.
//
// What it spends: six Bloom images a run, and one small model call. It will
// not start a run that would take the Bloom balance under the reserve.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STATE_PATH = process.env.CAROUSEL_STATE_PATH || path.join(__dirname, "studio-carousel.json");
const FONTS = path.join(__dirname, "assets", "fonts");
const FALLBACK_BG = path.join(__dirname, "assets", "brief", "bg.png");
export const SLIDES = 6;
export const TAGS = 5;
const W = 1080;
const H = 1920;
const L = 90; // left margin; the right 150px stay clear for TikTok's buttons

// One destination per product, and nothing here states a price: prices are
// the owner's. FlowStone has no public page yet, so it is not in the rotation.
export const PRODUCTS = {
  korvus: {
    name: "KORVUS", brand: "korvus", dest: "korvus.industries", advice: true,
    cta: "Create your free Korvus account",
    niche: ["futurestrading", "daytrading", "nasdaq", "stockmarket", "tradingtips"],
    brief: "KORVUS at korvus.industries. A market intelligence terminal built so index futures traders, especially beginners, get the whole picture on one screen: a scored news feed, the futures board, cross index SMT divergence, and session and macro context. Korvus does not trade headlines. It uses the news to explain what is moving the market and assembles everything into a directional read so the trader walks in prepared and understands why price is moving. It informs decisions, it never predicts price or promises profit. It is a research tool, never a signals or alerts service. Free Observer tier.",
  },
  lodestone: {
    name: "LODESTONE", brand: "korvus", dest: "korvus.industries/lodestone", advice: true,
    cta: "See LodeStone on the chart",
    niche: ["tradingview", "futurestrading", "daytrading", "nasdaq", "ict"],
    brief: "LODESTONE at korvus.industries/lodestone. The chart side of the Korvus stack: a session level toolkit for index futures on TradingView, built on ICT concepts, with zero repainting. It draws sessions, prior day and week levels, premium and discount, resting liquidity, SMT divergence, a restrained volume profile and sweep cleanup. It marks where price may matter. It never tells anyone when to enter. Included with Korvus Operator.",
  },
  eclipse: {
    name: "ECLIPSE-X", brand: "default", dest: "discord.gg/eclipse-x", advice: false,
    cta: "Join Eclipse-X free",
    niche: ["tradingcommunity", "daytrading", "entrepreneur", "discordserver", "buildinpublic"],
    brief: "ECLIPSE-X at discord.gg/eclipse-x. The free Discord community for independent operators in trading, AI and ecommerce. Building alone gets slow and lonely; this is a room of people a step ahead. No gurus, no courses, no upsell, just the room. Open invite, free to join.",
  },
  crown: {
    name: "CROWN", brand: "crown", dest: "blackcrown-intelligence.com", advice: false,
    cta: "Start a free chat",
    niche: ["ai", "privacy", "aitools", "productivity", "tech"],
    brief: "CROWN, also called BlackCrown Intelligence, at blackcrown-intelligence.com. A private AI workspace. Your chats are nobody's training data: never sold, never trained on. The angle is ownership, your context stays yours. Never build the pitch on other AIs forgetting you. Free tier with no card, so a skeptic can judge the output for themselves. Never say unlimited.",
  },
  brand: {
    name: "BLACKCROWN", brand: "default", dest: "blackcrownvxj.com", advice: false,
    cta: "See the house",
    niche: ["entrepreneur", "buildinpublic", "smallbusiness", "tech", "trading"],
    brief: "BLACKCROWN, the parent house brand, at blackcrownvxj.com. One house, three edges for independent operators: the Korvus market terminal, a private AI workspace, and the Eclipse-X community. Built by an operator, edge not hype, your data stays yours. Motto: a crown is not handed down, it is built. Do not describe the AI workspace in any detail.",
  },
};
const ROTATION = ["korvus", "eclipse", "korvus", "lodestone", "korvus", "crown", "brand"];
export function productFor(day) {
  const n = Math.floor(Date.parse(`${day}T12:00:00Z`) / 86400000);
  return ROTATION[((n % ROTATION.length) + ROTATION.length) % ROTATION.length];
}

let deps = {
  rendersDir: "",
  publicUrl: "",
  callJSON: null, // (opts, parser) => object
  parseJson: null,
  model: "",
  trends: async () => null, // the live TikTok trend list as text, or null
  credits: async () => null, // { balance, unlimited } or null
  bloomKey: "",
  brands: {}, // { korvus, crown, default } Bloom brand ids
  reserve: 10, // Bloom credits a run may never dip under
  drop: null, // async ({ files, urls, caption, title, note }) => bool
  settings: () => ({}),
  log: (...a) => console.log("[carousel]", ...a),
};
export function wireCarousel(d) {
  deps = { ...deps, ...d };
}

let state = load();
function load() {
  try {
    return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
  } catch {
    return { lastDay: "", runs: [] };
  }
}
function save() {
  try {
    fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  } catch {}
}
export function carouselState() {
  return { lastDay: state.lastDay, running: Boolean(state.running), runs: (state.runs || []).slice(-10).reverse() };
}

function etParts(d = new Date()) {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minute: Number(p.minute) };
}
// once a day, any day of the week, from the set hour on
export function carouselDue(now = new Date()) {
  const s = deps.settings() || {};
  if (s.enabled !== true || state.running) return false;
  const t = etParts(now);
  if (state.lastDay === t.day) return false;
  return t.hour >= Math.min(23, Math.max(0, Number(s.hourEt ?? 10)));
}

// ---------------------------------------------------------------------------
// the words
// ---------------------------------------------------------------------------
const WRITER = `You write one TikTok photo carousel for the BlackCrown brand family: exactly six slides, a caption, and hashtag picks.
Voice: anti guru, honest, specific, confident, plain and sharp, short sentences. Never hype, never a promised outcome, never financial or trading advice, no invented results, numbers, customers or testimonials. Never use em dashes or en dashes, never emoji, never double quote characters.
The post sells ONE product to ONE destination, both given below. Never mention any other BlackCrown product. Sell by fit, not by push: you are sitting across from one person, working out what they actually need, then showing whether this fits.
THE SIX SLIDES, in swipe order:
1. the hook: the viewer's own problem in their own words, a line that stops the scroll
2. why that problem keeps happening
3. what most people try, and why it does not fix it
4. what the product is, plainly
5. what changes for them, concretely, with no promised result
6. the next step: the call to action
Each slide has:
- "headline": at most 44 characters, the line people read first
- "body": at most 110 characters of plain support. Slide 1 may leave it empty. Slide 6 leaves it empty: the server prints the call to action and the destination itself.
- "image": 20 to 45 words describing a picture for an image generator: dark, cinematic, photographic or abstract, fitting the slide. The picture must hold NO words, letters, numbers, logos, watermarks, readable screens or charts with labels: the server typesets every word itself. Keep the upper middle of the frame calm and dark so text stays readable; put the subject low or to the edges. House look: near black, one magenta pink accent light, restrained. A raven or a crown only when it truly fits.
CAPTION: the first line carries the plain words people search. Then 2 or 3 short lines. End on the call to action and the destination. No hashtags inside the caption. At most 600 characters.
HASHTAGS:
- "trending": up to 5 tags chosen ONLY from the TRENDING NOW list in the message, copied exactly, best fit first. Choose a tag only when a person browsing it could plausibly want this post. Never choose a tag about a tragedy, a death, politics, a named person, a holiday sale, or another company's brand. If none fit, return an empty list.
- "niche": exactly 5 evergreen tags for this product's audience, lowercase, no # sign.
Output STRICT JSON only:
{"slides":[{"headline":"","body":"","image":""}],"caption":"","trending":[""],"niche":[""]}
Use line breaks inside strings as \\n.`;

export function clean(s, max) {
  let t = String(s || "")
    .replace(/\\n/g, "\n")
    .replace(/\s*[\u2014\u2013]\s*/g, ", ")
    .replace(/["\u201c\u201d]/g, "'")
    .replace(/[{}\\]/g, " ")
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .trim();
  if (max && t.length > max) t = t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
  return t;
}
const tagOf = (h) => String(h || "").replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "").slice(0, 40);
// the names on the live trend list, in rank order
export function parseTrends(text) {
  return [...String(text || "").matchAll(/#([\p{L}\p{N}_]+)/gu)].map((m) => m[1]);
}
// Five tags: trend-list picks first (only ones really on the list, at most
// `maxTrending`), then the writer's evergreen tags, then the product's own.
export function pickTags({ trending = [], niche = [], list = [], fallback = [], maxTrending = TAGS }) {
  const onList = new Map(list.map((n) => [n.toLowerCase(), n]));
  const out = [];
  const seen = new Set();
  const add = (t) => {
    const k = t.toLowerCase();
    if (!t || seen.has(k) || out.length >= TAGS) return false;
    seen.add(k);
    out.push(t);
    return true;
  };
  let fromTrends = 0;
  for (const raw of trending) {
    if (fromTrends >= Math.max(0, Math.min(TAGS, maxTrending))) break;
    const real = onList.get(tagOf(raw).toLowerCase());
    if (real && add(real)) fromTrends++;
  }
  for (const raw of [...niche, ...fallback]) add(tagOf(raw).toLowerCase());
  return { tags: out, fromTrends };
}

async function writeCarousel(key, trendsText) {
  const p = PRODUCTS[key];
  const list = parseTrends(trendsText);
  const user = [
    `PRODUCT AND DESTINATION: ${p.brief}`,
    `CALL TO ACTION: ${p.cta} at ${p.dest}`,
    p.advice ? "This is a trading product: the caption carries the words Not financial advice." : "",
    list.length ? `TRENDING NOW on TikTok in the US, in rank order:\n${list.map((n) => `#${n}`).join(" ")}` : "TRENDING NOW: the trend list is unavailable today. Return an empty trending list.",
  ].filter(Boolean).join("\n\n");
  const out = await deps.callJSON({ who: "carousel", model: deps.model, system: WRITER, user, maxTokens: 2200, priority: "owner" }, deps.parseJson);
  const slides = (Array.isArray(out.slides) ? out.slides : []).slice(0, SLIDES).map((s) => ({
    headline: clean(s.headline, 48),
    body: clean(s.body, 118),
    image: clean(s.image, 420),
  })).filter((s) => s.headline);
  if (slides.length !== SLIDES) throw new Error(`the writer returned ${slides.length} usable slides, a carousel needs ${SLIDES}`);
  const { tags, fromTrends } = pickTags({
    trending: Array.isArray(out.trending) ? out.trending : [],
    niche: Array.isArray(out.niche) ? out.niche : [],
    list,
    fallback: p.niche,
  });
  if (tags.length !== TAGS) throw new Error(`only ${tags.length} hashtags could be set, a post needs ${TAGS}`);
  let caption = clean(out.caption, 600).replace(/#[\p{L}\p{N}_]+/gu, "").replace(/[ \t]+\n/g, "\n").trim();
  if (p.advice && !/not financial advice/i.test(caption)) caption += "\nNot financial advice.";
  return { slides, caption, tags, fromTrends, trendsUp: list.length > 0 };
}

// ---------------------------------------------------------------------------
// the pictures: Bloom paints, this server typesets and sizes
// ---------------------------------------------------------------------------
const NO_TEXT = " The image contains absolutely no text: no words, letters, numbers, captions, logos, signage, watermarks or user interface. Vertical 9:16 composition, the upper middle of the frame dark and uncluttered.";
async function bloomImage(prompt, brandId) {
  const gen = await fetch("https://www.trybloom.ai/api/v1/images/generations", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": deps.bloomKey },
    body: JSON.stringify({ brandSessionId: brandId, prompt: prompt + NO_TEXT, aspectRatio: "9:16", imageSize: "2K", model: "pro" }),
    signal: AbortSignal.timeout(60000),
  });
  const gj = await gen.json().catch(() => ({}));
  const id = gj?.data?.ids?.[0];
  if (!gen.ok || !id) throw new Error(gj?.error?.message || `generation refused (${gen.status})`);
  const got = await fetch(`https://www.trybloom.ai/api/v1/images/${id}?wait=true`, { headers: { "x-api-key": deps.bloomKey }, signal: AbortSignal.timeout(200000) });
  const ij = await got.json().catch(() => ({}));
  if (ij?.data?.status !== "completed" || !ij?.data?.imageUrl) throw new Error(`picture not completed (${ij?.data?.status || got.status})`);
  const img = await fetch(ij.data.imageUrl, { signal: AbortSignal.timeout(60000) });
  if (!img.ok) throw new Error(`picture download answered ${img.status}`);
  return Buffer.from(await img.arrayBuffer());
}

// Word wrap by an average glyph width; libass gets explicit line breaks so a
// long word can never run off the right edge into TikTok's buttons.
function wrapLines(text, maxChars, maxLines) {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (!cur) cur = w;
    else if ((cur + " " + w).length <= maxChars) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    lines[maxLines - 1] = lines[maxLines - 1].replace(/[.,;:]?$/, "…");
  }
  return lines;
}
const C = { white: "&H00F7F2F5", gray: "&H00D9D2DB", dim: "&H00A89DAE", pink: "&H008F2DFF" };
const assText = (s) => String(s).replace(/[{}\\]/g, " ").replace(/\n/g, " ");
// One slide's typesetting. Everything sits in the band TikTok leaves clear:
// under the top bar, left of the buttons, above the caption.
export function slideAss({ product, index, total, headline, body, cta, dest, advice }) {
  const last = index === total;
  const ev = (style, x, y, text) => `Dialogue: 0,0:00:00.00,0:00:10.00,${style},,0,0,0,,{\\an7\\pos(${x},${y})}${text}`;
  const evs = [ev("Kicker", L, 300, `${assText(product)}  ·  ${index} / ${total}`)];
  const hl = wrapLines(assText(headline).toUpperCase(), 14, 5);
  let y = 392;
  evs.push(ev("Head", L, y, hl.join("\\N")));
  y += hl.length * 118 + 44;
  if (last) {
    evs.push(ev("Cta", L, y, wrapLines(assText(cta), 24, 2).join("\\N")));
    y += 2 * 78 + 26;
    evs.push(ev("Url", L, y, assText(dest)));
    if (advice) evs.push(ev("Dim", L, 1420, "Education only. Not financial advice."));
  } else if (body) {
    evs.push(ev("Body", L, y, wrapLines(assText(body), 27, 6).join("\\N")));
  }
  if (!last) evs.push(ev("Dim", L, 1420, "Swipe"));
  return [
    "[Script Info]",
    "ScriptType: v4.00+",
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    "WrapStyle: 2",
    "ScaledBorderAndShadow: yes",
    "",
    "[V4+ Styles]",
    "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    `Style: Kicker,JetBrains Mono,42,${C.pink},&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,3,0,1,0,2,7,0,0,0,1`,
    `Style: Head,Space Grotesk,104,${C.white},&H00FFFFFF,&H00000000,&H78000000,-1,0,0,0,100,100,0,0,1,0,4,7,0,0,0,1`,
    `Style: Body,Space Grotesk,56,${C.gray},&H00FFFFFF,&H00000000,&H78000000,0,0,0,0,100,100,0,0,1,0,3,7,0,0,0,1`,
    `Style: Cta,Space Grotesk,64,${C.gray},&H00FFFFFF,&H00000000,&H78000000,0,0,0,0,100,100,0,0,1,0,3,7,0,0,0,1`,
    `Style: Url,Space Grotesk,74,${C.pink},&H00FFFFFF,&H00000000,&H78000000,-1,0,0,0,100,100,0,0,1,0,3,7,0,0,0,1`,
    `Style: Dim,JetBrains Mono,40,${C.dim},&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,1,0,1,0,2,7,0,0,0,1`,
    "",
    "[Events]",
    "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ...evs,
    "",
  ].join("\n");
}
// source picture in, a 1080 x 1920 JPEG out: fill the frame, dim it so the
// words read on any picture, then set the words
export async function typeset(srcFile, ass, outFile) {
  const { default: ffmpegPath } = await import("ffmpeg-static");
  const { execFileSync } = await import("child_process");
  const assFile = outFile.replace(/\.jpg$/, ".ass");
  fs.writeFileSync(assFile, ass);
  const esc = (s) => s.replace(/\\/g, "/").replace(/:/g, "\\:").replace(/'/g, "");
  const vf = [
    `scale=${W}:${H}:force_original_aspect_ratio=increase`,
    `crop=${W}:${H}`,
    "drawbox=x=0:y=0:w=iw:h=ih:color=black@0.30:t=fill",
    "drawbox=x=0:y=200:w=iw:h=1320:color=black@0.26:t=fill",
    `ass='${esc(assFile)}':fontsdir='${esc(FONTS)}'`,
    "format=yuvj420p",
  ].join(",");
  try {
    execFileSync(ffmpegPath, ["-y", "-i", srcFile, "-vf", vf, "-frames:v", "1", "-q:v", "2", outFile], { timeout: 60000, stdio: ["ignore", "ignore", "pipe"] });
  } catch (e) {
    const tail = String(e.stderr || e.message || e).split("\n").filter(Boolean).slice(-3).join(" | ");
    throw new Error(`slide typesetting failed: ${tail.slice(0, 300)}`);
  } finally {
    try { fs.unlinkSync(assFile); } catch {}
  }
  return outFile;
}

// ---------------------------------------------------------------------------
// the run
// ---------------------------------------------------------------------------
export async function runCarousel({ force = false, reason = "schedule", product = "" } = {}) {
  if (state.running) return { ok: false, error: "a carousel is already rendering" };
  const t = etParts();
  if (!force && state.lastDay === t.day) return { ok: false, error: "today's carousel already shipped" };
  if (!deps.bloomKey) return { ok: false, error: "BLOOM_API_KEY is not set in .env, so no picture can be made" };
  state.running = true;
  save();
  const key = PRODUCTS[product] ? product : productFor(t.day);
  const p = PRODUCTS[key];
  const rec = { at: Date.now(), day: t.day, reason, product: key };
  try {
    // never start a run the Bloom balance cannot finish above the reserve
    const before = await deps.credits().catch(() => null);
    if (before && !before.unlimited && before.balance - SLIDES < deps.reserve) {
      throw new Error(`Bloom holds ${before.balance} credits; six pictures would take it under the ${deps.reserve} credit reserve. Top up Bloom and run it again`);
    }
    const trendsText = await deps.trends().catch(() => null);
    const post = await writeCarousel(key, trendsText);
    fs.mkdirSync(deps.rendersDir, { recursive: true });
    const stamp = `${t.day}-${String(Date.now()).slice(-5)}`;
    const brandId = deps.brands[p.brand] || deps.brands.default;
    const files = [];
    let painted = 0;
    for (let i = 0; i < SLIDES; i++) {
      const s = post.slides[i];
      const out = path.join(deps.rendersDir, `carousel-${stamp}-${i + 1}.jpg`);
      const src = path.join(deps.rendersDir, `carousel-${stamp}-${i + 1}.src`);
      let from = FALLBACK_BG;
      try {
        fs.writeFileSync(src, await bloomImage(s.image, brandId));
        from = src;
        painted++;
      } catch (e) {
        // one picture Bloom would not make must not cost the day's post: that
        // slide goes out on the house backdrop, and the drop says so
        deps.log(`slide ${i + 1} picture failed (${String(e.message || e).slice(0, 140)}), using the house backdrop`);
      }
      const ass = slideAss({ product: p.name, index: i + 1, total: SLIDES, headline: s.headline, body: s.body, cta: p.cta, dest: p.dest, advice: p.advice });
      files.push(await typeset(from, ass, out));
      try { fs.unlinkSync(src); } catch {}
    }
    if (!painted) throw new Error("Bloom made none of the six pictures, so nothing was dropped");
    const caption = `${post.caption}\n\n${post.tags.map((h) => `#${h}`).join(" ")}`;
    const urls = files.map((f) => `${deps.publicUrl}/api/renders/${path.basename(f)}`);
    const after = await deps.credits().catch(() => null);
    Object.assign(rec, {
      urls, painted, tags: post.tags, fromTrends: post.fromTrends, hook: post.slides[0].headline,
      credits: before && after && !before.unlimited ? Math.round((before.balance - after.balance) * 100) / 100 : null,
      balance: after && !after.unlimited ? after.balance : null,
    });
    const note = [
      `${p.name} to ${p.dest}. Six slides at 1080 x 1920, post them in the order shown.`,
      post.trendsUp
        ? `Hashtags: ${post.fromTrends} of ${TAGS} are on today's TikTok trend list, the rest are evergreen tags for this audience.`
        : `Hashtags: the TikTok trend list could not be read today, so all ${TAGS} are evergreen tags for this audience.`,
      painted < SLIDES ? `${SLIDES - painted} slide${SLIDES - painted === 1 ? "" : "s"} went out on the house backdrop because Bloom did not return a picture.` : "",
      rec.balance != null ? `Bloom balance: ${rec.balance} credits.` : "",
    ].filter(Boolean).join("\n");
    if (deps.drop) {
      rec.dropped = await deps.drop({ files, urls, caption, title: `${p.name} CAROUSEL · ${SLIDES} SLIDES`, note }).catch((e) => {
        deps.log(`drop failed: ${e.message || e}`);
        return false;
      });
    }
    rec.ok = true;
    state.lastDay = t.day;
    deps.log(`carousel shipped: ${key}, ${painted}/${SLIDES} pictures, ${post.fromTrends}/${TAGS} trend tags`);
    return { ok: true, ...rec, caption };
  } catch (e) {
    rec.ok = false;
    rec.error = String(e.message || e).slice(0, 300);
    deps.log(`carousel failed: ${rec.error}`);
    // a failed scheduled run is not retried every minute: it waits for tomorrow
    // or for the owner's button, so a bad day cannot drain credits in a loop
    if (reason === "schedule") state.lastDay = t.day;
    return { ok: false, error: rec.error };
  } finally {
    state.running = false;
    state.runs = [...(state.runs || []), rec].slice(-30);
    save();
  }
}
