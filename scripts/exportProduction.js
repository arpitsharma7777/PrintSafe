const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const root = fs.realpathSync(path.join(__dirname, ".."));
const git = (...args) => execFileSync("git", args, { cwd: root, maxBuffer: 32 * 1024 * 1024 });
const fixedPaths = new Set([
  "LICENSE", "render.yaml", "render.free.yaml", "scripts/checkDocs.js", "scripts/verify.js", "scripts/trimRenderBuild.js",
  "backend/package.json", "backend/package-lock.json", "frontend/package.json", "frontend/package-lock.json",
  "frontend/components.json", "frontend/index.html", "frontend/eslint.config.js", "frontend/postcss.config.js",
  "frontend/tailwind.config.js", "frontend/tsconfig.app.json", "frontend/tsconfig.node.json",
  "frontend/tsconfig.json", "frontend/vite.config.ts",
  "backend/src/server.js", "backend/db/migrate.js",
]);
const sourcePaths = /^(?:backend\/(?:src|db|scripts|tests|utils)\/[\w./-]+\.(?:js|sql|yml)|frontend\/(?:src|public)\/[\w./-]+\.(?:ts|tsx|css|svg|png))$/;
const privateDirectories = /(?:^|\/)(?:node_modules|dist|coverage|uploads|docs|secrets|backups?)(?:\/|$)/i;

function exportProduction(directory) {
  const destination = path.join(fs.realpathSync(path.dirname(directory)), path.basename(directory));
  const relative = path.relative(root, destination);
  if (!relative || (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) {
    throw new Error("Choose a new directory outside the development checkout");
  }

  const revision = git("rev-parse", "HEAD").toString().trim();
  const tree = git("ls-tree", "-rz", revision).toString().split("\0").filter(Boolean);
  const paths = [];
  for (const entry of tree) {
    const [metadata, name] = entry.split("\t");
    if (privateDirectories.test(name) || (!fixedPaths.has(name) && !sourcePaths.test(name))) continue;
    if (!metadata.startsWith("100644 blob ") && !metadata.startsWith("100755 blob ")) {
      throw new Error("Release source includes a non-regular file: " + name);
    }
    paths.push(name);
  }
  for (const name of fixedPaths) {
    if (!paths.includes(name)) throw new Error("Required release path is absent: " + name);
  }
  const archive = git("archive", "--format=tar", revision, "--", ...paths);
  const productionRevision = tree.some(entry => entry.endsWith("\t.printsafe-production"));
  const readme = productionRevision ? git("show", revision + ":README.md").toString() :
    git("show", revision + ":scripts/production/README.md").toString().replace("](../../render.yaml)", "](render.yaml)");
  const commonIgnore = git("show", revision + ":.gitignore").toString();
  fs.mkdirSync(destination);
  execFileSync("tar", ["-xf", "-", "-C", destination], { input: archive });
  fs.writeFileSync(path.join(destination, ".printsafe-production"), "", { flag: "wx" });
  fs.writeFileSync(path.join(destination, "README.md"), readme, { flag: "wx" });
  fs.writeFileSync(path.join(destination, ".gitignore"), productionRevision ? commonIgnore : commonIgnore.trimEnd() +
    "\n\n# Private checkout and documentation files\n/docs/\n/AGENTS.md\n/AGENDA.md\n/AUDIT_BASELINE.md\nREADME.md\n!/README.md\n",
  { flag: "wx" });
  console.log(`Exported ${paths.length + 3} production files to ${destination}`);
}

if (process.argv.length !== 3) {
  console.error("Usage: node scripts/exportProduction.js <new-directory>");
  process.exitCode = 1;
} else {
  try {
    exportProduction(path.resolve(process.argv[2]));
  } catch (error) {
    console.error("Production export failed:", error.code || (error.cmd ? "Git or tar command failed" : error.message));
    process.exitCode = 1;
  }
}
