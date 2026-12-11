const fs = require("node:fs/promises");
const path = require("node:path");
const { frontendDist, verifyFrontendBuild } = require("../backend/src/config/production");

async function trimRenderBuild() {
  if (process.platform !== "linux" || process.env.RENDER !== "true" ||
      process.env.NODE_ENV !== "production" || !["disabled", "browser"].includes(process.env.PRINT_EXECUTION_MODE)) {
    throw new Error("Expected a Linux Render production build in disabled or browser printing mode");
  }
  const root = await fs.realpath(path.join(__dirname, ".."));
  const dependencyTree = path.join(root, "frontend/node_modules");
  const printerBinary = path.join(root, "backend/node_modules/pdf-to-printer/dist/SumatraPDF-3.4.6-32.exe");
  const targets = [dependencyTree, printerBinary];
  for (const target of targets) {
    if (await fs.realpath(target) !== target) throw new Error("Build cleanup target is redirected");
  }
  if (!(await fs.lstat(dependencyTree)).isDirectory() || !(await fs.lstat(printerBinary)).isFile()) {
    throw new Error("Unexpected build dependency layout");
  }
  await verifyFrontendBuild();
  const assets = await fs.readdir(frontendDist, { recursive: true });
  if (assets.some(name => name.endsWith(".map"))) throw new Error("Unexpected frontend production source map");

  await fs.unlink(printerBinary);
  // These dependencies are installed by the immediately preceding frontend build.
  await fs.rm(dependencyTree, { recursive: true });
}

trimRenderBuild().catch(error => {
  console.error("Render build cleanup failed:", error.code || error.message);
  process.exitCode = 1;
});
