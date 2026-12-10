const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const productionSnapshot = fs.existsSync(path.join(root, ".printsafe-production"));
const documents = productionSnapshot ? ["README.md"] : [
  "README.md",
  "AUDIT_BASELINE.md",
  "AGENTS.md",
  "frontend/README.md",
  ...fs
    .readdirSync(path.join(root, "docs"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => path.join("docs", name)),
];

const linkPattern = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const failures = [];

for (const relative of documents) {
  const file = path.join(root, relative);
  const content = fs.readFileSync(file, "utf8");
  for (const match of content.matchAll(linkPattern)) {
    const target = match[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
    const withoutAnchor = decodeURIComponent(target.split("#")[0]);
    if (!withoutAnchor) continue;
    const resolved = path.resolve(path.dirname(file), withoutAnchor);
    if (!fs.existsSync(resolved)) {
      failures.push(`${relative}: missing ${target}`);
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(failure);
  console.error(`${failures.length} documentation link(s) are missing.`);
  process.exit(1);
}

console.log(`${documents.length} documentation files have valid relative links.`);
