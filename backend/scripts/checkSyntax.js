const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const roots = ["src", "tests", "db", "utils"].map((dir) =>
  path.join(__dirname, "..", dir)
);

const files = [];

const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      files.push(full);
    }
  }
};

roots.forEach(walk);
files.sort();

let failures = 0;

for (const file of files) {
  const result = spawnSync(process.execPath, ["--check", file], {
    encoding: "utf8",
  });
  if (result.status !== 0) {
    failures += 1;
    console.error(`Syntax check failed: ${path.relative(process.cwd(), file)}`);
    if (result.stderr) console.error(result.stderr.trim());
  }
}

if (failures > 0) {
  console.error(`${failures} of ${files.length} JavaScript files failed syntax checks.`);
  process.exit(1);
}

console.log(`${files.length} JavaScript files passed syntax checks.`);
