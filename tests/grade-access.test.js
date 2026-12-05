// The Claude grader is private: only a request carrying the access code is graded.
const test = require("node:test");
const assert = require("node:assert");
const core = import("../supabase/functions/grade/core.mjs");

test("grader access code: only the exact code opens the grader", async () => {
  const { accessOk } = await core;
  const code = "purple-anvil-otter-41";
  assert.strictEqual(await accessOk(code, code), true);
  assert.strictEqual(await accessOk("  " + code + " ", code), true, "spaces around a pasted code are ignored");
  assert.strictEqual(await accessOk("purple-anvil-otter-42", code), false);
  assert.strictEqual(await accessOk("Purple-anvil-otter-41", code), false, "case matters");
  assert.strictEqual(await accessOk("", code), false);
  assert.strictEqual(await accessOk(undefined, code), false);
});

test("grader access code: with no code set, or a short one, nothing is graded", async () => {
  const { accessOk, codeIsSet } = await core;
  assert.strictEqual(codeIsSet(""), false);
  assert.strictEqual(codeIsSet(undefined), false);
  assert.strictEqual(codeIsSet("short1234"), false, "under 12 characters is too easy to guess");
  assert.strictEqual(await accessOk("", ""), false, "no secret set: an empty code doesn't match it");
  assert.strictEqual(await accessOk("short1234", "short1234"), false);
});
