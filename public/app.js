const state = {
  scenarios: [],
  availableModels: [],
  racers: [],
  selectedScenarioId: "checkout-engine",
  bases: {},
  currentRace: null,
  activeTabs: {}, // laneId -> "preview" | "diff" | "logs"
  ledgerDisk: null,
};

const $ = (id) => document.getElementById(id);

function esc(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function logEvent(msg, level = "") {
  const el = $("eventLog");
  const now = new Date().toLocaleTimeString("en-GB", { hour12: false });
  const div = document.createElement("div");
  div.className = `log-line ${level}`;
  div.innerHTML = `<span class="ts">[${now}]</span>${esc(msg)}`;
  el.prepend(div);
}

function fmtMs(ms) {
  if (ms == null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${ms}ms`;
}

function fmtCompactMs(ms) {
  if (ms == null) return "—";
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`;
}

function shortId(id = "") {
  if (!id) return "—";
  if (id.startsWith("dsk-")) return `dsk-…${id.slice(-6)}`;
  if (id.length > 14) return `${id.slice(0, 6)}…${id.slice(-6)}`;
  return id;
}

function renderDiffHtml(unified = "") {
  return unified
    .split("\n")
    .map((line) => {
      if (line.startsWith("+") && !line.startsWith("+++")) return `<span class="diff-add">${esc(line)}</span>`;
      if (line.startsWith("-") && !line.startsWith("---")) return `<span class="diff-del">${esc(line)}</span>`;
      if (line.startsWith("@@")) return `<span class="diff-hunk">${esc(line)}</span>`;
      return `<span>${esc(line)}</span>\n`;
    })
    .join("");
}

function getScenario() {
  return state.scenarios.find((s) => s.id === state.selectedScenarioId) || state.scenarios[0];
}

function renderScenarioInfo() {
  const s = getScenario();
  if (!s) return;
  $("scenarioSubtitle").textContent = `${s.subtitle} · target: ${s.targetFile}`;
  renderBaseCard();
}

function renderBaseCard(override = null) {
  const base = override || state.bases[state.selectedScenarioId];
  const chip = $("baseStatusChip");
  const meta = $("baseMeta");

  if (!base) {
    chip.className = "status-chip chip-idle";
    chip.textContent = "NOT WARMED";
    meta.textContent = 'Click "Warm Golden Base" (or Start Race directly) to boot & pause the reusable checkpoint.';
    return;
  }

  if (base.phase && base.phase !== "ready") {
    chip.className = "status-chip chip-working";
    chip.textContent = base.phase.toUpperCase();
    meta.textContent = base.message || "Preparing Golden Base Firecracker microVM...";
    return;
  }

  chip.className = "status-chip chip-ready";
  chip.textContent = "PAUSED CHECKPOINT · READY";
  const b = base.baseline;
  const score = b ? `${b.passed}/${b.total} passing (${b.failed} failing)` : "seeded";
  meta.innerHTML = `sbx:<strong>${esc(shortId(base.sandboxId || ""))}</strong> · ckpt:<strong>${esc(
    base.checkpoint ? `${base.checkpoint.slice(0, 14)}…${base.checkpoint.slice(-10)}` : "warm"
  )}</strong> · baseline: <span style="color:#fca5a5">${esc(score)}</span>`;
}

function renderRacerPickers() {
  const wrap = $("racerPickers");
  wrap.innerHTML = "";
  state.racers.forEach((r, idx) => {
    const slot = document.createElement("div");
    slot.className = "racer-slot";
    const opts = state.availableModels
      .map(
        (m) =>
          `<option value="${esc(m.model)}" data-lab="${esc(m.lab)}" ${m.model === r.model ? "selected" : ""}>${esc(
            m.label
          )}</option>`
      )
      .join("");

    slot.innerHTML = `
      <div class="racer-slot-top">
        <span style="color:${esc(r.color)}">LANE ${idx + 1} · ${esc(r.persona)}</span>
        <span class="mono" style="color:#64748b;font-size:10px">${esc(r.lab)}</span>
      </div>
      <select data-lane-idx="${idx}">${opts}</select>
    `;
    slot.querySelector("select").addEventListener("change", (e) => {
      const sel = e.target.selectedOptions[0];
      state.racers[idx].model = e.target.value;
      state.racers[idx].lab = sel.dataset.lab;
      renderRacerPickers();
    });
    wrap.appendChild(slot);
  });
}

function laneChip(lane) {
  if (lane.sandboxState === "paused") return `<span class="status-chip chip-paused">❄ PAUSED · $0/hr</span>`;
  if (lane.sandboxState === "deleted") return `<span class="status-chip chip-idle">DELETED</span>`;
  if (lane.status === "passed") return `<span class="status-chip chip-ready">✓ PASSED</span>`;
  if (lane.status === "failed" || lane.status === "error") return `<span class="status-chip chip-fail">✕ ${lane.status.toUpperCase()}</span>`;
  return `<span class="status-chip chip-working">${esc(lane.status.toUpperCase())}…</span>`;
}

function renderRace() {
  const race = state.currentRace;
  if (!race) return;

  // Telemetry ribbon
  $("telemetryBar").classList.remove("hidden");
  $("statRaceId").textContent = race.raceId;
  $("statCheckpoint").textContent = race.baseCheckpoint ? race.baseCheckpoint.slice(0, 26) : "—";
  $("statForkWall").textContent = race.parallelForkWallMs ? `${fmtMs(race.parallelForkWallMs)} (parallel)` : "forking…";
  $("statDiskPrefix").textContent = race.diskPrefix;

  const hasRunningLoser = race.lanes.some((l) => !l.isWinner && l.sandboxId && l.sandboxState === "running");
  $("freezeLosersBtn").disabled = race.status !== "completed" || !hasRunningLoser;
  $("verifyDiskBtn").disabled = race.status !== "completed" || !race.winnerLaneId;
  $("downloadDiffBtn").disabled = race.status !== "completed" || !race.winnerLaneId;

  // Disk verification banner
  if (race.diskVerification) {
    const v = race.diskVerification;
    const banner = $("verifyBanner");
    banner.classList.remove("hidden");
    banner.style.borderColor = v.allPassed ? "rgba(16, 185, 129, 0.5)" : "rgba(239, 68, 68, 0.5)";
    banner.style.background = v.allPassed ? "rgba(16, 185, 129, 0.1)" : "rgba(239, 68, 68, 0.1)";
    banner.innerHTML = `
      <div>
        <div style="font-weight:800;color:${v.allPassed ? "#6ee7b7" : "#fca5a5"};font-size:14px">
          ${v.allPassed ? "⚡ DURABLE ARCHIL DISK VERIFICATION PASSED" : "✕ DISK VERIFICATION FAILED"} (${v.passed}/${v.total} TESTS in ${fmtMs(v.execMs)})
        </div>
        <div class="mono" style="font-size:11.5px;color:#cbd5e1;margin-top:3px">
          Fresh serverless <code>disk.exec()</code> mounted <strong>${esc(v.diskName)}</strong> (${esc(shortId(v.diskId))}) at <code>${esc(
      v.path
    )}</code> — winning code survives sandbox pause &amp; deletion!
        </div>
      </div>
      <span class="status-chip ${v.allPassed ? "chip-ready" : "chip-fail"}">${v.allPassed ? "DISK DURABILITY PROVEN" : "VERIFY FAILED"}</span>
    `;
  } else {
    $("verifyBanner").classList.add("hidden");
  }

  // Render 3-column grid (preserve existing DOM cards whose signature did not change to prevent iframe flicker)
  const grid = $("raceGrid");
  if (grid.dataset.raceId !== race.raceId) {
    grid.innerHTML = "";
    grid.dataset.raceId = race.raceId;
  }

  for (const lane of race.lanes) {
    const tab = state.activeTabs[lane.id] || "preview";
    const sig = JSON.stringify([
      lane.status,
      lane.sandboxId,
      lane.sandboxState,
      lane.forkMs,
      lane.llmMs,
      lane.testMs,
      lane.passed,
      lane.total,
      lane.isWinner,
      lane.previewUrl,
      lane.egressBlocked,
      lane.diagnosis,
      lane.diff?.changedLines,
      lane.error,
      tab,
    ]);

    const existingCard = grid.querySelector(`[data-lane-card="${lane.id}"]`);
    if (existingCard && existingCard.dataset.sig === sig) {
      continue;
    }

    const pct = lane.total ? Math.round((lane.passed / lane.total) * 100) : 0;
    const barColor = lane.allPassed ? "#10b981" : lane.status === "failed" || lane.status === "error" ? "#ef4444" : "#38bdf8";

    const card = document.createElement("article");
    card.dataset.laneCard = lane.id;
    card.dataset.sig = sig;
    card.className = `lane-card ${lane.isWinner ? "is-winner" : ""} ${
      lane.status === "failed" || lane.status === "error" ? "is-failed" : ""
    } ${lane.sandboxState === "paused" ? "is-paused" : ""}`;

    let viewportHtml = "";
    if (tab === "preview") {
      if (lane.previewUrl) {
        const proxySrc = `/api/preview/${encodeURIComponent(race.raceId)}/${encodeURIComponent(lane.id)}?s=${lane.sandboxState}`;
        viewportHtml = `
          <iframe class="lane-iframe" src="${proxySrc}"></iframe>
          ${
            lane.sandboxState === "paused"
              ? `<div class="paused-overlay">
                  <div class="big">❄ MICROVM FROZEN BY sandbox.pause()</div>
                  <div class="sub">RAM, process state &amp; root disk preserved at <strong>$0.00/hr compute</strong>. Resume anytime to inspect this branch.</div>
                  <button class="btn btn-amber btn-xs" data-action="resume" data-lane="${esc(lane.id)}">▶ Resume MicroVM</button>
                </div>`
              : ""
          }
        `;
      } else {
        viewportHtml = `
          <div class="paused-overlay" style="background:transparent">
            <div class="big" style="color:${lane.status === "error" ? "#fca5a5" : "#7dd3fc"}">
              ${lane.status === "error" ? "✕ Lane Errored" : `⏳ ${esc(lane.status.toUpperCase())}…`}
            </div>
            <div class="sub">${esc(lane.error || "Booting isolated Firecracker fork & live preview server on port 3000...")}</div>
          </div>
        `;
      }
    } else if (tab === "diff") {
      viewportHtml = `<div class="code-pane mono">${
        lane.diff ? renderDiffHtml(lane.diff.unified) : "Waiting for patch generation…"
      }</div>`;
    } else {
      viewportHtml = `<div class="code-pane mono">${esc(lane.testOutput || lane.error || "Waiting for test execution…")}</div>`;
    }

    const diffBadge = lane.diff ? `<span style="color:#6ee7b7">+${lane.diff.added}</span>/<span style="color:#fca5a5">-${lane.diff.removed}</span>` : "—";
    const egressBadge =
      lane.egressBlocked === true
        ? `<span style="color:#10b981">DENIED 🔒</span>`
        : lane.egressBlocked === false
        ? `<span style="color:#ef4444">OPEN</span>`
        : "probing…";

    card.innerHTML = `
      <div class="lane-head">
        <div class="lane-title-wrap">
          <div class="lane-lab">
            <span style="color:${esc(lane.color)}">${esc(lane.lab)}</span>
            <span style="font-size:12px;color:#94a3b8;font-weight:600">· ${esc(lane.persona)}</span>
            ${lane.isWinner ? `<span class="winner-crown">🏆 WINNER</span>` : ""}
          </div>
          <div class="lane-model">${esc(lane.model)}${lane.costUsd != null ? ` · $${lane.costUsd.toFixed(4)}` : ""}</div>
        </div>
        ${laneChip(lane)}
      </div>

      <div class="lane-metrics">
        <div class="metric-cell">
          <span class="metric-k">FORK LATENCY</span>
          <span class="metric-v" style="color:#38bdf8">${fmtMs(lane.forkMs)}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">LLM · TEST</span>
          <span class="metric-v">${fmtCompactMs(lane.llmMs)} · ${fmtCompactMs(lane.testMs)}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">DIFF SIZE</span>
          <span class="metric-v">${diffBadge}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">EGRESS</span>
          <span class="metric-v">${egressBadge}</span>
        </div>
      </div>

      <div class="lane-progress-wrap">
        <div class="score-row">
          <span style="color:${barColor}">${lane.passed} / ${lane.total} TESTS PASSING</span>
          <span class="mono" style="color:#94a3b8;font-size:11px">${lane.totalMs ? `total ${fmtMs(lane.totalMs)}` : ""}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;background:${barColor}"></div>
        </div>
        <div class="diagnosis">${esc(lane.diagnosis || (lane.status === "forking" ? "Forking Firecracker microVM from Golden Base checkpoint..." : "Generating repair patch via Nous Portal..."))}</div>
      </div>

      <div class="lane-tabs">
        <button class="lane-tab ${tab === "preview" ? "active" : ""}" data-tab="preview" data-lane="${esc(lane.id)}">🌐 Live Preview</button>
        <button class="lane-tab ${tab === "diff" ? "active" : ""}" data-tab="diff" data-lane="${esc(lane.id)}">± Unified Diff</button>
        <button class="lane-tab ${tab === "logs" ? "active" : ""}" data-tab="logs" data-lane="${esc(lane.id)}">🧪 Test Logs</button>
      </div>

      <div class="lane-viewport">${viewportHtml}</div>

      <div class="lane-foot">
        <span class="sbx-id">
          ${lane.sandboxId ? `sbx:${esc(shortId(lane.sandboxId))}` : "pending fork"}
          ${lane.previewUrl ? ` · <a href="${esc(lane.previewUrl)}" target="_blank" style="color:#38bdf8;text-decoration:none">archil.app ↗</a>` : ""}
        </span>
        <div class="lane-actions">
          ${
            lane.sandboxId && lane.sandboxState === "running"
              ? `<button class="btn btn-ghost btn-xs" data-action="pause" data-lane="${esc(lane.id)}">❄ Pause</button>`
              : lane.sandboxId && lane.sandboxState === "paused"
              ? `<button class="btn btn-amber btn-xs" data-action="resume" data-lane="${esc(lane.id)}">▶ Resume</button>`
              : ""
          }
          ${lane.diff ? `<button class="btn btn-ghost btn-xs" data-action="copy-diff" data-lane="${esc(lane.id)}">📋 Diff</button>` : ""}
        </div>
      </div>
    `;

    // Wire tab switches & buttons
    card.querySelectorAll(".lane-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTabs[btn.dataset.lane] = btn.dataset.tab;
        renderRace();
      });
    });

    card.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.dataset.action;
        const laneId = btn.dataset.lane;
        if (action === "copy-diff") {
          const l = state.currentRace.lanes.find((x) => x.id === laneId);
          if (l?.diff?.unified) {
            await navigator.clipboard.writeText(l.diff.unified);
            btn.textContent = "✓ Copied";
            setTimeout(() => (btn.textContent = "📋 Diff"), 1200);
          }
          return;
        }
        btn.disabled = true;
        try {
          logEvent(`Calling sandbox.${action}() on ${laneId}...`, "warn");
          const resp = await fetch(`/api/race/${state.currentRace.raceId}/lane/${laneId}/${action}`, { method: "POST" });
          const updated = await resp.json();
          if (!resp.ok) throw new Error(updated.error);
          state.currentRace = updated;
          renderRace();
          logEvent(`sandbox.${action}() completed for ${laneId}`, "ok");
        } catch (err) {
          logEvent(`Failed to ${action} ${laneId}: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
        }
      });
    });

    if (existingCard) {
      existingCard.replaceWith(card);
    } else {
      grid.appendChild(card);
    }
  }
}

function openModal(title, html) {
  $("modalTitle").textContent = title;
  $("modalBody").innerHTML = html;
  $("modalBackdrop").classList.remove("hidden");
}

function closeModal() {
  $("modalBackdrop").classList.add("hidden");
}

async function openDiskLedger() {
  openModal("💾 Durable Archil Disk Ledger", `<p class="mono">Listing objects on Archil Disk...</p>`);
  try {
    const resp = await fetch("/api/disk/list");
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error);
    const items = data.objects.length
      ? data.objects
          .map(
            (o) =>
              `<div class="disk-item" data-key="${esc(o.key)}"><span>${esc(o.key)}</span><span style="color:#64748b">${o.size} B</span></div>`
          )
          .join("")
      : `<p style="color:#94a3b8">No races persisted yet. Run a ForkRace to write telemetry &amp; diffs to Archil Disk.</p>`;

    openModal(
      `💾 Archil Disk: ${data.diskName} (${data.diskId})`,
      `<p style="color:#94a3b8;margin-bottom:10px">Objects stored durably on Archil Disk (readable via <code>disk.getObject</code> &amp; POSIX mount across microVMs even after all sandboxes are deleted):</p>
       <div class="disk-list">${items}</div>
       <pre class="pre-box hidden" id="diskObjectViewer"></pre>`
    );

    document.querySelectorAll(".disk-item").forEach((el) => {
      el.addEventListener("click", async () => {
        const viewer = $("diskObjectViewer");
        viewer.classList.remove("hidden");
        viewer.textContent = `Loading ${el.dataset.key}...`;
        const r = await fetch(`/api/disk/object?key=${encodeURIComponent(el.dataset.key)}`);
        const d = await r.json();
        viewer.textContent = d.content || d.error;
      });
    });
  } catch (err) {
    openModal("💾 Durable Archil Disk Ledger", `<p style="color:#fca5a5">Error: ${esc(err.message)}</p>`);
  }
}

function connectSSE() {
  const es = new EventSource("/api/events");
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.event === "connected") return;

    if (msg.event === "base_status") {
      if (msg.phase === "ready") {
        state.bases[msg.scenarioId] = msg;
      }
      if (msg.scenarioId === state.selectedScenarioId) {
        renderBaseCard(msg);
      }
      logEvent(`[Golden Base] ${msg.message}`, msg.phase === "ready" ? "ok" : "");
      return;
    }

    if (msg.race) {
      state.currentRace = msg.race;
      renderRace();
    }

    if (msg.event === "race_started") {
      logEvent(`Race ${msg.race.raceId} started on ${msg.race.scenarioTitle}`, "ok");
    } else if (msg.event === "race_update" && msg.message) {
      logEvent(msg.message, "ok");
    } else if (msg.event === "lane_update") {
      const l = msg.race?.lanes?.find((x) => x.id === msg.laneId);
      if (l) {
        if (msg.phase === "forked") {
          logEvent(`[${l.lab}] Forked Firecracker VM ${l.sandboxId.slice(0, 12)} in ${fmtMs(l.forkMs)}`, "ok");
        } else if (msg.phase === "done") {
          logEvent(
            `[${l.lab}] Finished: ${l.passed}/${l.total} tests (${fmtMs(l.totalMs)}), egress=${l.egressBlocked ? "DENIED" : "OPEN"}`,
            l.allPassed ? "ok" : "warn"
          );
        } else if (msg.phase === "error") {
          logEvent(`[${l.lab}] Error: ${l.error}`, "err");
        }
      }
    } else if (msg.event === "race_complete") {
      const w = msg.race.lanes.find((l) => l.id === msg.race.winnerLaneId);
      logEvent(
        `🏁 RACE COMPLETE! Winner: ${w ? `${w.lab} (${w.passed}/${w.total} pass, +${w.diff?.added}/-${w.diff?.removed} lines)` : "none"}. Bundle persisted to Archil Disk!`,
        "ok"
      );
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "race_error") {
      logEvent(`Race failed: ${msg.error}`, "err");
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "cleanup_done") {
      logEvent(`Deleted ${msg.deletedCount} sandbox(es). Archil Disk ledger remains intact!`, "warn");
    }
  };

  es.onerror = () => {
    $("ssePill").innerHTML = `<span class="dot" style="background:#f59e0b"></span>RECONNECTING`;
  };
}

async function init() {
  const [cfgRes, statusRes] = await Promise.all([fetch("/api/config"), fetch("/api/status")]);
  const cfg = await cfgRes.json();
  const status = await statusRes.json();

  state.scenarios = cfg.scenarios;
  state.availableModels = cfg.availableModels;
  state.racers = structuredClone(cfg.defaultRacers);
  state.bases = status.bases || {};
  state.ledgerDisk = status.ledgerDisk;

  $("regionPill").textContent = `region: ${status.region}`;
  $("diskPill").textContent = `${status.ledgerDisk.name} (${shortId(status.ledgerDisk.id)})`;

  const sel = $("scenarioSelect");
  sel.innerHTML = state.scenarios.map((s) => `<option value="${esc(s.id)}">${esc(s.title)}</option>`).join("");
  sel.addEventListener("change", () => {
    state.selectedScenarioId = sel.value;
    renderScenarioInfo();
  });

  renderScenarioInfo();
  renderRacerPickers();

  if (status.races?.length) {
    state.currentRace = status.races[0];
    renderRace();
  }

  $("inspectCodeBtn").addEventListener("click", () => {
    const s = getScenario();
    openModal(
      `Buggy Target · ${s.targetFile}`,
      `<p style="color:#94a3b8;margin-bottom:8px">Target source seeded into Golden Base Sandbox (tests in <code>${esc(
        s.testFile
      )}</code> are read-only):</p><pre class="pre-box">${esc(s.sourceCode)}</pre>`
    );
  });

  $("warmBaseBtn").addEventListener("click", async () => {
    $("warmBaseBtn").disabled = true;
    renderBaseCard({ phase: "creating", message: "Booting Golden Base microVM on Archil..." });
    try {
      const resp = await fetch("/api/base/warm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenarioId: state.selectedScenarioId }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.bases[state.selectedScenarioId] = data;
      renderBaseCard(data);
    } catch (err) {
      logEvent(`Base warmup failed: ${err.message}`, "err");
      renderBaseCard(null);
    } finally {
      $("warmBaseBtn").disabled = false;
    }
  });

  $("startRaceBtn").addEventListener("click", async () => {
    $("startRaceBtn").disabled = true;
    state.activeTabs = {};
    try {
      const resp = await fetch("/api/race", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scenarioId: state.selectedScenarioId,
          racers: state.racers,
          customInstruction: $("customInstruction").value.trim(),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.currentRace = data;
      renderRace();
    } catch (err) {
      logEvent(`Could not start race: ${err.message}`, "err");
      $("startRaceBtn").disabled = false;
    }
  });

  $("freezeLosersBtn").addEventListener("click", async () => {
    if (!state.currentRace) return;
    $("freezeLosersBtn").disabled = true;
    try {
      const resp = await fetch(`/api/race/${state.currentRace.raceId}/freeze-losers`, { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.currentRace = data;
      renderRace();
    } catch (err) {
      logEvent(`Freeze losers error: ${err.message}`, "err");
    }
  });

  $("verifyDiskBtn").addEventListener("click", async () => {
    if (!state.currentRace) return;
    $("verifyDiskBtn").disabled = true;
    logEvent("Running fresh serverless disk.exec() against durable Archil Disk...", "warn");
    try {
      const resp = await fetch(`/api/race/${state.currentRace.raceId}/verify-disk`, { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.currentRace.diskVerification = data;
      renderRace();
    } catch (err) {
      logEvent(`Disk verification error: ${err.message}`, "err");
    } finally {
      $("verifyDiskBtn").disabled = false;
    }
  });

  $("downloadDiffBtn").addEventListener("click", () => {
    const w = state.currentRace?.lanes?.find((l) => l.id === state.currentRace.winnerLaneId);
    if (!w?.diff?.unified) return;
    const blob = new Blob([w.diff.unified + "\n"], { type: "text/x-diff" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${state.currentRace.raceId}-${w.lab.toLowerCase()}-winner.diff`;
    a.click();
    URL.revokeObjectURL(a.href);
    logEvent(`Exported winning unified diff (${a.download})`, "ok");
  });

  $("diskLedgerBtn").addEventListener("click", openDiskLedger);

  $("cleanupBtn").addEventListener("click", async () => {
    $("cleanupBtn").disabled = true;
    try {
      const resp = await fetch("/api/cleanup", { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.bases = {};
      renderBaseCard(null);
      if (state.currentRace) {
        const st = await (await fetch("/api/status")).json();
        if (st.races?.length) state.currentRace = st.races[0];
        renderRace();
      }
    } catch (err) {
      logEvent(`Cleanup error: ${err.message}`, "err");
    } finally {
      $("cleanupBtn").disabled = false;
    }
  });

  $("clearLogBtn").addEventListener("click", () => ($("eventLog").innerHTML = ""));
  $("modalCloseBtn").addEventListener("click", closeModal);
  $("modalBackdrop").addEventListener("click", (e) => {
    if (e.target === $("modalBackdrop")) closeModal();
  });

  connectSSE();
  logEvent("ForkRace Pit Wall connected. Ready to warm Golden Base & fork!", "ok");
}

init().catch((err) => logEvent(`Init error: ${err.message}`, "err"));
