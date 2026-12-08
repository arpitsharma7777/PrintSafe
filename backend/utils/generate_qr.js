require("dotenv").config();
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");
const pool = require("../src/config/db");
const logger = require("../src/utils/logger");
const env = require("../src/config/env");

const generateQrCode = async () => {
  try {
    logger.info("Initializing offline QR Code generation...");

    const shopSlug = process.argv[2] || "abc-digital-prints";

    const shopResult = await pool.query(
      "SELECT name, slug FROM shops WHERE slug = $1 LIMIT 1;",
      [shopSlug]
    );
    if (shopResult.rows.length === 0) {
      throw new Error("Shop '" + shopSlug + "' not found in database. Run db:seed first.");
    }
    const shop = shopResult.rows[0];

    const publicBase = (env.publicBackendUrl || ("http://localhost:" + env.port)).replace(/\/$/, "");
    const redirectUrl = publicBase + "/s/" + shop.slug;

    const outputPath = path.join(__dirname, "..", "..", shop.slug + "-qr.png");

    logger.info({ redirectUrl, outputPath }, "Generating QR code file...");
    await QRCode.toFile(outputPath, redirectUrl, {
      width: 300,
      color: {
        dark: "#0F172A",
        light: "#FFFFFF",
      },
    });

    logger.info("QR code generated for '" + shop.name + "' and saved to: " + path.resolve(outputPath));
  } catch (err) {
    logger.error(err, "Failed to generate QR Code");
    process.exit(1);
  } finally {
    await pool.end();
  }
};

generateQrCode();
