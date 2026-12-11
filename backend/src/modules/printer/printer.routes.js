const express = require("express");
const { getShopPrinters } = require("./printer.service");
const { sendSuccess } = require("../../utils/apiResponse");
const { printerRateLimiter } = require("../../middleware/rateLimit.middleware");
const { requireAuth } = require("../../middleware/auth.middleware");

const router = express.Router();
const { printingEnabled, browserPrintingEnabled, windowsHelperEnabled } = require("../../config/printExecution");

router.get("/", requireAuth, printerRateLimiter, async (req, res, next) => {
  try {
    const printers = await getShopPrinters(req.operator.shop_id);
    return sendSuccess(res, 200, "Printers retrieved successfully", {
      printers, printingEnabled, browserPrintingEnabled, windowsHelperEnabled
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
