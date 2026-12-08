const { spawnSync } = require("node:child_process");
const path = require("node:path");

const root = path.join(__dirname, "..");
const backend = path.join(root, "backend");
const frontend = path.join(root, "frontend");
const integration = process.argv.includes("--integration");
const shell = process.platform === "win32";

const steps = [
  {
    name: "Documentation links",
    command: process.execPath,
    args: ["scripts/checkDocs.js"],
    cwd: root,
  },
  {
    name: "Backend syntax",
    command: "npm",
    args: ["run", "test:syntax"],
    cwd: backend,
  },
  {
    name: "Backend tests",
    command: "npm",
    args: ["test"],
    cwd: backend,
  },
  {
    name: "Frontend lint, typecheck, and build",
    command: "npm",
    args: ["run", "verify"],
    cwd: frontend,
  },
];

if (integration) {
  for (const pass of [1, 2]) {
    steps.push({
      name: `Disposable upload lifecycle pass ${pass}`,
      command: process.execPath,
      args: ["tests/integration/run.js", "--upload-lifecycle"],
      cwd: backend,
    });
  }
}

const started = Date.now();

for (const step of steps) {
  console.log(`\n== ${step.name} ==`);
  const result = spawnSync(step.command, step.args, {
    cwd: step.cwd,
    env: process.env,
    shell: shell && step.command === "npm",
    stdio: "inherit",
  });

  if (result.error) {
    console.error(`\n${step.name} could not start: ${result.error.message}`);
    process.exit(1);
  }

  if (result.status !== 0) {
    console.error(`\n${step.name} failed with exit code ${result.status}.`);
    process.exit(result.status ?? 1);
  }
}

const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\nRelease verification passed in ${seconds} seconds.`);
