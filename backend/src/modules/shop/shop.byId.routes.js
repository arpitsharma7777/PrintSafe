const express = require("express");
const { getShopById } = require("./shop.service");
const { sendSuccess } = require("../../utils/apiResponse");
const AppError = require("../../utils/AppError");
const { isValidUuid } = require("../../utils/validators");
const { publicReadRateLimiter } = require("../../middleware/rateLimit.middleware");
const publicShop = require("./publicShop");

const router = express.Router();

// Mounted at /api/shops/by-id → full path: /api/shops/by-id/:shopId/profile
router.get("/:shopId/profile", publicReadRateLimiter, async (req, res, next) => {
  try {
    const { shopId } = req.params;
    if (!isValidUuid(shopId)) {
      throw new AppError("Invalid shop ID format", 400);
    }

    const shop = await getShopById(shopId);
    if (!shop) {
      throw new AppError("Shop not found", 404);
    }

    return sendSuccess(res, 200, "Shop fetched successfully", {
      shop: publicShop(shop),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
