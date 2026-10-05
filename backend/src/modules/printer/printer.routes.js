const express = require("express");
const { getAvailablePrinters } = require("./printer.service");
const { sendSuccess } = require("../../utils/apiResponse");
const { printerRateLimiter } = require("../../middleware/rateLimit.middleware");
const { requireAuth } = require("../../middleware/auth.middleware");

const router = express.Router();

router.get("/", requireAuth, printerRateLimiter, async (req, res, next) => {
  try {
    const printers = await getAvailablePrinters();
    return sendSuccess(res, 200, "Printers retrieved successfully", {
      printers
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
