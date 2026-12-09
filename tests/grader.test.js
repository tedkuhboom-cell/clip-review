// node --test tests/      Keyword grader, scheduler and content pack checks. No dependencies.
const test = require("node:test");
const assert = require("node:assert");
const { loadGrader, loadScheduler } = require("./engine.js");
const { readPack, formatPack, PACK_FILE } = require("../tools/pack-io.js");
const { loadCases, score, line } = require("./cases.js");
const fs = require("fs");
const G = loadGrader(), P = readPack(PACK_FILE);
const toks = (s) => G.gnorm(s).split(" ").filter(Boolean);
// What the keyword grader scored on the real answers on the date below. A floor, not a target: see the test.
const REAL_FLOOR_DATE = "2026-12-08", REAL_EXACT_FLOOR = 8, REAL_RIGHT_FLOOR = 5; // 8 of 21 and 5 of 14

test("every key point's own wording matches its accepted phrasings", () => {
  P.cards.forEach((c) => (c.kp || []).concat(c.dp || []).forEach((k) =>
    assert.ok(k[1].some((a) => G.altHit(a, toks(k[0]))), c.id + ": " + k[0])));
});

test("each card's model answer grades Got it", () => {
  P.cards.forEach((c) => assert.strictEqual(G.gradeAnswer(c.kp.map((k) => k[0]).join(". "), c.kp).grade, "got", c.id));
});

test("typos and near-words: a one-letter typo counts on long words, look-alike short words do not", () => {
  assert.ok(G.altHit("disengage", toks("we should disengege now")));
  assert.ok(!G.altHit("sight", toks("take the fight on the right")));
  assert.ok(!G.altHit("flight", toks("a fair fight")));
});

test("words of a phrasing must be close together", () => {
  assert.ok(G.altHit("back off", toks("i would back off and heal")));
  assert.ok(!G.altHit("back off", toks("get back to the team and then later on when the fight is done and everything is calm turn the music off")));
});

test("empty and one-word answers are a miss", () => {
  assert.strictEqual(G.gradeAnswer("", P.cards[0].kp).grade, "miss");
  assert.strictEqual(G.gradeAnswer("cover", P.cards[0].kp).grade, "miss");
});

test("test answers: right answers in other words are credited (floor, raise it as the grader improves)", () => {
  const s = score(loadCases(P), (c) => G.gradeAnswer(c.answer, c.card.kp).hits);
  console.log("  keyword grader on tests/grader-cases.txt: " + line(s));
  assert.ok(s.R.ok / s.R.n >= 0.9, "hand-written right answers fully credited fell below 90%: " + line(s));
  assert.ok(s.points.ok / s.points.n >= 0.8, "point accuracy fell below 80%: " + line(s));
  // Real answers (below the "Real answers" line in the file) are counted apart from the hand-written ones. Their
  // floors are the score on REAL_FLOOR_DATE: most of the misses wait for the Claude grader. Raise them as it improves.
  assert.ok(s.real.n >= 21, "the real answers are missing from tests/grader-cases.txt");
  assert.ok(s.real.ok >= REAL_EXACT_FLOOR, "real answers graded exactly fell below " + REAL_EXACT_FLOOR + " (the " + REAL_FLOOR_DATE + " score): " + line(s) + "\n" + s.wrong.filter((w) => / real /.test(w)).join("\n"));
  assert.ok(s.realR.ok >= REAL_RIGHT_FLOOR, "fully right real answers credited fell below " + REAL_RIGHT_FLOOR + " (the " + REAL_FLOOR_DATE + " score): " + line(s));
});

// Reads a false-credit file into [{id, pt, answer, hit}]. Every row is checked, so a mistyped row says what is wrong
// with the row instead of looking like a grader bug.
function falseCreditRows(file) {
  const byId = Object.fromEntries(P.cards.map((c) => [c.id, c])), out = [];
  fs.readFileSync(require("path").join(__dirname, file), "utf8").split(/\r?\n/).forEach((raw, n) => {
    const l = raw.trim(), where = file + " line " + (n + 1) + ": ";
    if (!l || l[0] === "#") return;
    const p = l.split("|");
    assert.ok(p.length >= 3, where + "expected <card> | <point> | <answer>, got: " + l);
    const id = p[0].trim(), pt = p[1].trim(), answer = p.slice(2).join("|").trim(), card = byId[id];
    assert.ok(card, where + "unknown card " + id);
    assert.ok(/^[kd]\d+$/.test(pt), where + "the point must look like k0 or d1, got: " + pt);
    assert.ok(answer, where + "the answer is empty");
    const list = (pt[0] === "k" ? card.kp : card.dp) || [], i = +pt.slice(1);
    assert.ok(i < list.length, where + "card " + id + " has no point " + pt + " (it has " + list.length + (pt[0] === "k" ? " must-have" : " bonus") + " points, numbered from 0)");
    const hit = pt[0] === "k" ? G.gradeAnswer(answer, card.kp).hits[i] : G.depthHits(answer, card.dp)[i];
    assert.strictEqual(typeof hit, "boolean", where + "the grader returned no result for " + id + " " + pt);
    out.push({ id, pt, answer, hit });
  });
  return out;
}

test("wrong answers that reuse a real answer's words don't earn its point (tests/false-credit-cases.txt)", () => {
  const rows = falseCreditRows("false-credit-cases.txt");
  assert.ok(rows.length >= 57, "rows are missing from tests/false-credit-cases.txt");
  rows.forEach((r) => assert.ok(r.hit === false, r.id + " " + r.pt + " should not count for: " + r.answer));
});

test("known wrong answers that still earn a point are kept on file (tests/false-credit-known.txt)", () => {
  const rows = falseCreditRows("false-credit-known.txt"), still = rows.filter((r) => r.hit);
  console.log("  known false credits still earning their point: " + still.length + "/" + rows.length);
  rows.filter((r) => !r.hit).forEach((r) => console.log("  no longer credited, move to false-credit-cases.txt: " + r.id + " " + r.pt + " | " + r.answer));
  assert.ok(rows.length >= 15, "rows are missing from tests/false-credit-known.txt");
});

test("scheduler: a miss comes back tomorrow, Shaky within 3 days, better grades space further out", () => {
  const F = loadScheduler(0.9), t = "2026-11-01";
  let rev = F.schedule(null, "got", t, false);
  for (let i = 0; i < 2; i++) rev = F.schedule(rev, "got", rev.due, false);
  const day = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
  const miss = F.schedule(rev, "miss", rev.due, false), shaky = F.schedule(rev, "shaky", rev.due, false);
  const got = F.schedule(rev, "got", rev.due, false), full = F.schedule(rev, "got", rev.due, true);
  assert.strictEqual(day(rev.due, miss.due), 1);
  assert.ok(day(rev.due, shaky.due) <= 3);
  assert.ok(day(rev.due, got.due) > 3);
  assert.ok(day(rev.due, full.due) > day(rev.due, got.due));
  assert.ok(day(rev.due, got.due) <= 365, "gaps are capped at a year");
  assert.ok(shaky.s <= rev.s, "Shaky must not raise memory strength");
});

test("content pack: ids are unique and every reference points at a real card", () => {
  const ids = P.cards.map((c) => c.id), set = new Set(ids);
  assert.strictEqual(set.size, ids.length, "duplicate card id");
  P.cards.forEach((c) => {
    assert.ok(c.title && c.concept && c.recall && c.drill, c.id + " is missing a field");
    assert.ok(Array.isArray(c.kp) && c.kp.length >= 1, c.id + " has no must-have points");
    c.kp.concat(c.dp || []).forEach((k) => assert.ok(typeof k[0] === "string" && Array.isArray(k[1]) && k[1].length, c.id + " has a malformed point"));
  });
  (P.newOrder || []).forEach((id) => assert.ok(set.has(id), "newOrder lists unknown card " + id));
  (P.themes || []).forEach((t) => t.cards.forEach((id) => assert.ok(set.has(id), "theme " + t.id + " lists unknown card " + id)));
});

test("content pack file is in the readable layout (run: node tools/pack-io.js)", () => {
  assert.strictEqual(fs.readFileSync(PACK_FILE, "utf8").replace(/\r\n/g, "\n"), formatPack(P));
});

test("the Claude grader has an up-to-date copy of the cards (run: node tools/build-grade-cards.js)", () => {
  const { build, OUT } = require("../tools/build-grade-cards.js");
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(OUT, "utf8")), JSON.parse(build()));
});
