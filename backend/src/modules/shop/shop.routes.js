const express = require("express");
const QRCode = require("qrcode");
const { getShopById, getShopBySlug, updateShopProfile, updateShopSettings } = require("./shop.service");
const publicShop = require("./publicShop");
const { printerKey, shopPrinterKeys } = require("../../config/shopPrinterPolicy");
const { createSession } = require("../session/session.service");
const { createCancellationGrant } = require("../session/cancellationGrant");
const { requireAuth, requireShopSlugAccess } = require("../../middleware/auth.middleware");
const env = require("../../config/env");
const logger = require("../../utils/logger");
const AppError = require("../../utils/AppError");
const { sendSuccess } = require("../../utils/apiResponse");
const { sessionRateLimiter, publicReadRateLimiter, qrRateLimiter } = require("../../middleware/rateLimit.middleware");

const router = express.Router();

const buildRedirectUrl = (shopSlug) => {
  const base = (env.publicBackendUrl || "").replace(/\/$/, "");
  return base + "/s/" + shopSlug;
};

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

router.get("/:shopSlug", sessionRateLimiter, async (req, res, next) => {
  try {
    const { shopSlug } = req.params;

    const shop = await getShopBySlug(shopSlug);
    if (!shop) {
      logger.warn({ shopSlug }, "QR Scan rejected: Shop not found");
      return res.redirect(env.frontendUrl + "/error?message=Shop%20not%20found");
    }

    if (!shop.is_active) {
      logger.warn({ shopSlug }, "QR Scan rejected: Shop is inactive");
      return res.redirect(env.frontendUrl + "/error?message=Shop%20is%20currently%20inactive");
    }

    const session = await createSession(shop.id);
    logger.info({ shopSlug, sessionId: session.id }, "QR Scan successful: Created session");

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    return res.redirect(env.frontendUrl.replace(/\/$/, "") + "/session/" + session.id +
      "#cancel=" + createCancellationGrant(session.id));
  } catch (error) {
    logger.error(error, "Error during QR session redirection");
    return res.redirect(env.frontendUrl + "/error?message=Internal%20server%20error");
  }
});

router.get("/:shopSlug/profile", publicReadRateLimiter, async (req, res, next) => {
  try {
    const shop = await getShopBySlug(req.params.shopSlug);
    if (!shop) {
      throw new AppError("Shop not found", 404);
    }
    return sendSuccess(res, 200, "Shop fetched successfully", { shop: publicShop(shop) });
  } catch (error) {
    return next(error);
  }
});

router.get("/:shopSlug/operator-profile", requireAuth, requireShopSlugAccess, async (req, res, next) => {
  try {
    const shop = await getShopById(req.shop.id);
    if (!shop) throw new AppError("Shop not found", 404);
    return sendSuccess(res, 200, "Shop fetched successfully", { shop: normalizeShop(shop) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:shopSlug/profile", requireAuth, requireShopSlugAccess, async (req, res, next) => {
  try {
    const { name, phone, address } = req.body || {};

    if (!name && phone === undefined && address === undefined) {
      throw new AppError("No profile fields provided", 400);
    }

    const shop = await updateShopProfile(req.shop.id, { name, phone, address });
    if (!shop) {
      throw new AppError("Shop not found", 404);
    }

    return sendSuccess(res, 200, "Shop profile updated successfully", { shop: normalizeShop(shop) });
  } catch (error) {
    return next(error);
  }
});

router.patch("/:shopSlug/settings", requireAuth, requireShopSlugAccess, async (req, res, next) => {
  try {
    const { preferredPrinter, completeOnboarding } = req.body || {};

    const settingsPatch = {};
    if (preferredPrinter !== undefined) {
      if (preferredPrinter !== null && typeof preferredPrinter !== "string") {
        throw new AppError("preferredPrinter must be a string or null", 400);
      }
      if (typeof preferredPrinter === "string" && preferredPrinter.length > 255) {
        throw new AppError("preferredPrinter is too long", 400);
      }
      if (typeof preferredPrinter === "string" && !shopPrinterKeys(req.shop.id)?.has(printerKey(preferredPrinter))) {
        throw new AppError("Choose a printer authorized for this shop.", 400);
      }
      settingsPatch.preferredPrinter = preferredPrinter;
    }
    if (completeOnboarding !== undefined) {
      if (completeOnboarding !== true) throw new AppError("Invalid setup completion value.", 400);
      settingsPatch.onboardingPending = false;
    }

    const shop = await updateShopSettings(req.shop.id, settingsPatch);
    if (!shop) {
      throw new AppError("Shop not found", 404);
    }

    return sendSuccess(res, 200, "Shop settings updated successfully", { shop: normalizeShop(shop) });
  } catch (error) {
    return next(error);
  }
});

router.get("/:shopSlug/qr", qrRateLimiter, async (req, res, next) => {
  try {
    const { shopSlug } = req.params;

    const shop = await getShopBySlug(shopSlug);
    if (!shop) {
      return res.status(404).json({ success: false, message: "Shop not found" });
    }

    const qrUrl = buildRedirectUrl(shopSlug);
    const qrBuffer = await QRCode.toBuffer(qrUrl, {
      type: "png",
      width: 300,
      color: { dark: "#0F172A", light: "#FFFFFF" },
    });

    res.setHeader("Content-Type", "image/png");
    return res.send(qrBuffer);
  } catch (error) {
    logger.error(error, "Failed to generate QR Code image");
    return next(error);
  }
});

module.exports = router;
