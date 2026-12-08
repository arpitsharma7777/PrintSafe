const path = require("path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");

const UPLOADS_ROOT = path.join(__dirname, "../../../uploads");

const getJobFilePath = (sessionId, storageKey) => {
  const filename = path.basename(storageKey);
  return path.join(UPLOADS_ROOT, sessionId, filename);
};

const getSessionDir = (sessionId) => path.join(UPLOADS_ROOT, sessionId);

const newUploadStagingPath = () => path.join(os.tmpdir(), `printsafe-upload-${randomUUID()}.pdf`);

module.exports = {
  newUploadStagingPath,
  UPLOADS_ROOT,
  getJobFilePath,
  getSessionDir,
};
