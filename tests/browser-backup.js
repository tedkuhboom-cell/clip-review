// Backup and restore regressions, driven in headless Chrome (phone-sized). Part of `npm run smoke`.
// Everything is fake: the backup Edge Function is mocked, the data is made up, and the clock is a test clock so the
// 8-second and 10-minute waits can be skipped. Nothing here talks to Supabase.
//   Restore from a file: junk and damaged files change nothing; older backups still load; a file never switches on
//                        online backup, Claude grading or appeal sharing; a phone's own choices survive.
//   Restore by code:     says it links the phone and asks first; then links it and keeps the other sharing choices.
//   Online backup timing: an edit made during an upload stays waiting; the next try comes when the 10 minutes are up;
//                        rank and settings changes count as edits; a failed upload is tried again.
const http = require("http");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { chromium } = require("playwright-core");

const ROOT = path.join(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const file = path.join(ROOT, decodeURIComponent(req.url.split("?")[0]).replace(/^\/$/, "/index.html"));
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" }); res.end(fs.readFileSync(file));
});

const MIN = 60 * 1000, NOW = Date.now();
const DATA_KEYS = ["apex_profile_v1", "apex_manual_v1", "apex_debrief_v1", "apex_clip_review_v1", "apex_recoil_v1", "apex_clip_draft", "apex_live_v1"];
const SHARING = ["cloudBackup", "aiGrade", "shareAppeals", "sendErrors"];
const CODE_ID = "11111111-2222-4333-8444-555555555555", CODE_KEY = "0123456789abcdef0123456789abcdef", CODE = CODE_ID + "." + CODE_KEY;
const review = { box: 1, s: 1, d: 5, due: "2026-11-21", last: "2026-11-20", learned: "2026-11-20", n: 1 };
const clip = (id) => ({ id, created: 1, date: "2026-11-20", type: "death", map: "", legend: "", label: "made-up clip", situation: [], checks: {} });
const session = (id) => ({ id, date: "2026-11-20T10:00:00.000Z", exec: "some", causes: [], games: [] });

// A phone that is already set up, with a little history of its own.
const phoneData = (profile) => ({
  apex_profile_v1: Object.assign({ setup: true, rank: "Silver I", mains: ["Conduit"], newPerDay: 1 }, profile),
  apex_manual_v1: { reviews: { "3.1": review }, recall: [], snap: {}, appeals: [], bestStreak: 0 },
  apex_debrief_v1: { sessions: [session("s-phone")] },
  apex_clip_review_v1: { clips: [clip("c-phone")] },
  apex_recoil_v1: { guns: ["r99"], reviews: {}, log: [], best: {} },
});
// A backup file from another phone that had every kind of sharing switched on.
const backupFile = (profile) => ({
  app: "clip-review", pack: "apex", version: 2, exported: new Date(NOW).toISOString(),
  profile: Object.assign({ setup: true, rank: "Gold II", mains: ["Ash"], newPerDay: 2, retention: 0.95, cloudBackup: true, aiGrade: true, shareAppeals: true, sendErrors: true,
    customReasons: [{ k: "x_camped", label: "Camped too long", mod: null, added: "2026-11-20" }] }, profile),
  manual: { reviews: { "4.1": review }, recall: [{ ts: 5, d: "2026-11-20", id: "4.1", n: 3, t: 3, g: "got", a: "a made-up answer" }], snap: {}, appeals: [], bestStreak: 2 },
  sessions: [session("s-file")], live: null, clips: [clip("c-file")], draft: { type: null }, recoil: { guns: ["r301"], reviews: {}, log: [], best: {} },
});

let browser, url;
// Opens the app on a pretend phone. `seed` is what is already stored on it (null = a brand-new install).
async function phone(seed) {
  const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, serviceWorkers: "block" });
  const page = await ctx.newPage();
  const ph = { page, ctx, errors: [], saves: [], restores: 0, outside: [], slow: 0, fail: 0, online: null };
  page.on("pageerror", (e) => ph.errors.push(String(e)));
  await page.clock.install({ time: new Date(NOW) });
  if (seed) await page.addInitScript((s) => { if (!localStorage.getItem("apex_profile_v1")) for (const k in s) localStorage.setItem(k, JSON.stringify(s[k])); }, seed);
  await page.route("**/functions/v1/backup", async (route) => {
    const body = JSON.parse(route.request().postData());
    if (body.action === "restore") {
      ph.restores++;
      const ok = ph.online && body.install_id === CODE_ID && body.key === CODE_KEY;
      return route.fulfill({ status: ok ? 200 : 404, contentType: "application/json", body: JSON.stringify(ok ? { data: ph.online, saved: new Date(NOW - 60 * MIN).toISOString() } : { error: "not_found" }) });
    }
    const n = ph.saves.push(body);
    if (ph.slow && n === 1) await new Promise((r) => setTimeout(r, ph.slow));   // real time: the first upload is slow
    if (ph.fail >= n) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "server" }) });
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ saved: new Date().toISOString(), bytes: 1 }) });
  });
  // Anything else that tries to leave the phone is recorded, and must stay empty.
  await page.route("**/functions/v1/grade", (route) => { ph.outside.push("grade"); return route.abort(); });
  await page.route("**/rest/v1/**", (route) => { ph.outside.push(route.request().url()); return route.fulfill({ status: 201, body: "" }); });
  await page.goto(url);
  await page.waitForSelector(seed ? "text=This week" : "text=Welcome to Clip Review");
  return ph;
}
const ls = (ph, k) => ph.page.evaluate((k) => JSON.parse(localStorage.getItem(k)), k);
const stored = (ph) => ph.page.evaluate((keys) => Object.fromEntries(keys.map((k) => [k, JSON.parse(localStorage.getItem(k))])), DATA_KEYS);
const sharing = async (ph) => { const p = await ls(ph, "apex_profile_v1"); return Object.fromEntries(SHARING.map((k) => [k, p[k]])); };
// Jumps the app's clock forward, then gives any request that set off a real moment to arrive.
const ahead = async (ph, ms) => { await ph.page.clock.fastForward(ms); await new Promise((r) => setTimeout(r, 250)); };
async function until(what, fn) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("timed out waiting for: " + what);
}
// Does something and returns the message the app shows for it.
async function toastAfter(ph, act) {
  await ph.page.evaluate(() => { document.getElementById("toast").textContent = ""; });
  await act();
  await until("a message", () => ph.page.evaluate(() => document.getElementById("toast").textContent !== ""));
  return ph.page.evaluate(() => document.getElementById("toast").textContent);
}
// "Restore from file" with the given contents (an object, or raw text).
const restoreFile = (ph, contents) => toastAfter(ph, () => ph.page.setInputFiles("input[type=file]", { name: "backup.json", mimeType: "application/json", buffer: Buffer.from(typeof contents === "string" ? contents : JSON.stringify(contents)) }));
const openSettings = async (ph) => { await ph.page.click("#gear"); await ph.page.waitForSelector("text=Online backup"); };
const backUpNow = (ph) => ph.page.click("button:has-text('Back up now')");
const cloud = (ph) => ls(ph, "apex_cloud");
const done = async (ph) => { assert.deepStrictEqual(ph.errors, [], "no page errors"); assert.deepStrictEqual(ph.outside, [], "nothing else left the phone"); await ph.ctx.close(); };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------------------------------------------------------------- restore from a file
test("file restore: junk, wrong-game and damaged files are refused and change nothing", async () => {
  const ph = await phone(phoneData());
  assert.strictEqual(await restoreFile(ph, { app: "clip-review" }), "Nothing new in that backup.");   // settles what the app stores on its own
  const before = await stored(ph);
  const refused = [
    ["some other app's JSON", { name: "some-package", version: "1.0.0", dependencies: {} }, /isn't a Clip Review backup\. Nothing was changed/],
    ["a list", [1, 2, 3], /isn't a Clip Review backup/],
    ["not JSON", "hello", /isn't a Clip Review backup/],
    ["a backup-shaped file without the app name", { profile: { setup: true }, sessions: [session("s-x")] }, /isn't a Clip Review backup/],
    ["another game's backup", { app: "clip-review", pack: "chess", sessions: [session("s-x")] }, /different game\. Nothing was changed/],
    ["good clips, broken answers", { app: "clip-review", clips: [clip("c-junk")], manual: { recall: "broken" } }, /damaged, so nothing was restored/],
    ["good recoil, broken profile", { app: "clip-review", recoil: { guns: ["r301"] }, profile: { setup: true, customReasons: "broken" } }, /damaged/],
    ["good sessions, broken recoil", { app: "clip-review", sessions: [session("s-junk")], recoil: { guns: [7] } }, /damaged/],
    ["clips is not a list", { app: "clip-review", sessions: [session("s-junk")], clips: { id: "c-junk" } }, /damaged/],
    ["a clip that is just text", { app: "clip-review", clips: [clip("c-junk"), "oops"] }, /damaged/],
    ["a clip with a broken checklist", { app: "clip-review", clips: [Object.assign(clip("c-junk"), { situation: "oops" })] }, /damaged/],
    ["a session with broken games", { app: "clip-review", sessions: [Object.assign(session("s-junk"), { games: "oops" })] }, /damaged/],
    ["a broken card schedule", { app: "clip-review", clips: [clip("c-junk")], manual: { reviews: { "4.1": "oops" } } }, /damaged/],
    ["a broken streak", { app: "clip-review", clips: [clip("c-junk")], manual: { bestStreak: "lots" } }, /damaged/],
    ["a broken live session", { app: "clip-review", clips: [clip("c-junk")], live: { id: "s1" } }, /damaged/],
    ["a broken draft", { app: "clip-review", clips: [clip("c-junk")], draft: "oops" }, /damaged/],
    ["sharing switched on, then broken data", { app: "clip-review", profile: { setup: true, aiGrade: true, cloudBackup: true }, sessions: "oops" }, /damaged/],
  ];
  for (const [name, contents, message] of refused) {
    assert.match(await restoreFile(ph, contents), message, name);
    assert.deepStrictEqual(await stored(ph), before, name + ": what is stored on the phone is unchanged");
  }
  // Nothing was held back in memory either: the next ordinary save writes exactly what was there before.
  assert.strictEqual(await restoreFile(ph, { app: "clip-review" }), "Nothing new in that backup.");
  assert.deepStrictEqual(await stored(ph), before, "a later save doesn't bring in parts of a refused file");
  await ph.page.click("[data-tab=clips]"); await ph.page.click("[data-tab=debrief]");
  await done(ph);
});

test("file restore: a backup from the first version of the app still loads", async () => {
  const ph = await phone(null);
  // The earliest backups had cards, sessions, clips and a draft: no saved answers, appeals, live session or recoil.
  const old = { app: "clip-review", pack: "apex", version: 2, exported: "2026-11-04T12:00:00.000Z", profile: { setup: true, rank: "Gold II", mains: ["Ash"], newPerDay: 2 },
    manual: { reviews: { "4.1": review } }, sessions: [session("s-old")], clips: [clip("c-old")], draft: { type: null } };
  assert.strictEqual(await restoreFile(ph, old), "Restored 1 card, 1 session, 1 clip review.");
  await ph.page.waitForSelector("text=This week");
  const s = await stored(ph);
  assert.strictEqual(s.apex_profile_v1.rank, "Gold II");
  assert.deepStrictEqual(Object.keys(s.apex_manual_v1.reviews), ["4.1"]);
  assert.deepStrictEqual([s.apex_debrief_v1.sessions.length, s.apex_clip_review_v1.clips.length], [1, 1]);
  await done(ph);
});

test("file restore on a new phone: nothing that sends data is switched on, and nothing is uploaded", async () => {
  const ph = await phone(null);
  assert.strictEqual(await restoreFile(ph, backupFile()), "Restored 1 card, 1 session, 1 clip review.");
  await ph.page.waitForSelector("text=This week");
  const p = await ls(ph, "apex_profile_v1");
  assert.deepStrictEqual([p.rank, p.retention, p.customReasons.length], ["Gold II", 0.95, 1], "the rest of the profile comes across");
  assert.deepStrictEqual(await sharing(ph), { cloudBackup: undefined, aiGrade: undefined, shareAppeals: undefined, sendErrors: undefined }, "online backup, Claude grading and appeal sharing stay off; crash reports stay on their default");
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, 0, "no upload without the user turning online backup on");
  await openSettings(ph);
  assert.strictEqual(await ph.page.locator("section:has(h2:text('Online backup')) button[data-k=off]").getAttribute("aria-pressed"), "true");
  assert.strictEqual(await ph.page.locator(".field:has-text('Answer grading') button[data-k=off]").getAttribute("aria-pressed"), "true");
  assert.strictEqual(await ph.page.locator(".field:has-text('Grader appeals') button[aria-pressed=true]").count(), 0, "appeal sharing is still unanswered: asked on the first appeal");
  await done(ph);
});

test("file restore on a new phone: crash reports turned off in the backup stay off", async () => {
  const ph = await phone(null);
  await restoreFile(ph, backupFile({ sendErrors: false }));
  assert.deepStrictEqual(await sharing(ph), { cloudBackup: undefined, aiGrade: undefined, shareAppeals: undefined, sendErrors: false });
  await done(ph);
});

test("file restore on a set-up phone that never chose: still nothing switched on", async () => {
  const ph = await phone(phoneData());
  assert.strictEqual(await restoreFile(ph, backupFile({ sendErrors: false })), "Restored 1 card, 1 session, 1 clip review, 1 custom reason.");
  assert.deepStrictEqual(await sharing(ph), { cloudBackup: undefined, aiGrade: undefined, shareAppeals: undefined, sendErrors: undefined }, "a file doesn't decide for a phone that hasn't");
  const p = await ls(ph, "apex_profile_v1");
  assert.deepStrictEqual([p.rank, p.retention], ["Silver I", 0.95], "the phone keeps its rank and picks up settings it never chose");
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, 0);
  await done(ph);
});

test("file restore on a set-up phone: its own choices win, both ways", async () => {
  const on = await phone(phoneData({ aiGrade: true, shareAppeals: true, sendErrors: true }));
  await restoreFile(on, backupFile({ aiGrade: false, shareAppeals: false, sendErrors: false, cloudBackup: false }));
  assert.deepStrictEqual(await sharing(on), { cloudBackup: undefined, aiGrade: true, shareAppeals: true, sendErrors: true });
  await done(on);
  const off = await phone(phoneData({ aiGrade: false, shareAppeals: false, sendErrors: false, cloudBackup: false }));
  await restoreFile(off, backupFile());
  assert.deepStrictEqual(await sharing(off), { cloudBackup: false, aiGrade: false, shareAppeals: false, sendErrors: false });
  await ahead(off, 30 * MIN);
  assert.strictEqual(off.saves.length, 0);
  await done(off);
});

// ---------------------------------------------------------------- restore by code
test("restore by code on a new phone: explains the link, asks, then links without switching on other sharing", async () => {
  const ph = await phone(null); ph.online = backupFile();
  await ph.page.click("text=Or restore an online backup with a code");
  await ph.page.fill("#setup-code", "not a code");
  assert.match(await toastAfter(ph, () => ph.page.click("button:has-text('Restore from code')")), /doesn't look like a restore code/);
  await ph.page.fill("#setup-code", CODE);
  await ph.page.click("button:has-text('Restore from code')");
  await ph.page.waitForSelector("text=This links this phone to that online backup.");
  const said = await ph.page.locator(".linkask").textContent();
  assert.match(said, /Online backup is switched on here/); assert.match(said, /saved online under that code/); assert.match(said, /Claude grading and appeal sharing are not switched on/);
  assert.strictEqual(ph.restores, 0, "nothing is fetched before the user agrees");
  await ph.page.click(".linkask button:has-text('Cancel')");
  assert.strictEqual(await ph.page.locator("text=This links this phone").count(), 0);
  assert.deepStrictEqual([ph.restores, (await ls(ph, "apex_profile_v1")) || null], [0, null], "cancel leaves the phone untouched");
  await ph.page.click("button:has-text('Restore from code')");
  await ph.page.click("button:has-text('Link and restore')");
  await ph.page.waitForSelector("text=This week");
  assert.deepStrictEqual(await sharing(ph), { cloudBackup: true, aiGrade: undefined, shareAppeals: undefined, sendErrors: undefined }, "linked for online backup; Claude grading and appeal sharing stay off");
  const c = await cloud(ph);
  assert.deepStrictEqual([await ls(ph, "apex_install_id"), c.key, c.dirty], [CODE_ID, CODE_KEY, false], "the phone now backs up under that code and matches the online copy");
  assert.strictEqual((await ls(ph, "apex_debrief_v1")).sessions.length, 1);
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, 0, "nothing to upload until something changes");
  await done(ph);
});

test("restore by code on a set-up phone: keeps its choices, merges, and sends the merged copy to that code", async () => {
  const ph = await phone(phoneData({ aiGrade: false, shareAppeals: true })); ph.online = backupFile({ aiGrade: true, shareAppeals: false, sendErrors: false });
  await openSettings(ph);
  await ph.page.fill("#restore-code", CODE);
  await ph.page.click("section:has(h2:text('Online backup')) button:text-is('Restore')");
  await ph.page.waitForSelector("text=This links this phone to that online backup.");
  await ph.page.click("button:has-text('Link and restore')");
  await ph.page.waitForSelector("text=This week");
  assert.deepStrictEqual(await sharing(ph), { cloudBackup: true, aiGrade: false, shareAppeals: true, sendErrors: undefined });
  assert.deepStrictEqual((await ls(ph, "apex_debrief_v1")).sessions.map((s) => s.id).sort(), ["s-file", "s-phone"]);
  assert.strictEqual((await cloud(ph)).dirty, true, "this phone has more than the online copy, so an upload is waiting");
  await ahead(ph, 30 * MIN);
  await until("the merged upload", async () => ph.saves.length === 1);
  assert.deepStrictEqual([ph.saves[0].install_id, ph.saves[0].key, ph.saves[0].data.sessions.length], [CODE_ID, CODE_KEY, 2]);
  await done(ph);
});

test("restore by code: a damaged online copy is refused and the phone is not linked", async () => {
  const ph = await phone(phoneData()); ph.online = { app: "clip-review", sessions: [session("s-junk")], manual: { recall: "broken" } };
  const before = await stored(ph), idBefore = await ls(ph, "apex_install_id");
  await openSettings(ph);
  await ph.page.fill("#restore-code", CODE);
  await ph.page.click("section:has(h2:text('Online backup')) button:text-is('Restore')");
  await ph.page.click("button:has-text('Link and restore')");
  await until("the refusal", () => ph.page.evaluate(() => /damaged, so nothing was restored/.test(document.getElementById("toast").textContent)));
  assert.deepStrictEqual(await stored(ph), before);
  assert.deepStrictEqual([await ls(ph, "apex_install_id"), await cloud(ph)], [idBefore, null], "no link, no restore code taken over");
  const wrong = await phone(phoneData()); wrong.online = null;
  await openSettings(wrong);
  await wrong.page.fill("#restore-code", CODE);
  await wrong.page.click("section:has(h2:text('Online backup')) button:text-is('Restore')");
  await wrong.page.click("button:has-text('Link and restore')");
  await until("the not-found message", () => wrong.page.evaluate(() => /No backup found for that code/.test(document.getElementById("toast").textContent)));
  assert.strictEqual((await sharing(wrong)).cloudBackup, undefined, "a code with no backup behind it links nothing");
  await done(ph); await done(wrong);
});

// ---------------------------------------------------------------- online backup timing
const backedUp = (extra) => phoneData(Object.assign({ cloudBackup: true }, extra));
const addSession = (ph, id) => restoreFile(ph, { app: "clip-review", sessions: [session(id)] });   // an edit: one more session lands on the phone

test("online backup: an edit made during a slow upload stays waiting and goes up when the 10 minutes are over", async () => {
  const ph = await phone(backedUp()); ph.slow = 1500;
  await openSettings(ph);
  await backUpNow(ph);
  await until("the upload to start", async () => ph.saves.length === 1);
  await addSession(ph, "s-during");                      // lands while the first copy is still on its way
  assert.strictEqual((await cloud(ph)).last, undefined, "the first upload hasn't finished yet");
  await until("the upload to finish", async () => !!(await cloud(ph)).last);
  assert.deepStrictEqual(ph.saves[0].data.sessions.map((s) => s.id), ["s-phone"], "the copy that went up doesn't have the edit");
  assert.strictEqual((await cloud(ph)).dirty, true, "so the edit is still marked as waiting");
  await ahead(ph, 9 * MIN);
  assert.strictEqual(ph.saves.length, 1, "not before the 10 minutes are up");
  await ahead(ph, 1 * MIN + 1000);
  await until("the second upload", async () => ph.saves.length === 2 && (await cloud(ph)).dirty === false);
  assert.deepStrictEqual(ph.saves[1].data.sessions.map((s) => s.id).sort(), ["s-during", "s-phone"], "the edit is in the next copy");
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, 2, "and then it is quiet");
  await done(ph);
});

test("online backup: an edit soon after a backup is sent when the 10-minute wait ends, without another edit", async () => {
  const ph = await phone(backedUp());
  await openSettings(ph);
  await backUpNow(ph);
  await until("the first upload", async () => !!(await cloud(ph)).last);
  await addSession(ph, "s-after");
  await ahead(ph, 30 * 1000);
  assert.deepStrictEqual([ph.saves.length, (await cloud(ph)).dirty], [1, true], "inside the wait: nothing sent, edit waiting");
  await ahead(ph, 9 * MIN);
  assert.strictEqual(ph.saves.length, 1, "9.5 minutes: still waiting");
  await ahead(ph, 1 * MIN);
  await until("the retry", async () => ph.saves.length === 2 && (await cloud(ph)).dirty === false);
  assert.deepStrictEqual(ph.saves[1].data.sessions.map((s) => s.id).sort(), ["s-after", "s-phone"]);
  await done(ph);
});

test("online backup: a change that was still waiting when the app closed goes up after reopening, once the wait is over", async () => {
  const seed = backedUp(); seed.apex_install_id = CODE_ID; seed.apex_cloud = { key: CODE_KEY, last: NOW - 9 * MIN, dirty: true };
  const ph = await phone(seed);
  await ahead(ph, 30 * 1000);
  assert.strictEqual(ph.saves.length, 0, "9.5 minutes since the last backup");
  await ahead(ph, 1 * MIN);
  await until("the upload", async () => ph.saves.length === 1 && (await cloud(ph)).dirty === false);
  await done(ph);
});

test("online backup: changing only your rank or a setting is backed up; tapping the same choice again is not", async () => {
  const seed = backedUp({ sessionCap: 15 }); seed.apex_install_id = CODE_ID; seed.apex_cloud = { key: CODE_KEY, last: NOW - 60 * MIN, dirty: false };
  const ph = await phone(seed);
  // Opening the app saves a little by itself (today's snapshot, the theme it picks). Let that go up first.
  await ahead(ph, 30 * MIN);
  await until("the phone to be fully backed up", async () => (await cloud(ph)).dirty === false);
  const base = ph.saves.length;
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, base, "nothing changed, nothing sent");
  await openSettings(ph);
  await ph.page.selectOption("#set-rank", "Gold II");
  assert.strictEqual((await cloud(ph)).dirty, true, "a rank change counts as an edit");
  await ahead(ph, 9 * 1000);
  await until("the rank upload", async () => ph.saves.length === base + 1 && (await cloud(ph)).dirty === false);
  assert.strictEqual(ph.saves[base].data.profile.rank, "Gold II");
  await ph.page.click(".field:has-text('Cards per session') button[data-k='25']");
  assert.strictEqual((await cloud(ph)).dirty, true, "a settings change counts as an edit");
  await ahead(ph, 10 * MIN + 1000);
  await until("the settings upload", async () => ph.saves.length === base + 2 && (await cloud(ph)).dirty === false);
  assert.strictEqual(ph.saves[base + 1].data.profile.sessionCap, 25);
  await ph.page.click(".field:has-text('Cards per session') button[data-k='25']");
  assert.strictEqual((await cloud(ph)).dirty, false, "the same choice again is not an edit");
  await ahead(ph, 30 * MIN);
  assert.strictEqual(ph.saves.length, base + 2);
  await done(ph);
});

test("online backup: a failed upload is tried again 10 minutes later", async () => {
  const ph = await phone(backedUp()); ph.fail = 1;
  await openSettings(ph);
  assert.match(await toastAfter(ph, () => backUpNow(ph)), /Online backup failed\. It will try again later/);
  assert.strictEqual((await cloud(ph)).dirty, true);
  await ahead(ph, 9 * MIN);
  assert.strictEqual(ph.saves.length, 1);
  await ahead(ph, 1 * MIN + 1000);
  await until("the second try", async () => ph.saves.length === 2 && (await cloud(ph)).dirty === false);
  await done(ph);
});

(async () => {
  await new Promise((r) => server.listen(0, r));
  url = "http://localhost:" + server.address().port + "/";
  browser = await chromium.launch({ channel: "chrome", headless: true });
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log("✔ " + name); }
    catch (e) { failed++; console.log("✖ " + name + "\n" + String(e && e.stack || e).split("\n").slice(0, 12).join("\n")); }
  }
  await browser.close(); server.close();
  console.log(failed ? failed + " of " + tests.length + " backup tests FAILED" : "backup tests passed (" + tests.length + ")");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
