const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePageRange } = require("../src/modules/jobs/pdfUtils");
const { isValidUuid, isPdfMimeType, isPositiveInteger } = require("../src/utils/validators");

test("parsePageRange: all/empty returns null (full document)", () => {
  assert.equal(parsePageRange("all", 5), null);
  assert.equal(parsePageRange("", 5), null);
  assert.equal(parsePageRange(undefined, 5), null);
});

test("parsePageRange: single page", () => {
  assert.deepEqual(parsePageRange("3", 5), [3]);
});

test("parsePageRange: range and list", () => {
  assert.deepEqual(parsePageRange("1-3,5", 10), [1, 2, 3, 5]);
});

test("parsePageRange: clamps to page count", () => {
  assert.deepEqual(parsePageRange("1-99", 3), [1, 2, 3]);
});

test("parsePageRange: invalid returns null", () => {
  assert.equal(parsePageRange("0", 5), null);
  assert.equal(parsePageRange("a-b", 5), null);
  assert.equal(parsePageRange("6", 5), null);
  assert.equal(parsePageRange("3-1", 5), null);
});

test("parsePageRange: unknown page count allows large ranges", () => {
  assert.deepEqual(parsePageRange("1-3", null), [1, 2, 3]);
});

test("isValidUuid accepts valid uuids", () => {
  assert.equal(isValidUuid("123e4567-e89b-42d3-a456-426614174000"), true);
});

test("isValidUuid rejects invalid values", () => {
  assert.equal(isValidUuid("not-a-uuid"), false);
  assert.equal(isValidUuid(""), false);
  assert.equal(isValidUuid(undefined), false);
});

test("isPdfMimeType", () => {
  assert.equal(isPdfMimeType("application/pdf"), true);
  assert.equal(isPdfMimeType("image/png"), false);
});

test("isPositiveInteger", () => {
  assert.equal(isPositiveInteger(1), true);
  assert.equal(isPositiveInteger(0), false);
  assert.equal(isPositiveInteger(1.5), false);
});
