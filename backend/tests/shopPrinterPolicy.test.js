const assert = require("node:assert/strict");
const test = require("node:test");
const { loadFakePrinter } = require("./integration/fixtures");

test("inventory is limited to explicit shop assignments", async () => {
  const shop = "9cc0f720-6868-497c-82d4-bbe7f108b4af";
  const other = "ad050a64-9f91-46a0-9574-2003aaf0201d";
  process.env.SHOP_PRINTER_ALLOWLIST = JSON.stringify({ [shop.toUpperCase()]: ["PRINTSAFE test printer"] });
  const { service, name, calls } = loadFakePrinter();
  assert.deepEqual(await service.getShopPrinters(shop), [{ name, status: "DEFAULT" }]);
  assert.deepEqual(await service.getShopPrinters(other), []);
  assert.deepEqual(calls, []);

  const { readShopPrinterPolicy } = require("../src/config/shopPrinterPolicy");
  assert.equal(readShopPrinterPolicy(undefined).size, 0);
  for (const config of ["malformed", '["fixture"]', '{"unknown":["fixture"]}', JSON.stringify({ [shop]: [null] })]) {
    assert.throws(() => readShopPrinterPolicy(config), /SHOP_PRINTER_ALLOWLIST/);
  }
});
