import { describe, expect, it } from "vitest";
import { inAbout, limitReport, limitsNote, limitsPanel, type Attempt } from "../src/autoreply/limits";

const NOW = Date.parse("2026-11-30T16:00:00Z");
const MIN = 60 * 1000;
const at = (minAgo: number) => new Date(NOW - minAgo * MIN).toISOString();
const ok = (minAgo: number, kind = "comment_dm"): Attempt => ({ at: at(minAgo), kind, ok: 1, limited: 0 });
const refused = (minAgo: number, kind = "comment_dm"): Attempt => ({ at: at(minAgo), kind, ok: 0, limited: 1 });

describe("sending limits", () => {
  it("is clear with no refusals, and counts the last hour", () => {
    const r = limitReport([ok(5), ok(30), ok(59), ok(61), ok(60 * 30)], NOW);
    expect(r.state).toBe("clear");
    expect(r.sentLastHour).toBe(3);
    expect(r.ceiling).toBeNull();
    expect(r.clearsAt).toBeNull();
    expect(r.hours).toHaveLength(24);
    expect(r.hours[22].sent).toBe(1); // 61 min ago
    expect(r.hours.reduce((n, h) => n + h.sent, 0)).toBe(4); // 30 h ago is out of the chart
  });

  it("measures the limit as what got through in the hour before Meta started refusing", () => {
    // 40 DMs in the hour before the first refusal (100 min ago), then mixed.
    const before = Array.from({ length: 40 }, (_, i) => ok(101 + i));
    const rows = [...before, ok(200), refused(100), refused(90), ok(80), refused(10, "link_dm"), ok(5)];
    const r = limitReport(rows, NOW);
    expect(r.ceiling).toBe(40);
    expect(r.ceilingAt).toBe(at(100));
    expect(r.state).toBe("limited");
    expect(r.lastBlockedAt).toBe(at(10));
    expect(r.clearsAt).toBe(at(-50)); // an hour after the last refusal
    expect(r.blockedLastHour).toBe(1);
    expect(r.blockedComments).toBe(2);
    expect(r.blockedTaps).toBe(1);
  });

  it("eases off 15 minutes after the last refusal and clears after an hour", () => {
    expect(limitReport([refused(20)], NOW).state).toBe("easing");
    expect(limitReport([refused(61)], NOW).state).toBe("clear");
  });

  it("starts a new episode only after an hour without refusals", () => {
    const rows = [ok(400), refused(300), ok(170), ok(160), refused(150), refused(100)];
    // 300 → 150 is more than an hour apart: the latest episode starts at 150 min ago.
    expect(limitReport(rows, NOW).ceilingAt).toBe(at(150));
    expect(limitReport(rows, NOW).ceiling).toBe(2);
  });

  it("ignores failures that weren't rate limits", () => {
    const r = limitReport([{ at: at(5), kind: "comment_dm", ok: 0, limited: 0 }], NOW);
    expect(r.state).toBe("clear");
    expect(r.blockedLastHour).toBe(0);
  });

  it("says how long is left in plain words", () => {
    expect(inAbout(at(-45), NOW)).toBe("about 45 min");
    expect(inAbout(at(-70), NOW)).toBe("about 1 h 10 min");
    expect(inAbout(at(5), NOW)).toBe("about 1 min");
  });
});

describe("limits panel", () => {
  // The panel words times relative to the real clock, so these rows are too.
  const real = (minAgo: number, isOk: boolean, kind = "comment_dm"): Attempt => ({
    at: new Date(Date.now() - minAgo * MIN).toISOString(),
    kind,
    ok: isOk ? 1 : 0,
    limited: isOk ? 0 : 1,
  });

  it("shows the meter, 24 bars and what was lost", () => {
    const before = Array.from({ length: 40 }, (_, i) => real(101 + i, true));
    const out = limitsPanel(limitReport([...before, real(100, false), real(30, true), real(10, false, "link_dm")])).value;
    expect(out.match(/class="col"/g)).toHaveLength(24);
    expect(out).toContain("of about 40 DMs in the last hour");
    expect(out).toContain("Meta is refusing DMs");
    expect(out).toContain("1 link</b> refused after a button tap");
  });

  it("warns on Past comments only while Meta is refusing", () => {
    const text = (n: ReturnType<typeof limitsNote>) => (typeof n === "string" ? n : n.value);
    expect(text(limitsNote(limitReport([real(1, false)])))).toContain("refusing DMs right now");
    expect(text(limitsNote(limitReport([real(1, true)])))).toBe("");
    expect(text(limitsNote(null))).toBe("");
  });
});
