const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { runAuthStage, AuthProcessCleanupError } = require("./auth-processes");
const {
  onceAsync, createTempDirectory, identifyTempDirectory, removeTempDirectory,
} = require("./fixtures");

const projectPattern = /^printsafe-test-[a-f0-9]{16}$/;
const ownerLabel = "org.printsafe.test-run";
const recordName = "recovery.json";
const composeFile = path.join(__dirname, "compose.yml");

function childEnvironment(source, docker = false) {
  const system = /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR)$/i;
  const dockerConfig = /^(HOME|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\)|W6432)?|COMMONPROGRAMFILES(?:\(X86\)|W6432)?|XDG_CONFIG_HOME|DOCKER_CONFIG|DOCKER_CONTEXT)$/i;
  return Object.fromEntries(Object.entries(source).filter(([key]) => system.test(key) || (docker && dockerConfig.test(key))));
}

class CommandFailure extends Error {}

function execute(file, args, options, operation, timeout = 90_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      ...options, stdio: ["ignore", "pipe", "ignore"], windowsHide: true, detached: true,
    });
    let stdout = "";
    let failure;
    const stop = reason => {
      failure ??= reason;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => stop(`command deadline exceeded (${timeout} ms)`), timeout);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      if (failure) return;
      stdout += chunk;
      if (stdout.length > 1024 * 1024) stop("output limit exceeded");
    });
    child.once("error", error => {
      if (file === "docker" && error.code === "ENOENT") {
        failure ??= "spawn failure (ENOENT): Docker CLI is unavailable";
        return;
      }
      const code = /^[A-Z][A-Z0-9_]{0,39}$/.test(error.code || "") ? error.code : "UNKNOWN";
      failure ??= `spawn failure (${code})`;
    });
    child.once("close", (code, signal) => {
      clearTimeout(timer);
      if (!failure && code === 0) return resolve(stdout.trim());
      const outcome = signal ? `OS signal ${signal}` : `exit ${code}`;
      const diagnostic = operation === "Synthetic cloud verification"
        ? stdout.match(/^Cloud check: [a-z ]{1,60} \([A-Z0-9_]{1,40}\)(?: HTTP \d{3} expected \d{3})? line \d{1,4}(?: source [\w.-]+:\d{1,6})?\r?$/m)?.[0]
        : undefined;
      const guiDiagnostic = operation === "Synthetic cloud verification" && args.includes("--windows-helper-gui")
        ? stdout.match(/^GUI check failed: [\w .:()'-]{1,140}\r?$/m)?.[0]
        : undefined;
      reject(new CommandFailure(`${operation} failed (${failure || outcome})${diagnostic ? ". " + diagnostic : ""}${guiDiagnostic ? ". " + guiDiagnostic : ""}`));
    });
  });
}

function isLocalDockerEndpoint(endpoint) {
  return /^(?:unix:\/\/\/[^\r\n]+|npipe:\/{2,}\.\/pipe\/[\w.-]+)$/.test(endpoint);
}

function parsePublishedPort(address) {
  const match = /^127\.0\.0\.1:(\d+)$/.exec(address);
  const port = Number(match?.[1]);
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [5432, 6379].includes(port)) {
    throw new Error("Expected a dedicated loopback port outside the development service ports");
  }
  return port;
}

function withSignals(task, events = process, log = () => {}) {
  const controller = new AbortController();
  const onInterrupt = () => controller.abort(new Error("SIGINT"));
  const onTerminate = () => controller.abort(new Error("SIGTERM"));
  events.on("SIGINT", onInterrupt);
  events.on("SIGTERM", onTerminate);
  return Promise.resolve().then(() => task(controller.signal)).then(() => 0, error => {
    if (!controller.signal.aborted || error !== controller.signal.reason) throw error;
    const signal = controller.signal.reason.message;
    log(`Runner cancellation: received ${signal} and completed cleanup.`);
    return signal === "SIGINT" ? 130 : 143;
  }).finally(() => {
    events.off("SIGINT", onInterrupt);
    events.off("SIGTERM", onTerminate);
  });
}

async function selectDocker(source, exec) {
  if (source.DOCKER_HOST) throw new Error("Use a local Docker context without a DOCKER_HOST override");
  const env = childEnvironment(source, true);
  const context = await exec("docker", ["context", "show"], { env, cwd: __dirname }, "Docker context selection");
  assert.match(context, /^[\w.-]+$/, "Invalid Docker context name");
  const endpoint = await exec("docker", ["context", "inspect", context, "--format", "{{.Endpoints.docker.Host}}"],
    { env, cwd: __dirname }, "Docker context inspection");
  if (!isLocalDockerEndpoint(endpoint)) throw new Error("Select a Docker context backed by a local socket or named pipe");
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === "DOCKER_CONTEXT") delete env[key];
  }
  const docker = (args, operation, options = {}, timeout) => exec("docker", ["--host", endpoint, ...args],
    { cwd: __dirname, env, ...options }, operation, timeout);
  return { context, endpoint, env, docker };
}

async function projectResources(docker, project) {
  assert.match(project, projectPattern);
  const filter = `label=com.docker.compose.project=${project}`;
  const list = async (args, operation) => {
    const output = await docker([...args, "--filter", filter], operation);
    const ids = output ? output.split(/\s+/) : [];
    assert.ok(ids.every(id => /^[a-f0-9]{64}$/.test(id)), "Unexpected Docker resource identifier");
    return ids;
  };
  const containers = await list(["container", "ls", "--all", "--quiet", "--no-trunc"], "List project containers");
  const networks = await list(["network", "ls", "--quiet", "--no-trunc"], "List project networks");
  const volumes = await docker(["volume", "ls", "--quiet", "--filter", filter], "List project volumes");
  return { containers, networks, volumes };
}

async function removeProject(docker, { project, owner }) {
  assert.match(owner, /^[a-f0-9]{32}$/);
  const resources = await projectResources(docker, project);
  assert.ok(!resources.volumes, "Unexpected project volume. No resources were removed");
  for (const [kind, ids] of [["container", resources.containers], ["network", resources.networks]]) {
    for (const id of ids) {
      const field = kind === "container" ? ".Config.Labels" : ".Labels";
      const labels = JSON.parse(await docker([kind, "inspect", "--format", `{{json ${field}}}`, id], "Verify resource ownership"));
      const component = labels?.[`com.docker.compose.${kind === "container" ? "service" : "network"}`];
      assert.ok(labels?.["com.docker.compose.project"] === project && labels[ownerLabel] === owner
        && (kind === "container" ? ["postgres", "redis"].includes(component) : component === "default"),
      "Unexpected resource ownership. No resources were removed");
    }
  }
  for (const id of resources.containers) await docker(["container", "rm", "--force", id], "Remove owned test container");
  for (const id of resources.networks) await docker(["network", "rm", id], "Remove owned test network");
  const remaining = await projectResources(docker, project);
  assert.ok(!remaining.containers.length && !remaining.networks.length && !remaining.volumes,
    "Disposable resources remain. Use the recovery record");
}

async function reportStartupHealth(docker, { project, owner }, log) {
  try {
    const output = await docker(["container", "ls", "--all", "--quiet", "--no-trunc",
      "--filter", `label=com.docker.compose.project=${project}`], "List startup health containers", {}, 2000);
    const ids = output ? output.split(/\s+/) : [];
    if (ids.length > 2 || !ids.every(id => /^[a-f0-9]{64}$/.test(id))) throw new Error("Invalid inventory");
    const states = await Promise.all(ids.map(async id => {
      const details = await docker(["container", "inspect", "--format",
        "{{json .Config.Labels}}\n{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}", id],
      "Read owned startup health", {}, 2000);
      const [labelLine, state] = details.split(/\r?\n/);
      const labels = JSON.parse(labelLine);
      const service = labels?.["com.docker.compose.service"];
      if (labels?.["com.docker.compose.project"] !== project || labels[ownerLabel] !== owner ||
          !["postgres", "redis"].includes(service) ||
          !/^(created|running|paused|restarting|removing|exited|dead) (none|starting|healthy|unhealthy)$/.test(state || "")) {
        return null;
      }
      return [service, state];
    }));
    for (const service of ["postgres", "redis"]) {
      const matching = states.filter(entry => entry?.[0] === service);
      log(`Last verified owned ${service} health: ${matching.length === 1 ? matching[0][1] : "unavailable"}.`);
    }
  } catch {
    log("Last verified owned service health: unavailable.");
  }
}

async function runIntegration(signal, { source = process.env, exec = execute, log = console.log, auth = false, uploadLifecycle = false, registration = false, cloud = false } = {}) {
  const { context, endpoint, env, docker } = await selectDocker(source, exec);
  signal.throwIfAborted();
  const workspace = await createTempDirectory();
  const { directory, identity } = workspace;
  const suffix = randomBytes(8).toString("hex");
  const project = `printsafe-test-${suffix}`;
  const owner = randomBytes(16).toString("hex");
  const database = `printsafe_test_${suffix}`;
  const pgPassword = randomBytes(24).toString("hex");
  const redisPassword = randomBytes(24).toString("hex");
  const record = { project, owner, context, endpoint, identity, pid: process.pid };
  const envFile = path.join(directory, "empty.env");
  const composeEnv = { ...env, PRINTSAFE_TEST_OWNER: owner, PRINTSAFE_TEST_DATABASE: database,
    PRINTSAFE_TEST_PG_PASSWORD: pgPassword, PRINTSAFE_TEST_REDIS_PASSWORD: redisPassword };
  const compose = (args, operation) => docker(["compose", "--env-file", envFile, "--project-name", project,
    "--file", composeFile, ...args], operation, { env: composeEnv, cwd: directory });
  const stage = (script, args, settings, operation) => exec(process.execPath, [script, ...args], {
    cwd: directory, env: { ...childEnvironment(source), NODE_ENV: "test", ...settings },
  }, operation, 30_000);
  let started = false;
  let retainForRecovery = false;
  const cleanup = onceAsync(async () => {
    if (started) {
      try {
        await removeProject(docker, record);
        log(`Cleaned disposable Docker project ${project}.`);
      } catch {
        log("Owned Docker cleanup unconfirmed.");
        throw new Error(`Could not confirm Docker cleanup. Recovery directory: ${directory}`);
      }
    }
    try {
      await workspace.cleanup();
      log("Removed disposable temporary directory.");
    } catch (error) {
      log("Owned temporary directory cleanup unconfirmed.");
      throw error;
    }
  });

  try {
    await fs.writeFile(envFile, "", { flag: "wx" });
    await compose(["version"], "Docker Compose version");
    signal.throwIfAborted();
    await docker(["image", "inspect", "postgres:17", "redis:7.4"], "Check cached integration images");
    const existing = await projectResources(docker, project);
    assert.ok(!existing.containers.length && !existing.networks.length && !existing.volumes,
      "Disposable project name is already in use");
    await fs.writeFile(path.join(directory, recordName), JSON.stringify(record), { flag: "wx", mode: 0o600 });
    signal.throwIfAborted();
    log(`Starting disposable Compose project ${project} in context ${context}. Recovery directory: ${directory}`);
    started = true;
    try {
      await compose(["up", "--detach", "--pull", "never", "--no-recreate", "--wait", "--wait-timeout", "60"], "Compose startup");
    } catch (error) {
      if (signal.aborted && error instanceof CommandFailure) {
        log(`Compose startup also failed during runner cancellation: ${error.message}`);
      }
      await reportStartupHealth(docker, record, log);
      throw error;
    }
    log("Compose confirmed owned PostgreSQL and Redis healthy.");
    signal.throwIfAborted();
    const pgPort = parsePublishedPort(await compose(["port", "postgres", "5432"], "Read test PostgreSQL port"));
    signal.throwIfAborted();
    const redisPort = parsePublishedPort(await compose(["port", "redis", "6379"], "Read test Redis port"));
    assert.notEqual(pgPort, redisPort);
    signal.throwIfAborted();
    const pg = { DATABASE_URL: `postgresql://printsafe_test:${pgPassword}@127.0.0.1:${pgPort}/${database}` };
    const checkScript = path.join(__dirname, "check-services.js");
    log("Verifying disposable services.");
    await stage(checkScript, ["preflight"], pg, "PostgreSQL preflight");
    signal.throwIfAborted();
    await stage(path.resolve(__dirname, "../../db/migrate.js"), [], pg, "PostgreSQL migrations");
    signal.throwIfAborted();
    log(await stage(checkScript, ["verify"], pg, "PostgreSQL migration ledger"));
    signal.throwIfAborted();
    const redis = { REDIS_URL: `redis://:${redisPassword}@127.0.0.1:${redisPort}` };
    log(await stage(checkScript, ["redis"], redis, "Redis authenticated PING"));
    signal.throwIfAborted();
    if (cloud) {
      const openssl = process.platform === "win32"
        ? path.join(source.ProgramFiles || "C:\\Program Files", "Git", "usr", "bin", "openssl.exe")
        : "openssl";
      await exec(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-days", "1", "-nodes",
        "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
        "-keyout", "fixture-key.pem", "-out", "fixture-ca.pem"],
      { cwd: directory, env: childEnvironment(source) }, "Generate disposable object endpoint TLS", 15_000);
      signal.throwIfAborted();
      const args = typeof cloud === "string" ? ["--" + cloud] : [];
      log(await exec(process.execPath, [path.join(__dirname, "cloud-checks.js"), ...args], {
        cwd: directory,
        env: {
          ...childEnvironment(source), NODE_ENV: "test", ...pg, ...redis,
          NODE_EXTRA_CA_CERTS: path.join(directory, "fixture-ca.pem"),
          JWT_SECRET: randomBytes(32).toString("hex"),
        },
      }, "Synthetic cloud verification", cloud === "windows-helper-gui" ? 180_000 : 90_000));
      signal.throwIfAborted();
    }
    if (auth || uploadLifecycle || registration) {
      const jwt = { JWT_SECRET: randomBytes(32).toString("hex"), JWT_EXPIRES_IN: "2m" };
      const stageName = registration ? "registration-checks.js" : uploadLifecycle ? "upload-lifecycle-checks.js" : "auth-checks.js";
      log(await runAuthStage({ cwd: directory, signal, log,
        stageFile: path.join(__dirname, stageName),
        env: { ...childEnvironment(source), NODE_ENV: "test", ...pg, ...redis, ...jwt },
        onFixture: ({ pid, port }) => log(`Auth fixture listening on 127.0.0.1:${port} (PID ${pid}).`),
      }));
      signal.throwIfAborted();
    }
  } catch (error) {
    if (error instanceof AuthProcessCleanupError) {
      retainForRecovery = true;
      throw new Error(`Could not confirm auth process exit. Recovery directory: ${directory}`);
    }
    signal.throwIfAborted();
    throw error;
  } finally {
    if (!retainForRecovery) await cleanup();
  }
  signal.throwIfAborted();
}

async function recover(directory) {
  const identity = await identifyTempDirectory(directory);
  const file = path.join(directory, recordName);
  assert.ok((await fs.lstat(file)).isFile(), "Expected a regular recovery record");
  const record = JSON.parse(await fs.readFile(file, "utf8"));
  assert.deepEqual(record.identity, identity, "Recovery directory ownership changed");
  assert.ok(Number.isSafeInteger(record.pid) && record.pid > 0);
  try {
    process.kill(record.pid, 0);
    throw new Error("Original runner PID is still in use");
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
  const { context, endpoint, docker } = await selectDocker(process.env, execute);
  assert.ok(context === record.context && endpoint === record.endpoint, "Select the original local Docker context");
  const lockPath = path.join(directory, "recovery.lock");
  await fs.writeFile(lockPath, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
  try {
    await removeProject(docker, record);
    await removeTempDirectory(directory, identity)();
  } catch (error) {
    assert.deepEqual(await identifyTempDirectory(directory), identity, "Recovery directory ownership changed");
    await fs.unlink(lockPath);
    throw error;
  }
  console.log(`Recovered disposable Docker project ${record.project} and removed its temporary directory.`);
}

if (require.main === module) {
  const args = process.argv.slice(2);
  withSignals(async signal => {
    if (args.length === 0) return runIntegration(signal);
    if (args.length === 1 && args[0] === "--auth") return runIntegration(signal, { auth: true });
    if (args.length === 1 && args[0] === "--registration") return runIntegration(signal, { registration: true });
    if (args.length === 1 && args[0] === "--cloud") return runIntegration(signal, { cloud: true });
    if (args.length === 1 && args[0] === "--browser-print") return runIntegration(signal, { cloud: "browser-print" });
    if (args.length === 1 && args[0] === "--windows-print-helper") return runIntegration(signal, { cloud: "windows-print-helper" });
    if (args.length === 1 && args[0] === "--windows-helper-gui") return runIntegration(signal, { cloud: "windows-helper-gui" });
    if (args.length === 1 && args[0] === "--registration-otp") return runIntegration(signal, { cloud: "registration-otp" });
    if (args.length === 1 && args[0] === "--upload-lifecycle") return runIntegration(signal, { uploadLifecycle: true });
    assert.ok(args.length === 2 && args[0] === "--recover", "Usage: node run.js [--auth | --registration | --upload-lifecycle | --cloud | --browser-print | --windows-print-helper | --windows-helper-gui | --registration-otp | --recover <absolute-recovery-directory>]");
    signal.throwIfAborted();
    await recover(args[1]);
    signal.throwIfAborted();
  }, process, console.log).then(code => {
    process.exitCode = code;
    if (code) console.error(`Integration run interrupted (exit ${code}).`);
  }, error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = { execute, childEnvironment, isLocalDockerEndpoint, parsePublishedPort, removeProject, runIntegration, withSignals };
