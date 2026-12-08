const { isValidUuid } = require("../utils/validators");

const printerKey = name => name.normalize("NFC").toLowerCase();

function readShopPrinterPolicy(value) {
  let mapping;
  try {
    mapping = JSON.parse(value === undefined ? "{}" : value);
  } catch {
    throw new Error("SHOP_PRINTER_ALLOWLIST must be a JSON object of shop IDs and printer name arrays");
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    throw new Error("SHOP_PRINTER_ALLOWLIST must be a JSON object of shop IDs and printer name arrays");
  }
  const policy = new Map();
  for (const [shopId, printers] of Object.entries(mapping)) {
    const key = shopId.toLowerCase();
    if (!isValidUuid(shopId) || policy.has(key) || !Array.isArray(printers) ||
        printers.some(name => typeof name !== "string" || !name.trim() || name.length > 255 || name.includes("\0"))) {
      throw new Error("SHOP_PRINTER_ALLOWLIST has an invalid shop ID or printer list");
    }
    policy.set(key, new Set(printers.map(printerKey)));
  }
  return policy;
}

const policy = readShopPrinterPolicy(process.env.SHOP_PRINTER_ALLOWLIST);
const shopPrinterKeys = shopId => policy.get(shopId.toLowerCase());

module.exports = { printerKey, readShopPrinterPolicy, shopPrinterKeys };
