const test = require("node:test");
const assert = require("node:assert/strict");
const { countPdfPages } = require("../src/modules/jobs/pdfUtils");
const { PDFDocument } = require("pdf-lib");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");

const makePdf = async (pages) => {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) {
    doc.addPage();
  }
  return await doc.save();
};

test("countPdfPages returns page count", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "printsafe-pdf-"));
  const file = path.join(dir, "sample.pdf");
  await fs.writeFile(file, await makePdf(4));

  const count = await countPdfPages(file);
  assert.equal(count, 4);

  await fs.rm(dir, { recursive: true, force: true });
});

test("countPdfPages returns null for invalid file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "printsafe-pdf-"));
  const file = path.join(dir, "bad.pdf");
  await fs.writeFile(file, "not a pdf");

  const count = await countPdfPages(file);
  assert.equal(count, null);

  await fs.rm(dir, { recursive: true, force: true });
});
