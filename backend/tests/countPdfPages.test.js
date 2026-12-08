const test = require("node:test");
const assert = require("node:assert/strict");
const { inspectPdf, MAX_PDF_BYTES } = require("../src/modules/jobs/pdfProcessing");
const { PDFDocument } = require("pdf-lib");
const fs = require("fs/promises");
const path = require("path");
const { withTempDirectory } = require("./integration/fixtures");

const makePdf = async (pages) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    doc.addPage([100 + i, 300]);
  }
  return await doc.save();
};

test("bounded PDF worker counts pages and extracts a valid subset", () => withTempDirectory(async dir => {
  const file = path.join(dir, "sample.pdf");
  await fs.writeFile(file, await makePdf(4));

  const { pageCount, extract } = await inspectPdf(file, [{ start: 2, end: 3 }]);
  assert.equal(pageCount, 4);
  const document = await PDFDocument.load(extract);
  assert.deepEqual(document.getPages().map(page => page.getWidth()), [101, 102]);
  assert.deepEqual(await inspectPdf(file, [{ start: 4, end: 5 }]), { pageCount: 4 });
}));

test("bounded PDF worker rejects unreadable input and byte and page overruns", () => withTempDirectory(async dir => {
  const file = path.join(dir, "invalid.pdf");
  await fs.writeFile(file, "%PDF-1.7\nsynthetic truncated fixture");
  await assert.rejects(inspectPdf(file), { statusCode: 400 });
  await fs.writeFile(file, await makePdf(501));
  await assert.rejects(inspectPdf(file), { statusCode: 400 });
  await fs.truncate(file, MAX_PDF_BYTES + 1);
  await assert.rejects(inspectPdf(file), { statusCode: 400 });
  await assert.rejects(inspectPdf(path.join(dir, "missing.pdf")), { statusCode: 410 });
}));

test("PDF workers reject excess concurrency and release completed capacity", () => withTempDirectory(async dir => {
  const file = path.join(dir, "bounded.pdf");
  await fs.writeFile(file, await makePdf(1));
  const admitted = Promise.all([inspectPdf(file), inspectPdf(file)]);
  await assert.rejects(inspectPdf(file), { statusCode: 503 });
  assert.deepEqual(await admitted, [{ pageCount: 1 }, { pageCount: 1 }]);
  assert.deepEqual(await inspectPdf(file), { pageCount: 1 });
}));
