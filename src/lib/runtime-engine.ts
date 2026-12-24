import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync, ChildProcess } from "child_process";
import {
  BackupEntry,
  DeploymentSummary,
  EnvVar,
  FileItem,
  formatBytes,
  formatUptime,
  LogLine,
  ServerStatus,
  ServerType,
} from "./types";

interface StoredDeployment {
  id: string;
  name: string;
  type: ServerType;
  runtime: string;
  ramMB: number;
  cpuPercent: number;
  storageGB: number;
  startupCmd: string;
  createdAt: string;
  env: EnvVar[];
  backups: BackupEntry[];
}

interface RunningProcess {
  proc: ChildProcess;
  startedAt: number;
  pid: number | null;
  status: ServerStatus;
}

interface EngineState {
  initialized: boolean;
  processes: Map<string, RunningProcess>;
  logs: Map<string, LogLine[]>;
  logSeq: number;
}

const DATA_ROOT =
  process.env.NOVAHOST_DATA_DIR ||
  (process.env.VERCEL
    ? path.join(os.tmpdir(), "novahost-data")
    : path.join(process.cwd(), ".novahost-data"));
const DEPLOYMENTS_DIR = path.join(DATA_ROOT, "deployments");
const BACKUPS_DIR = path.join(DATA_ROOT, "backups");
const REGISTRY_FILE = path.join(DATA_ROOT, "registry.json");
const MAX_LOG_LINES = 500;

declare global {
  // eslint-disable-next-line no-var
  var __novahostEngine: EngineState | undefined;
}

function getState(): EngineState {
  if (!globalThis.__novahostEngine) {
    globalThis.__novahostEngine = {
      initialized: false,
      processes: new Map(),
      logs: new Map(),
      logSeq: 1,
    };
  }
  return globalThis.__novahostEngine;
}

function timeStamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

function ensureDirs() {
  fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  fs.mkdirSync(BACKUPS_DIR, { recursive: true });
}

export function getDeploymentDir(id: string): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
  return path.join(DEPLOYMENTS_DIR, safeId);
}

export function getBackupsDir(id: string): string {
  const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
  return path.join(BACKUPS_DIR, safeId);
}

export function safeResolve(baseDir: string, relPath = ""): string {
  const normalizedBase = path.resolve(baseDir);
  const cleaned = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const target = path.resolve(normalizedBase, cleaned);
  if (target !== normalizedBase && !target.startsWith(normalizedBase + path.sep)) {
    throw new Error("Invalid path: directory traversal blocked");
  }
  return target;
}

function calcDirStats(dirPath: string): { sizeBytes: number; fileCount: number } {
  if (!fs.existsSync(dirPath)) return { sizeBytes: 0, fileCount: 0 };
  let sizeBytes = 0;
  let fileCount = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".novahost.log") continue;
    const full = path.join(dirPath, entry.name);
    try {
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") {
          fileCount += 1;
          continue;
        }
        const sub = calcDirStats(full);
        sizeBytes += sub.sizeBytes;
        fileCount += sub.fileCount;
      } else {
        const st = fs.statSync(full);
        sizeBytes += st.size;
        fileCount += 1;
      }
    } catch {
      // ignore transient files
    }
  }
  return { sizeBytes, fileCount };
}

function syncEnvFile(id: string, env: EnvVar[]) {
  const dir = getDeploymentDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const content = env
    .map((v) => `${v.key}=${v.value.includes(" ") ? `"${v.value}"` : v.value}`)
    .join("\n");
  fs.writeFileSync(path.join(dir, ".env"), content + (content ? "\n" : ""), "utf8");
}

export function parseEnvContent(content: string): Array<{ key: string; value: string }> {
  const result: Array<{ key: string; value: string }> = [];
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const eqIdx = line.indexOf("=");
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    if (!key || !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key)) continue;
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    result.push({ key, value });
  }
  return result;
}

export function importEnvFromFile(
  id: string,
  content: string
): { importedCount: number; env: EnvVar[] } {
  const parsed = parseEnvContent(content);
  if (parsed.length === 0) return { importedCount: 0, env: [] };

  const items = loadRegistry();
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return { importedCount: 0, env: [] };

  const merged = new Map<string, EnvVar>();
  for (const existing of items[idx].env) {
    merged.set(existing.key, existing);
  }
  for (const entry of parsed) {
    const prev = merged.get(entry.key);
    merged.set(entry.key, {
      id: prev?.id ?? `env-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      key: entry.key,
      value: entry.value,
    });
  }

  const nextEnv = Array.from(merged.values());
  items[idx] = { ...items[idx], env: nextEnv };
  saveRegistry(items);
  syncEnvFile(id, nextEnv);
  pushLog(id, "READY", `Imported ${parsed.length} variable(s) from uploaded .env file.`);
  return { importedCount: parsed.length, env: nextEnv };
}

function pushLog(id: string, level: LogLine["level"], message: string) {
  const state = getState();
  const list = state.logs.get(id) ?? [];
  const lines = message.replace(/\r\n/g, "\n").split("\n");
  for (const raw of lines) {
    if (raw === "" && lines.length > 1) continue;
    const entry: LogLine = {
      id: state.logSeq++,
      time: timeStamp(),
      level,
      message: raw,
    };
    list.push(entry);
    if (list.length > MAX_LOG_LINES) {
      list.splice(0, list.length - MAX_LOG_LINES);
    }
  }
  state.logs.set(id, list);
}

function loadRegistry(): StoredDeployment[] {
  ensureInitialized();
  if (!fs.existsSync(REGISTRY_FILE)) return [];
  try {
    const raw = fs.readFileSync(REGISTRY_FILE, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveRegistry(items: StoredDeployment[]) {
  ensureDirs();
  fs.writeFileSync(REGISTRY_FILE, JSON.stringify(items, null, 2), "utf8");
}

function seedStarterDeployments(): StoredDeployment[] {
  const nodeId = "starter-node-bot";
  const nodeDir = getDeploymentDir(nodeId);
  fs.mkdirSync(nodeDir, { recursive: true });
  fs.writeFileSync(
    path.join(nodeDir, "index.js"),
    `// Real Node.js process running on NovaHost!\n` +
      `console.log("NovaHost Node.js starter bot is ONLINE! PID:", process.pid);\n` +
      `console.log("APP_NAME =", process.env.APP_NAME || "NovaStarter");\n\n` +
      `let tick = 1;\n` +
      `setInterval(() => {\n` +
      `  const mem = (process.memoryUsage().rss / 1024 / 1024).toFixed(1);\n` +
      `  console.log(\`[HEARTBEAT #\${tick++}] alive | RSS=\${mem}MB | time=\${new Date().toISOString()}\`);\n` +
      `}, 5000);\n\n` +
      `process.stdin.setEncoding("utf8");\n` +
      `process.stdin.on("data", (chunk) => {\n` +
      `  const text = chunk.trim();\n` +
      `  if (text) console.log(\`[STDIN ECHO] Received: \${text}\`);\n` +
      `});\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(nodeDir, "package.json"),
    JSON.stringify(
      {
        name: "novahost-starter-node",
        version: "1.0.0",
        main: "index.js",
        scripts: { start: "node index.js" },
      },
      null,
      2
    ),
    "utf8"
  );

  const nodeEnv: EnvVar[] = [
    { id: "env-1", key: "APP_NAME", value: "NovaStarter" },
    { id: "env-2", key: "NODE_ENV", value: "production" },
  ];
  syncEnvFile(nodeId, nodeEnv);

  const pyId = "starter-python-bot";
  const pyDir = getDeploymentDir(pyId);
  fs.mkdirSync(pyDir, { recursive: true });
  fs.writeFileSync(
    path.join(pyDir, "main.py"),
    `import os\nimport time\nimport sys\nfrom datetime import datetime\n\n` +
      `print(f"Python starter bot online! PID={os.getpid()}", flush=True)\n` +
      `print(f"BOT_MODE={os.getenv('BOT_MODE', 'polling')}", flush=True)\n\n` +
      `count = 1\n` +
      `while True:\n` +
      `    ts = datetime.now().strftime("%Y-%m-%d %H:%M:%S")\n` +
      `    print(f"[{ts}] INFO Heartbeat #{count} - ready for Telegram/Discord token", flush=True)\n` +
      `    count += 1\n` +
      `    time.sleep(5)\n`,
    "utf8"
  );
  fs.writeFileSync(
    path.join(pyDir, "requirements.txt"),
    `python-telegram-bot==21.6\nhttpx==0.27.2\npython-dotenv==1.0.1\n`,
    "utf8"
  );
  const pyEnv: EnvVar[] = [
    { id: "env-py-1", key: "BOT_MODE", value: "polling" },
    { id: "env-py-2", key: "TELEGRAM_TOKEN", value: "" },
  ];
  syncEnvFile(pyId, pyEnv);

  const seeded: StoredDeployment[] = [
    {
      id: nodeId,
      name: "Starter Node.js Bot",
      type: "app",
      runtime: "Node.js 22",
      ramMB: 512,
      cpuPercent: 50,
      storageGB: 5,
      startupCmd: "node index.js",
      createdAt: new Date().toISOString(),
      env: nodeEnv,
      backups: [],
    },
    {
      id: pyId,
      name: "Starter Python Bot",
      type: "app",
      runtime: "Python 3",
      ramMB: 512,
      cpuPercent: 50,
      storageGB: 5,
      startupCmd: "python main.py",
      createdAt: new Date().toISOString(),
      env: pyEnv,
      backups: [],
    },
  ];
  saveRegistry(seeded);
  return seeded;
}

function ensureInitialized() {
  const state = getState();
  if (state.initialized) return;
  ensureDirs();
  if (!fs.existsSync(REGISTRY_FILE)) {
    seedStarterDeployments();
  }
  state.initialized = true;
}

function toSummary(rec: StoredDeployment): DeploymentSummary {
  const state = getState();
  const running = state.processes.get(rec.id);
  const dir = getDeploymentDir(rec.id);
  const stats = calcDirStats(dir);
  const isOnline = running?.status === "online" || running?.status === "restarting";

  return {
    id: rec.id,
    name: rec.name,
    type: rec.type,
    runtime: rec.runtime,
    status: running ? running.status : "offline",
    pid: running?.pid ?? null,
    ramMB: rec.ramMB,
    ramUsedMB: isOnline ? Math.max(18, Math.round(rec.ramMB * 0.09)) : 0,
    cpuPercent: rec.cpuPercent,
    cpuUsedPercent: isOnline ? 2 : 0,
    storageGB: rec.storageGB,
    storageUsedBytes: stats.sizeBytes,
    storageUsedLabel: formatBytes(stats.sizeBytes),
    startupCmd: rec.startupCmd,
    startedAt: running?.startedAt ?? null,
    uptime: isOnline ? formatUptime(running?.startedAt ?? null) : "—",
    createdAt: rec.createdAt,
    env: rec.env,
    backups: rec.backups,
    fileCount: stats.fileCount,
  };
}

export function listDeployments(): DeploymentSummary[] {
  return loadRegistry().map(toSummary);
}

export function getDeployment(id: string): DeploymentSummary | null {
  const rec = loadRegistry().find((r) => r.id === id);
  return rec ? toSummary(rec) : null;
}

export function createDeployment(input: {
  name: string;
  type: ServerType;
  runtime: string;
  ramMB: number;
  cpuPercent: number;
  storageGB?: number;
  startupCmd?: string;
}): DeploymentSummary {
  const items = loadRegistry();
  const slug = input.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  const id = `${slug || "app"}-${Date.now().toString(36)}`;
  const dir = getDeploymentDir(id);
  fs.mkdirSync(dir, { recursive: true });

  const isPython = input.runtime.toLowerCase().includes("python");
  const startupCmd =
    input.startupCmd?.trim() || (isPython ? "python main.py" : "node index.js");

  if (isPython) {
    fs.writeFileSync(
      path.join(dir, "main.py"),
      `import time\nprint("${input.name} started on NovaHost!", flush=True)\nwhile True:\n    time.sleep(10)\n`,
      "utf8"
    );
    fs.writeFileSync(path.join(dir, "requirements.txt"), `python-dotenv==1.0.1\n`, "utf8");
  } else {
    fs.writeFileSync(
      path.join(dir, "index.js"),
      `console.log("${input.name} started on NovaHost! PID:", process.pid);\nsetInterval(() => console.log("[ALIVE]", new Date().toISOString()), 10000);\n`,
      "utf8"
    );
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({ name: id, version: "1.0.0", main: "index.js" }, null, 2),
      "utf8"
    );
  }

  const env: EnvVar[] = [{ id: `env-${Date.now()}`, key: "NODE_ENV", value: "production" }];
  syncEnvFile(id, env);

  const rec: StoredDeployment = {
    id,
    name: input.name.trim(),
    type: input.type,
    runtime: input.runtime,
    ramMB: input.ramMB,
    cpuPercent: input.cpuPercent,
    storageGB: input.storageGB ?? 5,
    startupCmd,
    createdAt: new Date().toISOString(),
    env,
    backups: [],
  };

  items.unshift(rec);
  saveRegistry(items);
  pushLog(id, "READY", `Created deployment "${rec.name}" (${rec.runtime}) at ${dir}`);
  return toSummary(rec);
}

export function updateDeployment(
  id: string,
  patch: Partial<Pick<StoredDeployment, "name" | "startupCmd" | "ramMB" | "cpuPercent" | "storageGB" | "env">>
): DeploymentSummary | null {
  const items = loadRegistry();
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return null;

  const updated = { ...items[idx], ...patch };
  items[idx] = updated;
  saveRegistry(items);

  if (patch.env) {
    syncEnvFile(id, patch.env);
  }
  return toSummary(updated);
}

export function deleteDeployment(id: string): boolean {
  stopDeployment(id);
  const items = loadRegistry();
  const filtered = items.filter((r) => r.id !== id);
  if (filtered.length === items.length) return false;
  saveRegistry(filtered);

  const dir = getDeploymentDir(id);
  const bdir = getBackupsDir(id);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(bdir, { recursive: true, force: true });
  } catch {
    // ignore cleanup errors
  }
  getState().logs.delete(id);
  return true;
}

export function getLogs(id: string): LogLine[] {
  ensureInitialized();
  return getState().logs.get(id) ?? [];
}

export function clearLogs(id: string) {
  getState().logs.set(id, []);
}

export function startDeployment(id: string): DeploymentSummary | null {
  const rec = loadRegistry().find((r) => r.id === id);
  if (!rec) return null;

  const state = getState();
  const existing = state.processes.get(id);
  if (existing && existing.status === "online") {
    return toSummary(rec);
  }

  const cwd = getDeploymentDir(id);
  fs.mkdirSync(cwd, { recursive: true });
  syncEnvFile(id, rec.env);

  let effectiveCmd = rec.startupCmd.trim();
  const pyMatch = effectiveCmd.match(/^(python3?|py)\s+([^\s]+\.py)\b/i);
  const nodeMatch = effectiveCmd.match(/^node\s+([^\s]+\.(?:m|c)?js)\b/i);

  // On Linux, fall back to python3 if `python` binary is not on PATH
  if (pyMatch && process.platform !== "win32" && pyMatch[1].toLowerCase() === "python") {
    const hasPython = spawnSync("which", ["python"], { stdio: "ignore" }).status === 0;
    const hasPython3 = spawnSync("which", ["python3"], { stdio: "ignore" }).status === 0;
    if (!hasPython && hasPython3) {
      effectiveCmd = effectiveCmd.replace(/^python\b/i, "python3");
    }
  }

  if (pyMatch && !fs.existsSync(path.join(cwd, pyMatch[2]))) {
    const candidates = ["run_all.py", "bot.py", "app.py", "main.py", "run.py", "server.py"];
    const rootPy = fs
      .readdirSync(cwd, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".py"))
      .map((e) => e.name);
    const found =
      candidates.find((c) => fs.existsSync(path.join(cwd, c))) ||
      (rootPy.length === 1 ? rootPy[0] : null);
    if (found) {
      effectiveCmd = `${pyMatch[1]} ${found}`;
      pushLog(
        id,
        "WARN",
        `Entry file "${pyMatch[2]}" not found — auto-detected "${found}". Update Startup Command in Settings to make it permanent.`
      );
    }
  } else if (nodeMatch && !fs.existsSync(path.join(cwd, nodeMatch[1]))) {
    const candidates = ["index.js", "bot.js", "app.js", "server.js", "main.js"];
    const rootJs = fs
      .readdirSync(cwd, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith(".js"))
      .map((e) => e.name);
    const found =
      candidates.find((c) => fs.existsSync(path.join(cwd, c))) ||
      (rootJs.length === 1 ? rootJs[0] : null);
    if (found) {
      effectiveCmd = `node ${found}`;
      pushLog(
        id,
        "WARN",
        `Entry file "${nodeMatch[1]}" not found — auto-detected "${found}". Update Startup Command in Settings to make it permanent.`
      );
    }
  }

  const envMap: NodeJS.ProcessEnv = { ...process.env, PYTHONUNBUFFERED: "1" };
  for (const v of rec.env) {
    if (v.key) envMap[v.key] = v.value;
  }

  pushLog(id, "INFO", `Starting command: ${effectiveCmd}`);

  const proc = spawn(effectiveCmd, {
    cwd,
    env: envMap,
    shell: true,
    windowsHide: true,
  });

  const entry: RunningProcess = {
    proc,
    startedAt: Date.now(),
    pid: proc.pid ?? null,
    status: "online",
  };
  state.processes.set(id, entry);

  pushLog(id, "READY", `Process spawned (PID: ${proc.pid ?? "unknown"})`);

  proc.stdout?.on("data", (buf: Buffer) => {
    pushLog(id, "STDOUT", buf.toString("utf8"));
  });

  proc.stderr?.on("data", (buf: Buffer) => {
    pushLog(id, "STDERR", buf.toString("utf8"));
  });

  proc.on("error", (err) => {
    pushLog(id, "ERROR", `Process error: ${err.message}`);
  });

  proc.on("exit", (code, signal) => {
    const current = state.processes.get(id);
    if (current && current.proc === proc) {
      state.processes.delete(id);
    }
    pushLog(
      id,
      code === 0 || signal === "SIGTERM" ? "WARN" : "ERROR",
      `Process exited (code=${code ?? "null"}, signal=${signal ?? "none"})`
    );
  });

  return toSummary(rec);
}

export function stopDeployment(id: string): DeploymentSummary | null {
  const rec = loadRegistry().find((r) => r.id === id);
  const state = getState();
  const running = state.processes.get(id);

  if (running) {
    pushLog(id, "WARN", `Stopping process (PID: ${running.pid ?? "unknown"})...`);
    try {
      if (process.platform === "win32" && running.pid) {
        spawnSync("taskkill", ["/pid", String(running.pid), "/T", "/F"], {
          windowsHide: true,
          stdio: "ignore",
        });
      } else {
        running.proc.kill("SIGTERM");
      }
    } catch {
      try {
        running.proc.kill();
      } catch {
        // ignore
      }
    }
    state.processes.delete(id);
  }

  return rec ? toSummary(rec) : null;
}

export async function restartDeployment(id: string): Promise<DeploymentSummary | null> {
  const rec = loadRegistry().find((r) => r.id === id);
  if (!rec) return null;
  stopDeployment(id);
  await new Promise((r) => setTimeout(r, 700));
  return startDeployment(id);
}

export function sendAppInput(id: string, input: string): boolean {
  const running = getState().processes.get(id);
  if (!running || !running.proc.stdin) {
    pushLog(id, "WARN", "Cannot send app input: deployment is not running.");
    return false;
  }
  pushLog(id, "CMD", `[STDIN] > ${input}`);
  running.proc.stdin.write(input + "\n");
  return true;
}

export function runShellCommand(id: string, command: string): boolean {
  const rec = loadRegistry().find((r) => r.id === id);
  if (!rec) return false;
  const cwd = getDeploymentDir(id);
  fs.mkdirSync(cwd, { recursive: true });

  pushLog(id, "CMD", `[SHELL] $ ${command}`);
  const envMap: NodeJS.ProcessEnv = { ...process.env };
  for (const v of rec.env) {
    if (v.key) envMap[v.key] = v.value;
  }

  const sh = spawn(command, { cwd, env: envMap, shell: true, windowsHide: true });
  sh.stdout?.on("data", (buf: Buffer) => pushLog(id, "STDOUT", buf.toString("utf8")));
  sh.stderr?.on("data", (buf: Buffer) => pushLog(id, "STDERR", buf.toString("utf8")));
  sh.on("error", (err) => pushLog(id, "ERROR", `Shell error: ${err.message}`));
  sh.on("exit", (code) => {
    pushLog(id, code === 0 ? "INFO" : "WARN", `Shell command finished (exit ${code ?? "null"})`);
  });
  return true;
}

/* ---------- FILE MANAGER ---------- */

export function listFiles(id: string, subPath = ""): FileItem[] {
  const baseDir = getDeploymentDir(id);
  fs.mkdirSync(baseDir, { recursive: true });
  const targetDir = safeResolve(baseDir, subPath);
  if (!fs.existsSync(targetDir)) return [];

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const items: FileItem[] = [];

  for (const entry of entries) {
    if (entry.name === ".novahost.log") continue;
    const full = path.join(targetDir, entry.name);
    const rel = path.relative(baseDir, full).replace(/\\/g, "/");
    try {
      const st = fs.statSync(full);
      const isDir = entry.isDirectory();
      let childCount: number | undefined;
      if (isDir) {
        try {
          childCount = fs.readdirSync(full).length;
        } catch {
          childCount = 0;
        }
      }
      items.push({
        name: entry.name,
        path: rel,
        isDir,
        sizeBytes: isDir ? 0 : st.size,
        sizeLabel: isDir ? `${childCount ?? 0} items` : formatBytes(st.size),
        modifiedAt: st.mtime.toISOString(),
        childCount,
      });
    } catch {
      // ignore
    }
  }

  return items.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function readFileContent(id: string, relPath: string): { path: string; content: string; sizeBytes: number } {
  const baseDir = getDeploymentDir(id);
  const target = safeResolve(baseDir, relPath);
  const st = fs.statSync(target);
  if (st.size > 2 * 1024 * 1024) {
    throw new Error("File is too large to edit in browser (> 2 MB)");
  }
  return {
    path: relPath,
    content: fs.readFileSync(target, "utf8"),
    sizeBytes: st.size,
  };
}

export function writeFileContent(id: string, relPath: string, content: string | Buffer) {
  const baseDir = getDeploymentDir(id);
  const target = safeResolve(baseDir, relPath);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

export function createFolder(id: string, relPath: string) {
  const baseDir = getDeploymentDir(id);
  const target = safeResolve(baseDir, relPath);
  fs.mkdirSync(target, { recursive: true });
}

export function deleteFileOrFolder(id: string, relPath: string) {
  const baseDir = getDeploymentDir(id);
  const target = safeResolve(baseDir, relPath);
  if (target === path.resolve(baseDir)) {
    throw new Error("Cannot delete deployment root");
  }
  fs.rmSync(target, { recursive: true, force: true });
}

/* ---------- BACKUPS ---------- */

function copyDirRecursive(src: string, dst: string) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".novahost.log") continue;
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

export function createBackup(id: string): BackupEntry | null {
  const items = loadRegistry();
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return null;

  const src = getDeploymentDir(id);
  const bkId = `bk-${Date.now().toString(36)}`;
  const dst = path.join(getBackupsDir(id), bkId);
  copyDirRecursive(src, dst);
  const stats = calcDirStats(dst);
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");

  const entry: BackupEntry = {
    id: bkId,
    name: `backup-${stamp.replace(" ", "_")}`,
    createdAt: stamp,
    sizeBytes: stats.sizeBytes,
    sizeLabel: formatBytes(stats.sizeBytes),
  };

  items[idx].backups.unshift(entry);
  saveRegistry(items);
  pushLog(id, "READY", `Created real backup snapshot: ${entry.name} (${entry.sizeLabel})`);
  return entry;
}

export function restoreBackup(id: string, backupId: string): boolean {
  const items = loadRegistry();
  const rec = items.find((r) => r.id === id);
  if (!rec) return false;
  const src = path.join(getBackupsDir(id), backupId);
  if (!fs.existsSync(src)) return false;

  stopDeployment(id);
  const dst = getDeploymentDir(id);
  // Clear current files (except .novahost.log)
  for (const entry of fs.readdirSync(dst)) {
    if (entry === ".novahost.log") continue;
    fs.rmSync(path.join(dst, entry), { recursive: true, force: true });
  }
  copyDirRecursive(src, dst);
  pushLog(id, "READY", `Restored backup ${backupId} successfully.`);
  return true;
}

export function deleteBackup(id: string, backupId: string): boolean {
  const items = loadRegistry();
  const idx = items.findIndex((r) => r.id === id);
  if (idx === -1) return false;
  items[idx].backups = items[idx].backups.filter((b) => b.id !== backupId);
  saveRegistry(items);
  fs.rmSync(path.join(getBackupsDir(id), backupId), { recursive: true, force: true });
  return true;
}
