// reports-rules.mjs (draft, not live)
//
// The server's scheduled reports (funnel digest, X engagement, human visits,
// crawler flags, SEO watch) gather their numbers in code first (companyFeed in
// server.mjs) and then pay Sonnet to retype them as a 220 word note. This
// formats the same numbers with no model call: it keeps the feed lines that
// match the report's spec and lays them out as a tight Discord message.
//
// Wiring (see INTEGRATION.md): in server.mjs runJob(), when
// process.env.JOBS_WRITER === "rules", set
//   text = rulesReport(job, data)
// in place of the thinkText(...) call.

// which feed lines each kind of report wants, by the words in its name or spec
const TOPICS = [
  { words: /funnel|signup|paid|revenue|conversion/i, lines: /^(TRAFFIC|REVENUE|NUMBERS|FUNNEL|SIGNUPS?|STRIPE)\b/i },
  { words: /visit|human|bot|traffic/i, lines: /^(TRAFFIC|VISITS?|HUMANS?|BOTS?|NUMBERS)\b/i },
  { words: /crawler|burst|\/p\/|path/i, lines: /^(CRAWL|BOTS?|PATHS?|404|NUMBERS|TRAFFIC)\b/i },
  { words: /\bx\b|engagement|post|tweet/i, lines: /^(X\b|X LAB|X PACING|POSTS?|ENGAGEMENT|NUMBERS)/i },
  { words: /seo|search|page/i, lines: /^(SEO|PAGES?|SEARCH|NUMBERS)\b/i },
  { words: /uptime|site|down/i, lines: /^UPTIME\b/i },
];

function split(feed) {
  // companyFeed joins blocks with newlines; a block is a LABEL: value line
  return String(feed || "")
    .split(/\n+/)
    .map((l) => l.trim())
    .filter(Boolean);
}

export function rulesReport(job, feed) {
  const want = `${job.name || ""} ${job.spec || ""}`;
  const topics = TOPICS.filter((t) => t.words.test(want));
  const lines = split(feed);
  const picked = [];
  for (const l of lines) {
    if (topics.some((t) => t.lines.test(l)) && !picked.includes(l)) picked.push(l);
  }
  // nothing matched the spec: send the headline numbers rather than nothing
  const body = (picked.length ? picked : lines.filter((l) => /^(TRAFFIC|REVENUE|UPTIME)\b/i.test(l))).slice(0, 12);
  if (!body.length) return "";
  const out = body.map((l) => {
    const m = l.match(/^([A-Z][A-Z0-9 /]{1,30}):\s*(.*)$/);
    const text = (m ? `**${m[1]}**: ${m[2]}` : l).replace(/\s*[—–]\s*/g, ", ");
    return `- ${text.slice(0, 300)}`;
  });
  out.push("_Numbers straight from the server's own counters, formatted by script, no model call._");
  return out.join("\n");
}

// self test: node reports-rules.mjs
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split("/").pop())) {
  const feed = [
    "TOKEN SPEND today: $0.00, nothing yet",
    "TRAFFIC: today 12 visits 1 clicks 0 korvus signups; 7d 47 visits 1 clicks 0 signups",
    "UPTIME: Korvus up, Brand up, Crown up",
    "REVENUE: Stripe shows $0 MRR, 0 subscribers, first paying customer is still the goal",
    "SEO WORST PAGES: karasu.html 61; index.html 72",
  ].join("\n");
  console.log(rulesReport({ name: "Daily funnel digest: visits, clicks, signups, paid", spec: "" }, feed));
  console.log("----");
  console.log(rulesReport({ name: "Weekly Korvus SEO watch report", spec: "" }, feed));
}
