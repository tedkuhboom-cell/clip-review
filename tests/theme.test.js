// node --test tests/      How the theme is picked: each game and clip counts once per theme.
const test = require("node:test");
const assert = require("node:assert");
const { loadTheme } = require("./engine.js");

const THEMES = [
  { id: "team", name: "Team", reasons: ["alone"], checks: ["calls", "ping", "sync", "plancall"], cards: ["5.4"] },
  { id: "drop", name: "Drop", reasons: ["drop"], checks: ["dropplan"], cards: ["1.12"] },
  { id: "peek", name: "Peek", reasons: ["gunfight"], checks: ["peek"], cards: ["3.1"] },
];
const DAY = "2026-11-20", SINCE = "2026-11-01";
const session = (id, games) => ({ id, date: DAY + "T20:00:00.000Z", games });
const game = (end, miss) => ({ end, miss: miss || [] });
const clip = (cause, missed, extra) => Object.assign({ id: "c" + Math.random(), date: DAY, cause, checks: Object.fromEntries(missed.map((k) => [k, "n"])) }, extra || {});
const scores = (state) => {
  const T = loadTheme(THEMES, Object.assign({ sessions: [], clips: [], recall: [], appeals: [] }, state));
  return Object.fromEntries(T.leakScores(SINCE).map((x) => [x.id, x]));
};

test("a clip that missed four checks of one theme counts once for that theme, not four times", () => {
  const s = scores({ clips: [clip("gunfight", ["calls", "ping", "sync", "plancall"])] });
  assert.strictEqual(s.team.n, 1);
  assert.strictEqual(s.team.checks, 1);
  assert.strictEqual(s.peek.n, 2, "the theme that ended the clip gets 2");
});

test("the theme that ended a clip or game is not counted again for its own missed checks", () => {
  assert.strictEqual(scores({ clips: [clip("gunfight", ["peek"])] }).peek.n, 2);
  assert.strictEqual(scores({ sessions: [session("s1", [game("drop", ["dropplan"])])] }).drop.n, 1);
});

test("a checked item that was done (y) or skipped adds nothing", () => {
  const c = clip("gunfight", []); c.checks = { calls: "y", ping: "na" };
  assert.strictEqual(scores({ clips: [c] }).team.n, 0);
});

test("ten games lost to a theme outrank a long checklist missed in three clips", () => {
  const s = scores({
    sessions: [session("s1", Array.from({ length: 10 }, () => game("drop")))],
    clips: [1, 2, 3].map(() => clip("gunfight", ["calls", "ping", "sync", "plancall"])),
  });
  assert.strictEqual(s.drop.n, 10);
  assert.strictEqual(s.team.n, 3);
  assert.ok(s.drop.n > s.team.n);
});

test("a game reviewed as a clip is counted by its clip only", () => {
  const s = scores({
    sessions: [session("s1", [game("drop"), game("drop")])],
    clips: [clip("drop", [], { fromGame: { sid: "s1", i: 0 } })],
  });
  assert.strictEqual(s.drop.deaths, 1, "the reviewed game is not also counted as a game");
  assert.strictEqual(s.drop.clips, 1);
  assert.strictEqual(s.drop.n, 3);
});

test("an older session saved without its games still counts its causes", () => {
  const s = scores({ sessions: [{ id: "old", date: DAY + "T20:00:00.000Z", causes: ["drop", "gunfight"] }] });
  assert.strictEqual(s.drop.n, 1);
  assert.strictEqual(s.peek.n, 1);
});

test("an answer moved up to Got it by an appeal is not counted as a miss", () => {
  const ans = (extra) => Object.assign({ ts: 1, d: DAY, id: "5.4", g: "shaky", ap: false }, extra);
  assert.strictEqual(scores({ recall: [ans()] }).team.n, 0.25, "a Shaky answer counts a quarter");
  assert.strictEqual(scores({ recall: [ans({ ap: true, u: true })] }).team.n, 0, "new answers carry the upgrade in u");
  assert.strictEqual(scores({ recall: [ans({ g: "miss", ap: true, u: true })] }).team.n, 0.25, "Missed moved up to Shaky still counts as Shaky");
  assert.strictEqual(scores({ recall: [ans({ ap: true, u: false })] }).team.n, 0.25, "an appeal for a go-deeper point doesn't change the grade");
  const saved = [{ ts: 2, d: DAY, id: "5.4", from: "shaky", to: "got" }];
  assert.strictEqual(scores({ recall: [ans({ ap: true })], appeals: saved }).team.n, 0, "older answers are matched to the saved appeal");
  assert.strictEqual(scores({ recall: [ans({ ap: true })], appeals: [] }).team.n, 0.25, "with no saved appeal the grader's grade stands");
  assert.strictEqual(scores({ recall: [ans({ ap: true })], appeals: [{ ts: 2, d: DAY, id: "5.4", from: "shaky", to: "shaky" }] }).team.n, 0.25);
});

test("the reason shown for a theme says clips and games, not single checks", () => {
  const T = loadTheme(THEMES, { sessions: [], clips: [], recall: [], appeals: [] });
  assert.strictEqual(T.leakWhy({ deaths: 2, clips: 1, checks: 3, cards: 0 }), "2 games lost to it · 1 clip ended by it · a check missed in 3 other clips or games");
});
