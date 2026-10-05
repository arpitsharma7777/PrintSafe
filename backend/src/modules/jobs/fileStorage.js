const path = require("path");

const UPLOADS_ROOT = path.join(__dirname, "../../../uploads");

const getJobFilePath = (sessionId, storageKey) => {
  const filename = path.basename(storageKey);
  return path.join(UPLOADS_ROOT, sessionId, filename);
};

const getSessionDir = (sessionId) => path.join(UPLOADS_ROOT, sessionId);

module.exports = {
  UPLOADS_ROOT,
  getJobFilePath,
  getSessionDir,
};
