// Reads tests/grader-cases.txt into [{id, kind, real, expect:[bool per must-have point], answer}].
// Rows below the "# ---- Real answers" line are answers a player really typed (real: true); they are scored apart
// from the hand-written ones, which were written by the same author as the phrasings and so flatter the grader.
const fs = require("fs");
const path = require("path");
function loadCases(P) {
  const byId = Object.fromEntries(P.cards.map((c) => [c.id, c]));
  let real = false;
  const out = [];
  fs.readFileSync(path.join(__dirname, "grader-cases.txt"), "utf8").split(/\r?\n/).forEach((raw, n) => {
    const l = raw.trim(), where = "grader-cases.txt line " + (n + 1) + ": ";
    if (/^#\s*-+\s*Real answers/i.test(l)) real = true;
    if (!l || l[0] === "#") return;
    const parts = l.split("|");
    if (parts.length < 3) throw new Error(where + "expected <card> | <R, W or P digits> | <answer>, got: " + l);
    const id = parts[0].trim(), tag = parts[1].trim(), answer = parts.slice(2).join("|").trim(), card = byId[id];
    if (!card) throw new Error(where + "unknown card " + id);
    if (!/^(R|W|P [01]+)$/.test(tag)) throw new Error(where + "expected R, W or P followed by 0/1 digits, got: " + tag);
    if (!answer) throw new Error(where + "the answer is empty");
    const k = card.kp.length, kind = tag[0];
    const expect = kind === "R" ? card.kp.map(() => true) : kind === "W" ? card.kp.map(() => false) : tag.slice(1).trim().split("").map((d) => d === "1");
    if (expect.length !== k) throw new Error(where + "card " + id + " has " + k + " must-have points but the case lists " + expect.length);
    if (kind === "P" && expect.every((e) => e)) throw new Error(where + "every digit is 1, so tag it R (the right-answer counts only see R rows)");
    if (kind === "P" && !expect.some((e) => e)) throw new Error(where + "every digit is 0, so tag it W");
    out.push({ id, kind, real, expect, answer, card });
  });
  return out;
}
// Score a grader: fn(case) -> array of booleans (one per must-have point).
// R, W, P count the hand-written cases only. real = every real answer graded exactly as expected;
// realR = the real answers that should earn every point. points covers all cases.
function score(cases, hitsOf) {
  const out = { R: { ok: 0, n: 0 }, W: { ok: 0, n: 0 }, P: { ok: 0, n: 0 }, real: { ok: 0, n: 0 }, realR: { ok: 0, n: 0 }, points: { ok: 0, n: 0 }, wrong: [] };
  cases.forEach((c, i) => {
    const hits = hitsOf(c, i), allOk = hits.every((h, j) => !!h === c.expect[j]);
    const buckets = c.real ? [out.real].concat(c.kind === "R" ? [out.realR] : []) : [out[c.kind]];
    buckets.forEach((b) => { b.n++; if (allOk) b.ok++; });
    if (!allOk) out.wrong.push(c.id + " " + (c.real ? "real " : "") + c.kind + " expected " + c.expect.map(Number).join("") + " got " + hits.map(Number).join(""));
    hits.forEach((h, j) => { out.points.n++; if (!!h === c.expect[j]) out.points.ok++; });
  });
  return out;
}
const line = (s) => "hand-written: right answers fully credited " + s.R.ok + "/" + s.R.n + " · wrong answers given no credit " + s.W.ok + "/" + s.W.n + " · partly right exact " + s.P.ok + "/" + s.P.n +
  " · real answers: graded exactly " + s.real.ok + "/" + s.real.n + ", fully right ones credited " + s.realR.ok + "/" + s.realR.n +
  " · points correct " + Math.round(1000 * s.points.ok / s.points.n) / 10 + "%";
module.exports = { loadCases, score, line };
