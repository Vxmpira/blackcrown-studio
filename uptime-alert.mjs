// uptime-alert.mjs: a site that stops answering becomes an owner ticket.
//
// The uptime watch in server.mjs asks each property every 5 minutes and keeps
// the answers. Until now a failure only showed in the admin panel and in the
// status note, so a site could stay down for a day and a half with nobody
// told. This module reads the same answers and decides two things, with no
// network call and no model call:
//
// - raise: a site failed DOWN_AFTER checks in a row and has no open ticket.
//   The ticket goes through the crew's owner-ticket path, which already sends
//   one card to the boardroom on the healer's next pass and prints the ticket
//   on the Board.
// - close: a site with an open ticket answered UP_AFTER checks in a row.
//
// One ticket per outage, no repeats while it is open. Pure functions, so they
// can be checked under node without starting the server.

export const DOWN_AFTER = 3; // 15 minutes of failed 5 minute checks
export const UP_AFTER = 2; // 10 minutes of good checks before a ticket closes
export const RERAISE_GAP_MS = 6 * 3600 * 1000; // a ticket closed by hand while the site is still down comes back at most this often

const tidy = (s) => String(s || "").trim().replace(/\s+/g, " ");

// The ticket text for a site. It doubles as the ticket's identity, so it must
// stay the same for the whole outage and must differ enough between sites that
// the crew's word matching never folds two outages into one ticket.
export function downText(site) {
  return tidy(`${site.label}${site.role ? `, ${site.role},` : ""} is down.`);
}

// the unbroken run of same-result checks at the end of a site's list
export function tailRun(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const last = list[list.length - 1];
  let n = 0;
  let since = last.t;
  for (let i = list.length - 1; i >= 0 && !!list[i].ok === !!last.ok; i--) {
    n++;
    since = list[i].t;
  }
  return { ok: !!last.ok, n, since, status: last.status || 0 };
}

const etTime = (t) =>
  new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";

function span(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 90) return `${min} minutes`;
  return `${Math.round(min / 6) / 10} hours`;
}

// sites: the watch list. uptime: { key: [{t, ok, ms, status}] }. open: the
// crew's open tickets. raisedAt: { key: ms } of this process's last raise per
// site. Returns what to raise and what to close; the caller does the writing.
export function uptimeTicketMoves(sites, uptime, open, raisedAt = {}, now = Date.now()) {
  const raise = [];
  const close = [];
  for (const site of sites || []) {
    const run = tailRun((uptime || {})[site.key]);
    if (!run) continue;
    const what = downText(site);
    const ticket = (open || []).find((t) => tidy(t.what) === what) || null;
    if (!run.ok && run.n >= DOWN_AFTER && !ticket) {
      if (now - (raisedAt[site.key] || 0) < RERAISE_GAP_MS) continue;
      const how = run.status ? `the last answer was HTTP ${run.status}` : "the connection itself failed or timed out";
      raise.push({
        key: site.key,
        what,
        evidence: tidy(`Failed every 5 minute uptime check since ${etTime(run.since)} (${run.n} in a row); ${how}. Nobody can sign up or log in there. Closes itself when the site is back.`),
      });
    }
    if (run.ok && run.n >= UP_AFTER && ticket) {
      const downFor = ticket.firstAt ? `, about ${span(run.since - ticket.firstAt)} after the ticket was raised` : "";
      close.push({ key: site.key, id: ticket.id, note: tidy(`Answering again since ${etTime(run.since)}${downFor}. Closed by the uptime watch.`) });
    }
  }
  return { raise, close };
}
