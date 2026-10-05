const express = require("express");
const { getShopById } = require("./shop.service");
const { sendSuccess } = require("../../utils/apiResponse");
const AppError = require("../../utils/AppError");
const { isValidUuid } = require("../../utils/validators");

const router = express.Router();

const normalizeShop = (shop) => {
  let settings = shop.settings;
  if (typeof settings === "string") {
    try {
      settings = JSON.parse(settings);
    } catch {
      settings = {};
    }
  }
  return Object.assign({}, shop, { settings: settings || {} });
};

// Mounted at /api/shops/by-id → full path: /api/shops/by-id/:shopId/profile
router.get("/:shopId/profile", async (req, res, next) => {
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
      shop: normalizeShop(shop),
    });
  } catch (error) {
    return next(error);
  }
});

module.exports = router;
