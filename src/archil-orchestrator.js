import { Archil } from "disk";
import { computeDiff } from "./diff.js";
import { generatePatch } from "./nous-client.js";
import { SCENARIOS } from "./scenarios.js";

const LEDGER_DISK_NAME = "forkrace-ledger";
const BASE_IMAGE = "node:22-slim";

function parseNodeTestOutput(stdout, stderr, exitCode) {
  const combined = `${stdout || ""}\n${stderr || ""}`;
  // Supports both Node 22 TAP ("# pass 10") and Node 24 spec reporter ("ℹ pass 10")
  const passMatch = combined.match(/(?:#|ℹ)\s*pass\s+(\d+)/i);
  const failMatch = combined.match(/(?:#|ℹ)\s*fail\s+(\d+)/i);
  const testsMatch = combined.match(/(?:#|ℹ)\s*tests\s+(\d+)/i);

  const passed = passMatch ? Number(passMatch[1]) : 0;
  const failed = failMatch ? Number(failMatch[1]) : exitCode === 0 ? 0 : 1;
  const total = testsMatch ? Number(testsMatch[1]) : passed + failed || 10;
  const allPassed = exitCode === 0 && failed === 0 && passed > 0;

  return { passed, failed, total, allPassed, output: combined.trim() };
}

function shellEscapeBase64Write(files) {
  const cmds = ["mkdir -p /app/src /app/test"];
  for (const [relPath, content] of Object.entries(files)) {
    const b64 = Buffer.from(content, "utf8").toString("base64");
    cmds.push(`printf '%s' '${b64}' | base64 -d > '/app/${relPath}'`);
  }
  return cmds.join(" && ");
}

async function waitForPreview(url, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (r.ok) {
        return await r.json();
      }
    } catch {
      // retry until server binds
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  return null;
}

export class ForkRaceOrchestrator {
  constructor() {
    this.apiKey = process.env.ARCHIL_API_KEY;
    this.region = process.env.ARCHIL_REGION || "aws-us-east-1";
    if (!this.apiKey) {
      throw new Error("ARCHIL_API_KEY is missing. Add it to .env");
    }
    this.client = new Archil({ apiKey: this.apiKey, region: this.region });
    this.ledgerDisk = null;
    this.goldenBases = new Map(); // scenarioId -> { sandbox, baseline, seededAt, previewUrl, previewProc }
    this.activeRaces = new Map(); // raceId -> raceState
    this.raceSandboxes = new Map(); // sandboxId -> { sandbox, previewProc }
    this.subscribers = new Set(); // SSE response writers
  }

  subscribe(sendFn) {
    this.subscribers.add(sendFn);
    return () => this.subscribers.delete(sendFn);
  }

  emit(event, payload) {
    const packet = { event, ts: Date.now(), ...payload };
    for (const send of this.subscribers) {
      try {
        send(packet);
      } catch {
        this.subscribers.delete(send);
      }
    }
  }

  async ensureLedgerDisk() {
    if (this.ledgerDisk) return this.ledgerDisk;
    const disks = await this.client.disks.list();
    const existing = disks.find((d) => d.name === LEDGER_DISK_NAME);
    if (existing) {
      this.ledgerDisk = existing;
      return existing;
    }
    const { disk } = await this.client.disks.create({ name: LEDGER_DISK_NAME });
    this.ledgerDisk = disk;
    return disk;
  }

  async getStatus() {
    const disk = await this.ensureLedgerDisk();
    const bases = {};
    for (const [sid, entry] of this.goldenBases.entries()) {
      bases[sid] = {
        sandboxId: entry.sandbox.id,
        name: entry.sandbox.name,
        status: entry.sandbox.status,
        checkpoint: entry.sandbox.checkpoint || null,
        baseline: entry.baseline,
        warmupMs: entry.warmupMs,
        previewUrl: entry.previewUrl,
      };
    }
    const races = Array.from(this.activeRaces.values())
      .map((r) => this.serializeRace(r))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 10);

    return {
      region: this.region,
      ledgerDisk: { id: disk.id, name: disk.name, region: disk.region },
      bases,
      races,
    };
  }

  serializeRace(race) {
    return {
      raceId: race.raceId,
      scenarioId: race.scenarioId,
      scenarioTitle: race.scenarioTitle,
      customInstruction: race.customInstruction,
      status: race.status,
      startedAt: race.startedAt,
      finishedAt: race.finishedAt,
      baseSandboxId: race.baseSandboxId,
      baseCheckpoint: race.baseCheckpoint,
      pauseBaseMs: race.pauseBaseMs,
      parallelForkWallMs: race.parallelForkWallMs,
      winnerLaneId: race.winnerLaneId,
      diskPrefix: race.diskPrefix,
      diskVerification: race.diskVerification || null,
      lanes: race.lanes.map((l) => ({
        id: l.id,
        lab: l.lab,
        model: l.model,
        persona: l.persona,
        strategy: l.strategy,
        color: l.color,
        status: l.status,
        sandboxId: l.sandboxId,
        sandboxState: l.sandboxState,
        forkMs: l.forkMs,
        llmMs: l.llmMs,
        testMs: l.testMs,
        totalMs: l.totalMs,
        egressBlocked: l.egressBlocked,
        egressDetail: l.egressDetail,
        diagnosis: l.diagnosis,
        costUsd: l.costUsd,
        passed: l.passed,
        failed: l.failed,
        total: l.total,
        allPassed: l.allPassed,
        testOutput: l.testOutput,
        diff: l.diff,
        previewUrl: l.previewUrl,
        vmHost: l.vmHost,
        vmPid: l.vmPid,
        error: l.error,
        isWinner: l.id === race.winnerLaneId,
        pauseMs: l.pauseMs,
      })),
    };
  }

  /**
   * Create (or reuse) a warm Golden Base Sandbox for a scenario, verify baseline failing tests,
   * and pause it into a reusable warm checkpoint ready for millisecond parallel forks.
   */
  async ensureGoldenBase(scenarioId, forceRebuild = false) {
    const scenario = SCENARIOS[scenarioId];
    if (!scenario) throw new Error(`Unknown scenario: ${scenarioId}`);

    const existing = this.goldenBases.get(scenarioId);
    if (existing && !forceRebuild) {
      try {
        await existing.sandbox.refresh();
        if (existing.sandbox.status === "paused" || existing.sandbox.status === "running") {
          return existing;
        }
      } catch {
        this.goldenBases.delete(scenarioId);
      }
    }

    if (existing && forceRebuild) {
      try {
        await existing.sandbox.delete();
      } catch {}
      this.goldenBases.delete(scenarioId);
    }

    const t0 = Date.now();
    this.emit("base_status", { scenarioId, phase: "creating", message: "Booting Golden Base Firecracker microVM (egress: deny)..." });

    const sandbox = await this.client.sandboxes.create({
      name: `forkrace-base-${scenarioId}-${Date.now().toString(36)}`,
      baseImage: BASE_IMAGE,
      vcpuCount: 1,
      memSizeMiB: 1024,
      network: { egress: { default: "deny" } },
      idleTtlSeconds: 1800,
      labels: { app: "forkrace", role: "golden-base", scenario: scenarioId },
    });

    this.emit("base_status", {
      scenarioId,
      phase: "seeding",
      sandboxId: sandbox.id,
      message: `Seeding ${scenario.title} into microVM root filesystem...`,
    });

    const seedRes = await sandbox.exec(shellEscapeBase64Write(scenario.files));
    if (seedRes.exitCode !== 0) {
      throw new Error(`Failed to seed base sandbox: ${seedRes.stderr}`);
    }

    // Run baseline test suite to confirm exact failing tests before racing
    const testRes = await sandbox.exec(scenario.testCommand, { cwd: "/app", timeoutSeconds: 30 });
    const baseline = parseNodeTestOutput(testRes.stdout, testRes.stderr, testRes.exitCode);

    // Pause base sandbox once to create a clean warm checkpoint for zero-contention parallel forks
    this.emit("base_status", {
      scenarioId,
      phase: "pausing",
      sandboxId: sandbox.id,
      baseline,
      message: `Baseline verified (${baseline.passed}/${baseline.total} passing). Freezing warm checkpoint...`,
    });

    const pauseT0 = Date.now();
    await sandbox.pause();
    const pauseMs = Date.now() - pauseT0;

    const entry = {
      sandbox,
      baseline,
      warmupMs: Date.now() - t0,
      pauseMs,
      previewUrl: null,
    };
    this.goldenBases.set(scenarioId, entry);

    this.emit("base_status", {
      scenarioId,
      phase: "ready",
      sandboxId: sandbox.id,
      checkpoint: sandbox.checkpoint,
      baseline,
      warmupMs: entry.warmupMs,
      pauseMs,
      message: `Golden Base frozen (${sandbox.checkpoint}). Ready for parallel forks!`,
    });

    return entry;
  }

  /**
   * Launch a full multi-model ForkRace on parallel Archil sandbox forks.
   */
  async startRace({ scenarioId = "checkout-engine", racers, customInstruction = "" }) {
    const scenario = SCENARIOS[scenarioId];
    if (!scenario) throw new Error(`Unknown scenario: ${scenarioId}`);
    if (!Array.isArray(racers) || racers.length === 0) {
      throw new Error("At least 1 racer must be provided.");
    }

    const disk = await this.ensureLedgerDisk();
    const raceId = `race-${Date.now().toString(36)}`;

    const race = {
      raceId,
      scenarioId,
      scenarioTitle: scenario.title,
      customInstruction,
      status: "preparing",
      startedAt: Date.now(),
      finishedAt: null,
      baseSandboxId: null,
      baseCheckpoint: null,
      pauseBaseMs: 0,
      parallelForkWallMs: 0,
      winnerLaneId: null,
      diskPrefix: `races/${raceId}`,
      diskVerification: null,
      lanes: racers.map((r, idx) => ({
        id: r.id || `lane-${idx + 1}`,
        lab: r.lab,
        model: r.model,
        persona: r.persona || `Agent #${idx + 1}`,
        strategy: r.strategy || "Fix all failing tests cleanly.",
        color: r.color || ["#10b981", "#f59e0b", "#3b82f6", "#a855f7"][idx % 4],
        status: "queued",
        sandboxId: null,
        sandboxState: "pending",
        forkMs: null,
        llmMs: null,
        testMs: null,
        totalMs: null,
        egressBlocked: null,
        egressDetail: null,
        diagnosis: null,
        costUsd: null,
        passed: 0,
        failed: 0,
        total: 10,
        allPassed: false,
        testOutput: "",
        code: null,
        diff: null,
        previewUrl: null,
        vmHost: null,
        vmPid: null,
        error: null,
        pauseMs: null,
      })),
    };

    this.activeRaces.set(raceId, race);
    this.emit("race_started", { race: this.serializeRace(race) });

    // Run asynchronously so POST /api/race returns raceId immediately while SSE streams live progress
    this._executeRace(race, scenario, disk).catch((err) => {
      race.status = "failed";
      race.finishedAt = Date.now();
      this.emit("race_error", { raceId, error: err.message, race: this.serializeRace(race) });
    });

    return this.serializeRace(race);
  }

  async _executeRace(race, scenario, disk) {
    // 1. Ensure Golden Base Sandbox is warmed & paused
    const baseEntry = await this.ensureGoldenBase(scenario.id);
    if (baseEntry.sandbox.status === "running") {
      const p0 = Date.now();
      await baseEntry.sandbox.pause();
      race.pauseBaseMs = Date.now() - p0;
    } else {
      race.pauseBaseMs = baseEntry.pauseMs || 0;
    }

    race.baseSandboxId = baseEntry.sandbox.id;
    race.baseCheckpoint = baseEntry.sandbox.checkpoint || "warm-checkpoint";
    race.status = "forking";
    for (const lane of race.lanes) {
      lane.status = "forking";
      lane.total = baseEntry.baseline.total;
    }
    this.emit("race_update", { race: this.serializeRace(race), message: `Forking Golden Base ×${race.lanes.length} in parallel...` });

    // 2. Fork Golden Base N times in PARALLEL!
    const forkWallT0 = Date.now();
    const forkedMap = new Map();

    await Promise.all(
      race.lanes.map(async (lane) => {
        const f0 = Date.now();
        try {
          const forkSandbox = await baseEntry.sandbox.fork({
            name: `${race.raceId}-${lane.id}`,
            labels: {
              app: "forkrace",
              race: race.raceId,
              lane: lane.id,
              lab: lane.lab.toLowerCase(),
            },
          });
          lane.forkMs = Date.now() - f0;
          lane.sandboxId = forkSandbox.id;
          lane.sandboxState = forkSandbox.status;
          lane.status = "racing";
          forkedMap.set(lane.id, forkSandbox);
          this.raceSandboxes.set(forkSandbox.id, { sandbox: forkSandbox, previewProc: null });
          this.emit("lane_update", {
            raceId: race.raceId,
            laneId: lane.id,
            phase: "forked",
            race: this.serializeRace(race),
          });
        } catch (err) {
          lane.status = "error";
          lane.error = `Fork failed: ${err.message}`;
          this.emit("lane_update", { raceId: race.raceId, laneId: lane.id, phase: "error", race: this.serializeRace(race) });
        }
      })
    );

    race.parallelForkWallMs = Date.now() - forkWallT0;
    race.status = "racing";
    this.emit("race_update", {
      race: this.serializeRace(race),
      message: `All ${forkedMap.size} Firecracker microVMs forked in ${race.parallelForkWallMs}ms! Racing frontier models...`,
    });

    // 3. Race all forked sandboxes IN PARALLEL:
    //    (a) Probe egress firewall inside fork WHILE simultaneously generating patch from each lab's model via Nous
    //    (b) Apply patch inside isolated fork & run test suite
    //    (c) Boot live preview server on :3000 & expose public HTTPS preview URL
    await Promise.all(
      race.lanes.map(async (lane) => {
        const forkSandbox = forkedMap.get(lane.id);
        if (!forkSandbox) return;
        const laneT0 = Date.now();

        try {
          // Run egress firewall probe + Nous LLM call simultaneously!
          const egressProbePromise = forkSandbox
            .exec(
              `node -e "fetch('https://example.com',{signal:AbortSignal.timeout(1500)}).then(r=>console.log('ALLOWED:'+r.status)).catch(e=>console.log('BLOCKED:'+(e.cause?.code||e.name||e.message)))"`,
              { cwd: "/app", timeoutSeconds: 10 }
            )
            .catch((e) => ({ stdout: `BLOCKED:${e.message}`, stderr: "", exitCode: 0 }));

          const patchPromise = generatePatch({
            model: lane.model,
            lab: lane.lab,
            persona: lane.persona,
            strategy: lane.strategy,
            scenarioTitle: scenario.title,
            targetFile: scenario.targetFile,
            sourceCode: scenario.files[scenario.targetFile],
            testCode: scenario.files[scenario.testFile],
            baselineTestOutput: baseEntry.baseline.output,
            customInstruction: race.customInstruction,
          });

          const [egressRes, patchRes] = await Promise.all([egressProbePromise, patchPromise]);

          const egressOut = (egressRes.stdout || "").trim();
          lane.egressBlocked = egressOut.startsWith("BLOCKED");
          lane.egressDetail = egressOut || "BLOCKED:egress-deny";

          lane.llmMs = patchRes.llmMs;
          lane.diagnosis = patchRes.diagnosis;
          lane.costUsd = patchRes.costUsd;
          lane.code = patchRes.code;
          lane.diff = computeDiff(scenario.files[scenario.targetFile], patchRes.code, scenario.targetFile);
          lane.status = "testing";
          this.emit("lane_update", { raceId: race.raceId, laneId: lane.id, phase: "testing", race: this.serializeRace(race) });

          // Write patched target file inside this isolated fork and run test suite
          const testT0 = Date.now();
          const b64 = Buffer.from(patchRes.code, "utf8").toString("base64");
          const writeAndTest = await forkSandbox.exec(
            `printf '%s' '${b64}' | base64 -d > '/app/${scenario.targetFile}' && ${scenario.testCommand}`,
            { cwd: "/app", timeoutSeconds: 30 }
          );
          lane.testMs = Date.now() - testT0;

          const parsed = parseNodeTestOutput(writeAndTest.stdout, writeAndTest.stderr, writeAndTest.exitCode);
          lane.passed = parsed.passed;
          lane.failed = parsed.failed;
          lane.total = parsed.total;
          lane.allPassed = parsed.allPassed;
          lane.testOutput = parsed.output;
          lane.status = "previewing";
          this.emit("lane_update", { raceId: race.raceId, laneId: lane.id, phase: "previewing", race: this.serializeRace(race) });

          // Boot live preview web app on :3000 via sandbox.run() and expose HTTPS URL
          try {
            const previewProc = await forkSandbox.run("node server.js", {
              cwd: "/app",
              env: {
                FORKRACE_LANE: `${lane.lab} (${lane.persona})`,
                FORKRACE_MODEL: lane.model,
              },
            });
            const entry = this.raceSandboxes.get(forkSandbox.id);
            if (entry) entry.previewProc = previewProc;

            const host = await forkSandbox.exposePort(3000);
            const url = host.startsWith("http") ? host : `https://${host}`;
            const health = await waitForPreview(url, 6500);
            lane.previewUrl = url;
            if (health) {
              lane.vmHost = health.host;
              lane.vmPid = health.pid;
            }
          } catch (previewErr) {
            lane.previewUrl = null;
            lane.testOutput += `\n[preview note: ${previewErr.message}]`;
          }

          lane.totalMs = Date.now() - laneT0;
          lane.status = lane.allPassed ? "passed" : "failed";
          this.emit("lane_update", { raceId: race.raceId, laneId: lane.id, phase: "done", race: this.serializeRace(race) });
        } catch (err) {
          lane.totalMs = Date.now() - laneT0;
          lane.status = "error";
          lane.error = err.message;
          this.emit("lane_update", { raceId: race.raceId, laneId: lane.id, phase: "error", race: this.serializeRace(race) });
        }
      })
    );

    // 4. Rank lanes & pick winner:
    //    Priority: (1) allPassed, (2) passed desc, (3) smallest changedLines, (4) fastest totalMs
    const ranked = [...race.lanes]
      .filter((l) => l.status !== "error" && l.diff)
      .sort((a, b) => {
        if (a.allPassed !== b.allPassed) return a.allPassed ? -1 : 1;
        if (a.passed !== b.passed) return b.passed - a.passed;
        const aLines = a.diff?.changedLines ?? 9999;
        const bLines = b.diff?.changedLines ?? 9999;
        if (aLines !== bLines) return aLines - bLines;
        return (a.totalMs ?? 999999) - (b.totalMs ?? 999999);
      });

    if (ranked.length > 0 && ranked[0].passed > 0) {
      race.winnerLaneId = ranked[0].id;
    }

    // 5. Persist race summary, diffs, logs & winner app bundle to durable Archil Disk!
    this.emit("race_update", { race: this.serializeRace(race), message: "Writing telemetry, diffs & winner bundle to durable Archil Disk..." });
    await this._persistToArchilDisk(race, scenario, disk);

    // 6. Optionally auto-pause losing forks, or keep all 3 live previews running until user clicks "Accept Winner & Freeze Losers"
    if (race.autoPauseLosers) {
      await this.freezeLosers(race.raceId);
    }

    race.status = "completed";
    race.finishedAt = Date.now();
    this.emit("race_complete", { race: this.serializeRace(race) });
  }

  async freezeLosers(raceId) {
    const race = this.activeRaces.get(raceId);
    if (!race) throw new Error(`Race not found: ${raceId}`);
    const losers = race.lanes.filter((l) => l.id !== race.winnerLaneId && l.sandboxId && l.sandboxState === "running");
    await Promise.all(
      losers.map(async (lane) => {
        const entry = this.raceSandboxes.get(lane.sandboxId);
        const sb = entry?.sandbox || (await this.client.sandboxes.get(lane.sandboxId));
        const p0 = Date.now();
        try {
          await sb.pause();
          lane.sandboxState = "paused";
          lane.pauseMs = Date.now() - p0;
        } catch {
          // ignore if already paused/stopped
        }
      })
    );
    this.emit("race_update", {
      race: this.serializeRace(race),
      message: `Frozen ${losers.length} losing microVM(s) with sandbox.pause() ($0.00/hr compute, RAM & state intact).`,
    });
    return this.serializeRace(race);
  }

  async _persistToArchilDisk(race, scenario, disk) {
    const prefix = race.diskPrefix;
    const writes = [
      disk.putObject(`${prefix}/summary.json`, JSON.stringify(this.serializeRace(race), null, 2)),
    ];

    for (const lane of race.lanes) {
      if (lane.diff) {
        writes.push(disk.putObject(`${prefix}/${lane.id}/patch.diff`, lane.diff.unified));
      }
      if (lane.code) {
        writes.push(disk.putObject(`${prefix}/${lane.id}/patched.js`, lane.code));
      }
      if (lane.testOutput) {
        writes.push(disk.putObject(`${prefix}/${lane.id}/test-output.txt`, lane.testOutput));
      }
    }

    // Write full runnable winner bundle onto the durable Archil Disk for independent disk.exec() verification
    const winner = race.lanes.find((l) => l.id === race.winnerLaneId);
    if (winner && winner.code) {
      for (const [relPath, content] of Object.entries(scenario.files)) {
        const body = relPath === scenario.targetFile ? winner.code : content;
        writes.push(disk.putObject(`${prefix}/winner/${relPath}`, body));
      }
    }

    await Promise.all(writes);
  }

  /**
   * Independent durability proof: runs the winning patch directly from the durable Archil Disk
   * inside a brand-new stateless serverless microVM (`disk.exec`), proving files survive sandbox death!
   */
  async verifyWinnerOnDisk(raceId) {
    const race = this.activeRaces.get(raceId);
    if (!race) throw new Error(`Race not found: ${raceId}`);
    const scenario = SCENARIOS[race.scenarioId];
    const disk = await this.ensureLedgerDisk();

    const t0 = Date.now();
    const res = await disk.exec(`cd /mnt/archil/${race.diskPrefix}/winner && ${scenario.testCommand}`);
    const execMs = Date.now() - t0;
    const parsed = parseNodeTestOutput(res.stdout, res.stderr, res.exitCode);

    race.diskVerification = {
      verifiedAt: Date.now(),
      execMs,
      diskId: disk.id,
      diskName: disk.name,
      path: `/mnt/archil/${race.diskPrefix}/winner`,
      ...parsed,
    };

    this.emit("race_update", {
      race: this.serializeRace(race),
      message: `Fresh serverless disk.exec() verified winner in ${execMs}ms (${parsed.passed}/${parsed.total} pass)!`,
    });
    return race.diskVerification;
  }

  async toggleSandboxPause(raceId, laneId, action) {
    const race = this.activeRaces.get(raceId);
    if (!race) throw new Error(`Race not found: ${raceId}`);
    const lane = race.lanes.find((l) => l.id === laneId);
    if (!lane || !lane.sandboxId) throw new Error(`Lane sandbox not found: ${laneId}`);

    const entry = this.raceSandboxes.get(lane.sandboxId);
    const sb = entry?.sandbox || (await this.client.sandboxes.get(lane.sandboxId));
    const t0 = Date.now();

    if (action === "pause") {
      await sb.pause();
      lane.sandboxState = "paused";
      lane.pauseMs = Date.now() - t0;
    } else if (action === "resume") {
      await sb.resume();
      lane.sandboxState = "running";
      // Re-expose port if needed and wait for preview
      if (lane.previewUrl) {
        await waitForPreview(lane.previewUrl, 4000);
      }
    }

    this.emit("lane_update", { raceId, laneId, phase: action, race: this.serializeRace(race) });
    return this.serializeRace(race);
  }

  async listDiskLedger() {
    const disk = await this.ensureLedgerDisk();
    const res = await disk.listObjects("races/", { recursive: true });
    const objects = (res.objects || [])
      .map((o) => ({
        key: o.key,
        size: o.size,
        lastModified: o.lastModified,
      }))
      .sort((a, b) => b.key.localeCompare(a.key));
    return { diskId: disk.id, diskName: disk.name, objects };
  }

  async proxyLanePreview(raceId, laneId) {
    const race = this.activeRaces.get(raceId);
    if (!race) return { status: 404, html: "Race not found" };
    const lane = race.lanes.find((l) => l.id === laneId);
    if (!lane || !lane.previewUrl) return { status: 404, html: "Preview not ready" };
    const resp = await fetch(lane.previewUrl, { signal: AbortSignal.timeout(5000) });
    const html = await resp.text();
    return { status: resp.status, html };
  }

  async readDiskObject(key) {
    const disk = await this.ensureLedgerDisk();
    const bytes = await disk.getObject(key);
    return Buffer.from(bytes).toString("utf8");
  }

  async cleanupSandboxes() {
    const deleted = [];
    for (const [id, entry] of this.raceSandboxes.entries()) {
      try {
        await entry.sandbox.delete();
        deleted.push(id);
      } catch {}
    }
    this.raceSandboxes.clear();

    for (const [sid, entry] of this.goldenBases.entries()) {
      try {
        await entry.sandbox.delete();
        deleted.push(entry.sandbox.id);
      } catch {}
      this.goldenBases.delete(sid);
    }

    // Update statuses in active races
    for (const race of this.activeRaces.values()) {
      for (const lane of race.lanes) {
        if (deleted.includes(lane.sandboxId)) {
          lane.sandboxState = "deleted";
        }
      }
    }

    this.emit("cleanup_done", { deletedCount: deleted.length });
    return { deleted };
  }
}
