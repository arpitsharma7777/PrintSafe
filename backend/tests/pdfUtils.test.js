const test = require("node:test");
const assert = require("node:assert/strict");
const { parsePageRange, resolvePageNumbers } = require("../src/modules/jobs/pdfUtils");
const { isValidUuid, isPdfMimeType, isPositiveInteger } = require("../src/utils/validators");

const select = (input, pageCount) => resolvePageNumbers(parsePageRange(input).intervals, pageCount);
const rangeError = { statusCode: 400, message: /^pageRange/ };

test("only the explicit all token selects the entire document", () => {
  assert.deepEqual(parsePageRange("all"), { kind: "all" });
  for (const input of [undefined, null, "", " ", "All", " all ", false, 1, [1]]) {
    assert.throws(() => parsePageRange(input), rangeError);
  }
});

test("selects one-based pages, inclusive ranges, and spaced combinations", () => {
  assert.deepEqual(select("3", 5), [3]);
  assert.deepEqual(select("2-4", 5), [2, 3, 4]);
  assert.deepEqual(select(" 1 - 3 ,  5 ", 5), [1, 2, 3, 5]);
});

test("deduplicates overlapping and repeated pages in document order", () => {
  assert.deepEqual(select("5,3-4,1-3,5,1", 5), [1, 2, 3, 4, 5]);
});

test("rejects malformed, reversed, and unsafe segments", () => {
  for (const input of ["a-b", "1-2-3", "1,,2", ",1", "1,", "1.0", "1e0", "0x2",
    "1-all", "all,1", "0", "-1", "0-1", "3-1", "9007199254740992"]) {
    assert.throws(() => parsePageRange(input), rangeError);
  }
});

test("rejects out-of-bounds endpoints before expanding any interval", () => {
  for (const input of ["6", "1-6", "2,6", "1-9007199254740991"]) {
    assert.throws(() => select(input, 5), rangeError);
  }
  assert.throws(() => select("1", 0), rangeError);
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
