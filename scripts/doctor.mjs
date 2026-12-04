#!/usr/bin/env node
// CreatorBrio - environment diagnostic.
// Pure Node, no dependencies, safe to run pre-`npm install`.
// Exit 0 if everything required is OK; exit 1 on any required failure.

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { execSync } from "node:child_process";
import { homedir, platform } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

const CHECK = "✓";
const FAIL = "✗";
const INFO = "○";
const WARN = "!";

const checks = [];
let hardFailures = 0;

function add(symbol, label, detail, fatal = false) {
  checks.push({ symbol, label, detail });
  if (fatal && symbol === FAIL) hardFailures += 1;
}

function tryExec(cmd) {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
}

// 1. Node version
const major = Number(process.versions.node.split(".")[0]);
if (major >= 20) {
  add(CHECK, "Node", `v${process.versions.node}`);
} else {
  add(FAIL, "Node", `v${process.versions.node} (need ≥20 — install from https://nodejs.org)`, true);
}

// 2. Claude CLI
const claudeEnv = process.env.CLAUDE_CLI_PATH;
const candidates = [
  claudeEnv,
  join(homedir(), ".local/bin/claude"),
  "/usr/local/bin/claude",
  "/opt/homebrew/bin/claude",
  join(homedir(), ".npm-global/bin/claude"),
].filter(Boolean);

let claudePath = null;
const which = tryExec(platform() === "win32" ? "where claude" : "command -v claude");
if (which) claudePath = which.split("\n")[0];
if (!claudePath) {
  for (const c of candidates) {
    if (existsSync(c)) {
      claudePath = c;
      break;
    }
  }
}
if (claudePath) {
  add(CHECK, "Claude CLI", claudePath);
} else {
  add(FAIL, "Claude CLI", "not found — install from https://docs.anthropic.com/en/docs/claude-code", true);
}

// 2b. Design Agent profile (#227). The versions are the contained profile's
// own, in src/lib/design-agent-profile.ts; a test keeps them equal.
const QUALIFIED_CLI_VERSION = "2.1.328";
const MINIMUM_CLI_VERSION = "2.1.219";
// The setting naming the contained Design Agent's token file (src/lib/agent-sign-in.ts); a test keeps it equal.
const TOKEN_FILE_SETTING = "CREATORBRIO_DESIGN_AGENT_TOKEN_FILE";
// The setting that is the only model API address the contained CLI gets (src/lib/design-agent-profile.ts); a test keeps it equal.
const MODEL_API_SETTING = "CREATORBRIO_DESIGN_AGENT_API_BASE_URL";

function envLocalValue(name) {
  if (process.env[name] !== undefined) return process.env[name];
  try {
    const line = readFileSync(".env.local", "utf8").split("\n").find((l) => l.trim().startsWith(`${name}=`));
    return line ? line.slice(line.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "") : undefined;
  } catch {
    return undefined;
  }
}

function compareVersions(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0) ? -1 : 1;
  }
  return 0;
}

const profile = (envLocalValue("CREATORBRIO_DESIGN_AGENT_PROFILE") ?? "").trim() || "legacy";
if (profile === "legacy") {
  add(INFO, "Design Agent", "legacy profile (not contained)");
} else if (profile !== "contained") {
  add(FAIL, "Design Agent", `CREATORBRIO_DESIGN_AGENT_PROFILE is "${profile}"; use legacy or contained`, true);
} else {
  const problems = [];
  if (platform() === "win32") problems.push("not available on Windows");
  if (platform() === "linux") {
    let kernel = "";
    try {
      kernel = readFileSync("/proc/sys/kernel/osrelease", "utf8");
    } catch {
      // Unknown kernel: treated as ordinary Linux.
    }
    if (/microsoft|wsl/i.test(kernel)) problems.push("not tested on WSL2");
    for (const program of ["bwrap", "socat"]) {
      if (!tryExec(`command -v ${program}`)) problems.push(`${program === "bwrap" ? "bubblewrap" : program} is not installed`);
    }
  }
  const version = claudePath ? (tryExec(`"${claudePath}" --version`) ?? "").match(/^(\d+\.\d+\.\d+)\b/)?.[1] : null;
  if (!version) problems.push("Claude Code's version could not be read");
  else if (compareVersions(version, MINIMUM_CLI_VERSION) < 0) problems.push(`Claude Code ${version} is older than ${MINIMUM_CLI_VERSION}`);
  if (problems.length > 0) {
    add(FAIL, "Design Agent", `contained profile cannot run: ${problems.join("; ")}`, true);
  } else if (version !== QUALIFIED_CLI_VERSION) {
    add(WARN, "Design Agent", `contained, on Claude Code ${version}; only ${QUALIFIED_CLI_VERSION} has been tested`);
  } else {
    add(CHECK, "Design Agent", `contained, on Claude Code ${version}`);
  }
  // #246: macOS is the first activation platform. On Linux the contained
  // profile still runs, but the CLI's sandbox leaves the shared temporary
  // folders writable there, so it is unsupported.
  if (platform() === "linux") {
    add(WARN, "Design Agent platform", "the contained profile is unsupported on Linux (its sandbox leaves the shared temporary folders writable); macOS is its first activation platform");
  }
  add(...tokenFileCheck());
  const modelApi = modelApiCheck();
  if (modelApi) add(...modelApi);
}

// 2c. The contained Design Agent's own sign-in token file (#246), as
// src/lib/agent-sign-in.ts reads it: present, a regular file (not a link) of
// this account with no group or other access. Its content is never read here.
function tokenFileCheck() {
  const configured = (envLocalValue(TOKEN_FILE_SETTING) ?? "").trim();
  const make = "run `claude setup-token`, save the token it prints, alone, in that file, then `chmod 600` it; the token lasts a year, so replace it the same way before it expires";
  if (configured && !isAbsolute(configured)) return [FAIL, "Design Agent sign-in", `${TOKEN_FILE_SETTING} must be an absolute path`, true];
  const file = configured ? resolve(configured) : join(homedir(), ".creatorbrio", "design-agent-token");
  const shown = configured ? file : "~/.creatorbrio/design-agent-token";
  let info;
  try {
    info = lstatSync(file);
  } catch {
    return [FAIL, "Design Agent sign-in", `no token file at ${shown}: ${make}`, true];
  }
  if (info.isSymbolicLink()) return [FAIL, "Design Agent sign-in", `${shown} is a link; replace it with the file itself`, true];
  if (!info.isFile()) return [FAIL, "Design Agent sign-in", `${shown} is not a regular file`, true];
  if (info.nlink !== 1) return [FAIL, "Design Agent sign-in", `${shown} has more than one name (a hard link): save the token in a new file of its own and remove the other names`, true];
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) return [FAIL, "Design Agent sign-in", `${shown} belongs to another account`, true];
  if ((info.mode & 0o077) !== 0) return [FAIL, "Design Agent sign-in", `${shown} is present but not private: \`chmod 600\` it`, true];
  if (info.size === 0) return [FAIL, "Design Agent sign-in", `${shown} is empty: ${make}`, true];
  return [CHECK, "Design Agent sign-in", `token file present and private (${shown})`];
}

// 2d. The contained Design Agent's model API setting, as src/lib/design-agent-profile.ts
// reads it: unset is fine, a set one must be one absolute http or https address
// with no user name or password. The server's own ANTHROPIC_BASE_URL never
// reaches the contained agent. The value is never printed.
function modelApiCheck() {
  const raw = (envLocalValue(MODEL_API_SETTING) ?? "").trim();
  if (!raw) return null;
  const fail = (what) => [FAIL, "Design Agent model API", `${MODEL_API_SETTING} ${what}; use one absolute http or https address with no user name or password, or remove it`, true];
  if (/[\s\u0000-\u001f\u007f]/.test(raw)) return fail("is not one address");
  let url;
  try {
    url = new URL(raw);
  } catch {
    return fail("is not an absolute address");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return fail("is not an http or https address");
  if (url.username !== "" || url.password !== "") return fail("holds a user name or password");
  return [INFO, "Design Agent model API", `the contained agent's token is sent to the address ${MODEL_API_SETTING} names, never to ANTHROPIC_BASE_URL`];
}

// 3. Dependencies
if (existsSync("node_modules") && statSync("node_modules").isDirectory()) {
  add(CHECK, "Dependencies", "node_modules present");
} else {
  add(FAIL, "Dependencies", "node_modules missing — run `/start` or `npm install`", true);
}

// 4. Data files
const dataFiles = ["brand.json", "carousels.json", "templates.json", "staged-actions.json", "style-presets.json"];
const missingData = dataFiles.filter((f) => !existsSync(join("data", f)));
if (missingData.length === 0) {
  add(CHECK, "Data files", "all 5 seeded");
} else if (missingData.length === dataFiles.length) {
  add(FAIL, "Data files", "none seeded — run `/start` or `npm run setup`", true);
} else {
  add(WARN, "Data files", `${missingData.length} missing: ${missingData.join(", ")} — run /start`);
}

// 5. The app's port: 3000, or PORT as `npm run dev` and `/start [port]` use it.
const PORT_SETTING = process.env.PORT;
const PORT_VALID = /^[1-9][0-9]{0,4}$/.test(PORT_SETTING ?? "") && Number(PORT_SETTING) <= 65535;
const PORT = PORT_VALID ? PORT_SETTING : "3000";
if (PORT_SETTING !== undefined && PORT_SETTING !== "" && !PORT_VALID) {
  add(WARN, "PORT", "is not a port number from 1 to 65535, so port 3000 is checked instead");
}
let portStatus = "free";
let portFree = true;
if (platform() !== "win32") {
  const pid = tryExec(`lsof -ti :${PORT}`);
  if (pid) {
    portStatus = `in use by PID ${pid.split("\n")[0]} — \`/stop ${PORT}\` stops it if it is this checkout's server`;
    portFree = false;
  }
} else {
  // Best-effort on Windows; non-fatal
  const out = tryExec("netstat -ano -p tcp");
  if (out && new RegExp(`:${PORT}\\s+.+LISTENING`, "i").test(out)) {
    portStatus = `in use (run \`netstat -ano | findstr :${PORT}\` for details)`;
    portFree = false;
  }
}
add(portFree ? CHECK : INFO, `Port ${PORT}`, portStatus);

// 6. Whether the server on that port must be restarted because the Node.js
// binary it runs from was removed, for example by a Homebrew upgrade (#309).
// Only that server knows, so it is asked; no server answering is not an error.
async function runningServerCheck(port) {
  const label = "Running server";
  let body;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return [INFO, label, `port ${port} answered ${res.status}, so its Node.js runtime could not be checked`];
    body = await res.json();
  } catch (error) {
    return error?.name === "TimeoutError"
      ? [INFO, label, `the server on port ${port} did not answer within 5 seconds, so its Node.js runtime could not be checked`]
      : [INFO, label, `no CreatorBrio server answered on port ${port}, so its Node.js runtime could not be checked`];
  }
  if (body?.server?.restartRequired === true) {
    const start = port === "3000" ? "/start" : `/start ${port}`;
    return [WARN, label, `Node.js was updated while CreatorBrio was running: restart it (\`/stop ${port}\`, then \`${start}\`); designs are refused until then`];
  }
  if (body?.server?.restartRequired === false) return [CHECK, label, "no restart needed"];
  return [INFO, label, "this server does not report its Node.js runtime"];
}
add(...(await runningServerCheck(PORT)));

// Output
const labelWidth = Math.max(...checks.map((c) => c.label.length));
console.log("");
for (const { symbol, label, detail } of checks) {
  console.log(`  ${symbol}  ${label.padEnd(labelWidth)}   ${detail}`);
}
console.log("");

if (hardFailures > 0) {
  console.log(`  ${hardFailures} required check${hardFailures > 1 ? "s" : ""} failed.`);
  process.exit(1);
} else {
  process.exit(0);
}
