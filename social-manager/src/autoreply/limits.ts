/**
 * Sending limits, from our own activity log.
 *
 * Meta doesn't publish the throttle it applies to Instagram DMs, and its usage
 * headers don't cover it (x-business-use-case-usage stayed at 1% while DMs
 * were being refused). So everything here is observed, not quoted:
 * - "Limit" is the most DMs that got through in the hour before Meta started
 *   refusing them, over the last 2 days.
 * - "Clears" is an estimate: an hour after the last refused DM. The refusals
 *   came and went over about an hour, with some DMs still getting through.
 */
import { ago, html } from "../admin/html";

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
/** How far back to look. A block that started before this is seen as starting at the window's edge. */
export const LOOKBACK_MS = 48 * HOUR;
/** A refusal this recent means Meta is refusing right now; older (within the hour) means it is easing off. */
const ACTIVE_MS = 15 * MIN;

export interface Attempt {
  at: string;
  kind: string;
  ok: number;
  limited: number;
}

export interface LimitReport {
  state: "clear" | "limited" | "easing";
  sentLastHour: number;
  blockedLastHour: number;
  /** The most DMs that got through in the hour before Meta started refusing; null if it hasn't lately. */
  ceiling: number | null;
  ceilingAt: string | null;
  lastBlockedAt: string | null;
  /** Estimate: an hour after the last refusal. Null when clear. */
  clearsAt: string | null;
  /** Refused in the last 24 hours, by what was lost. */
  blockedComments: number;
  blockedTaps: number;
  /** The last 24 hours, one entry per hour, oldest first; the last entry is the past 60 minutes. */
  hours: { sent: number; blocked: number }[];
}

export function limitReport(rows: Attempt[], now = Date.now()): LimitReport {
  const hours = Array.from({ length: 24 }, () => ({ sent: 0, blocked: 0 }));
  let blockedComments = 0;
  let blockedTaps = 0;
  let lastBlocked = -Infinity;
  const episodeStarts: number[] = [];

  const sorted = rows
    .map((r) => ({ ...r, t: Date.parse(r.at) }))
    .filter((r) => !Number.isNaN(r.t) && r.t <= now)
    .sort((a, b) => a.t - b.t);

  for (const r of sorted) {
    const age = now - r.t;
    if (r.limited) {
      // A refusal more than an hour after the previous one starts a new episode.
      if (r.t - lastBlocked > HOUR) episodeStarts.push(r.t);
      lastBlocked = r.t;
    }
    if (age >= 24 * HOUR) continue;
    const bucket = hours[23 - Math.floor(age / HOUR)];
    if (r.ok) bucket.sent++;
    else if (r.limited) {
      bucket.blocked++;
      if (r.kind === "comment_dm") blockedComments++;
      if (r.kind === "link_dm") blockedTaps++;
    }
  }

  // The most that got through before any refusal episode: a burst that starts
  // soon after an earlier one has had little room, and would read as a limit of 0.
  let ceiling: number | null = null;
  let ceilingAt: number | null = null;
  for (const start of episodeStarts) {
    const n = sorted.filter((r) => r.ok && r.t < start && r.t >= start - HOUR).length;
    if (ceiling === null || n > ceiling) [ceiling, ceilingAt] = [n, start];
  }
  if (ceiling === 0) ceiling = ceilingAt = null;
  const sinceBlock = now - lastBlocked;
  const state = sinceBlock <= ACTIVE_MS ? "limited" : sinceBlock <= HOUR ? "easing" : "clear";

  return {
    state,
    sentLastHour: hours[23].sent,
    blockedLastHour: hours[23].blocked,
    ceiling,
    ceilingAt: ceilingAt === null ? null : new Date(ceilingAt).toISOString(),
    lastBlockedAt: Number.isFinite(lastBlocked) ? new Date(lastBlocked).toISOString() : null,
    clearsAt: state === "clear" ? null : new Date(lastBlocked + HOUR).toISOString(),
    blockedComments,
    blockedTaps,
    hours,
  };
}

/** "about 45 min", "1 h 10 min". */
export function inAbout(iso: string, now = Date.now()): string {
  const m = Math.max(1, Math.round((Date.parse(iso) - now) / MIN));
  return m < 60 ? `about ${m} min` : `about ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function stateLine(r: LimitReport) {
  if (r.state === "clear")
    return html`<span class="chip"><span class="dot dot-on"></span>Sending normally</span>`;
  return html`<span class="chip"><span class="dot ${r.state === "limited" ? "dot-bad" : "dot-warn"}"></span>${r.state === "limited" ? "Meta is refusing DMs" : "Easing off"}</span>`;
}

function stateText(r: LimitReport) {
  if (r.state === "clear")
    return r.lastBlockedAt
      ? `Meta last refused a DM ${ago(r.lastBlockedAt)}.`
      : "Meta hasn't refused a DM in the last 2 days.";
  return `Last refused ${ago(r.lastBlockedAt)}. Should clear in ${inAbout(r.clearsAt!)} if nothing else is refused; every refused DM pushes that back.`;
}

/** The whole picture, for the account page. */
export function limitsPanel(r: LimitReport) {
  const pct = r.ceiling ? Math.min(100, Math.round((r.sentLastHour / r.ceiling) * 100)) : 0;
  const level = pct >= 100 ? "over" : pct >= 75 ? "warn" : "";
  const max = Math.max(1, ...r.hours.map((h) => h.sent + h.blocked));

  const meter = r.ceiling
    ? html`<div>
    <div class="meter-label"><span><b>${r.sentLastHour}</b> of about ${r.ceiling} DMs in the last hour</span><span>${pct}%</span></div>
    <div class="meter ${level}" role="img" aria-label="${r.sentLastHour} of about ${r.ceiling} DMs"><span style="width:${pct}%"></span></div>
    <p class="hint">Meta started refusing after ${plural(r.ceiling, "DM")} in an hour, ${ago(r.ceilingAt)}. It doesn't publish the limit, so this is what we saw, not a promise.</p>
  </div>`
    : html`<p class="hint">${plural(r.sentLastHour, "DM")} sent in the last hour. No refusals yet, so there's no limit to measure against.</p>`;

  const bars = html`<div>
    <div class="bars" role="img" aria-label="DMs sent and refused per hour, last 24 hours">${r.hours.map((h, i) => {
      const hAgo = 23 - i;
      const label = `${hAgo === 0 ? "Last hour" : `${hAgo}–${hAgo + 1} h ago`}: ${h.sent} sent, ${h.blocked} refused`;
      return html`<div class="col" title="${label}">
      <span class="seg sent" style="height:${(h.sent / max) * 100}%"></span><span class="seg blocked" style="height:${(h.blocked / max) * 100}%"></span></div>`;
    })}</div>
    <div class="axis"><span>24 h ago</span><span>12 h ago</span><span>Now</span></div>
    <div class="legend"><span><i class="key sent"></i>Sent</span><span><i class="key blocked"></i>Refused by Meta</span><span class="faint">Tallest bar: ${max}</span></div>
  </div>`;

  const lost = [
    r.blockedComments &&
      html`<li><b>${plural(r.blockedComments, "comment DM")}</b> refused. They wait in each auto-reply's <i>Past comments</i>; send them once this clears.</li>`,
    r.blockedTaps &&
      html`<li><b>${plural(r.blockedTaps, "link")}</b> refused after a button tap. Those people still have the button: tapping it again sends the link.</li>`,
  ].filter(Boolean);

  return html`<div class="panel flat limits">
  <div class="limits-top">
    <div class="limits-state">${stateLine(r)}<p class="muted">${stateText(r)}</p></div>
    <div class="figures">
      <div class="figure"><b>${r.sentLastHour}</b><span>sent, last hour</span></div>
      <div class="figure"><b>${r.blockedLastHour}</b><span>refused, last hour</span></div>
      ${r.clearsAt ? html`<div class="figure"><b>${inAbout(r.clearsAt).replace("about ", "~")}</b><span>until it should clear</span></div>` : ""}
    </div>
  </div>
  ${meter}
  ${bars}
  ${lost.length ? html`<div class="limits-lost"><span class="small faint">Last 24 hours</span><ul>${lost}</ul></div>` : ""}
</div>`;
}

/** One line for the Past comments page, only while Meta is refusing. */
export function limitsNote(r: LimitReport | null) {
  if (!r || r.state === "clear") return "";
  return html`<div class="alert"><b>${r.state === "limited" ? "Meta is refusing DMs right now." : "Meta was refusing DMs until recently."}</b>
  Sending now will probably fail and push the wait back. Should clear in ${inAbout(r.clearsAt!)}.</div>`;
}
