const shopRepository = require("./shop.repository");
const logger = require("../../utils/logger");

const getShopBySlug = async (slug) => {
  logger.info({ slug }, "Fetching shop by slug");
  return await shopRepository.findShopBySlug(slug);
};

const getShopById = async (id) => {
  logger.info({ id }, "Fetching shop by ID");
  return await shopRepository.findShopById(id);
};

const createShop = async (shopData) => {
  logger.info({ name: shopData.name, slug: shopData.slug }, "Creating new shop");
  return await shopRepository.createShop(shopData);
};

const updateShopProfile = async (shopId, profile) => {
  logger.info({ shopId }, "Updating shop profile");
  return await shopRepository.updateShopProfile(shopId, profile);
};

const updateShopSettings = async (shopId, settingsPatch) => {
  logger.info({ shopId }, "Updating shop settings");
  return await shopRepository.updateShopSettings(shopId, settingsPatch);
};

module.exports = {
  getShopBySlug,
  getShopById,
  createShop,
  updateShopProfile,
  updateShopSettings,
};
