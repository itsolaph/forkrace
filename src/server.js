import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ForkRaceOrchestrator } from "./archil-orchestrator.js";
import { AVAILABLE_MODELS, DEFAULT_RACERS, SCENARIOS } from "./scenarios.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");

// Load .env without external dependency
function loadEnv() {
  const envPath = path.join(ROOT, ".env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnv();

const orchestrator = new ForkRaceOrchestrator();
const PORT = Number(process.env.PORT || 4321);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const pathname = url.pathname;

  try {
    // SSE live telemetry stream
    if (pathname === "/api/events" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(`data: ${JSON.stringify({ event: "connected", ts: Date.now() })}\n\n`);
      const unsub = orchestrator.subscribe((packet) => {
        res.write(`data: ${JSON.stringify(packet)}\n\n`);
      });
      const keepAlive = setInterval(() => res.write(": keepalive\n\n"), 15000);
      req.on("close", () => {
        clearInterval(keepAlive);
        unsub();
      });
      return;
    }

    // Config & scenarios
    if (pathname === "/api/config" && req.method === "GET") {
      const scenarios = Object.values(SCENARIOS).map((s) => ({
        id: s.id,
        title: s.title,
        subtitle: s.subtitle,
        targetFile: s.targetFile,
        testFile: s.testFile,
        sourceCode: s.files[s.targetFile],
        testCode: s.files[s.testFile],
      }));
      sendJson(res, 200, { scenarios, defaultRacers: DEFAULT_RACERS, availableModels: AVAILABLE_MODELS });
      return;
    }

    // Live status (ledger disk, golden bases, recent races)
    if (pathname === "/api/status" && req.method === "GET") {
      const status = await orchestrator.getStatus();
      sendJson(res, 200, status);
      return;
    }

    // Warm up Golden Base Sandbox for a scenario
    if (pathname === "/api/base/warm" && req.method === "POST") {
      const body = await readBody(req);
      const entry = await orchestrator.ensureGoldenBase(body.scenarioId || "checkout-engine", Boolean(body.forceRebuild));
      sendJson(res, 200, {
        sandboxId: entry.sandbox.id,
        name: entry.sandbox.name,
        status: entry.sandbox.status,
        checkpoint: entry.sandbox.checkpoint,
        baseline: entry.baseline,
        warmupMs: entry.warmupMs,
        pauseMs: entry.pauseMs,
      });
      return;
    }

    // Start a parallel ForkRace!
    if (pathname === "/api/race" && req.method === "POST") {
      const body = await readBody(req);
      const racers = Array.isArray(body.racers) && body.racers.length ? body.racers : DEFAULT_RACERS;
      const race = await orchestrator.startRace({
        scenarioId: body.scenarioId || "checkout-engine",
        racers,
        customInstruction: body.customInstruction || "",
      });
      sendJson(res, 202, race);
      return;
    }

    // Freeze all losing sandboxes in a race ($0 compute)
    if (pathname.startsWith("/api/race/") && pathname.endsWith("/freeze-losers") && req.method === "POST") {
      const raceId = pathname.split("/")[3];
      const race = await orchestrator.freezeLosers(raceId);
      sendJson(res, 200, race);
      return;
    }

    // Verify winner directly on durable Archil Disk via fresh serverless disk.exec()
    if (pathname.startsWith("/api/race/") && pathname.endsWith("/verify-disk") && req.method === "POST") {
      const raceId = pathname.split("/")[3];
      const result = await orchestrator.verifyWinnerOnDisk(raceId);
      sendJson(res, 200, result);
      return;
    }

    // Pause or resume an individual lane sandbox
    if (pathname.startsWith("/api/race/") && pathname.includes("/lane/") && req.method === "POST") {
      const parts = pathname.split("/");
      const raceId = parts[3];
      const laneId = parts[5];
      const action = parts[6]; // pause | resume
      const race = await orchestrator.toggleSandboxPause(raceId, laneId, action);
      sendJson(res, 200, race);
      return;
    }

    // Same-origin live preview proxy to each fork's real exposed Archil HTTPS port
    if (pathname.startsWith("/api/preview/") && req.method === "GET") {
      const parts = pathname.split("/");
      const raceId = parts[3];
      const laneId = parts[4];
      const proxied = await orchestrator.proxyLanePreview(raceId, laneId);
      res.writeHead(proxied.status, { "Content-Type": "text/html; charset=utf-8" });
      res.end(proxied.html);
      return;
    }

    // Durable Archil Disk ledger browser
    if (pathname === "/api/disk/list" && req.method === "GET") {
      const data = await orchestrator.listDiskLedger();
      sendJson(res, 200, data);
      return;
    }

    if (pathname === "/api/disk/object" && req.method === "GET") {
      const key = url.searchParams.get("key");
      if (!key) {
        sendJson(res, 400, { error: "Missing key query parameter" });
        return;
      }
      const content = await orchestrator.readDiskObject(key);
      sendJson(res, 200, { key, content });
      return;
    }

    // Cleanup sandboxes (keeps durable disk intact!)
    if (pathname === "/api/cleanup" && req.method === "POST") {
      const result = await orchestrator.cleanupSandboxes();
      sendJson(res, 200, result);
      return;
    }

    // Static assets from /public
    let filePath = path.join(PUBLIC_DIR, pathname === "/" ? "index.html" : pathname);
    filePath = path.normalize(filePath);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    console.error("[HTTP ERROR]", pathname, err);
    sendJson(res, 500, { error: err.message || "Internal error" });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`\n🏁 ForkRace running at http://127.0.0.1:${PORT}`);
  console.log(`   Archil Region: ${orchestrator.region}`);
});
