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
  div.innerHTML = `<span class="ts">${now}</span>${esc(msg)}`;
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
    chip.className = "tag tag-neutral";
    chip.textContent = "Not warmed";
    meta.textContent = 'Click "Warm Golden Base" (or start directly) to seed and pause a reusable checkpoint.';
    return;
  }

  if (base.phase && base.phase !== "ready") {
    chip.className = "tag tag-working";
    chip.textContent = base.phase.toUpperCase();
    meta.textContent = base.message || "Preparing Golden Base Firecracker microVM...";
    return;
  }

  chip.className = "tag tag-ok";
  chip.textContent = "Paused Checkpoint · Ready";
  const b = base.baseline;
  const score = b ? `${b.passed}/${b.total} passing (${b.failed} failing)` : "seeded";
  const ckptShort = base.checkpoint ? `${base.checkpoint.slice(0, 14)}…${base.checkpoint.slice(-10)}` : "warm";
  meta.innerHTML = `sbx <strong>${esc(shortId(base.sandboxId || ""))}</strong> · ckpt <strong>${esc(
    ckptShort
  )}</strong> · baseline <span style="color:var(--err);font-weight:600">${esc(score)}</span>`;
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
        <span><span class="slot-index mono">0${idx + 1}</span>${esc(r.persona)}</span>
        <span class="mono" style="color:var(--ink-muted);font-size:10.5px">${esc(r.lab)}</span>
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

function laneStatusTag(lane) {
  if (lane.sandboxState === "paused") return `<span class="tag tag-warn">Paused · $0/hr</span>`;
  if (lane.sandboxState === "deleted") return `<span class="tag tag-neutral">Deleted</span>`;
  if (lane.status === "passed") return `<span class="tag tag-ok">Passed</span>`;
  if (lane.status === "failed" || lane.status === "error") return `<span class="tag tag-err">${esc(lane.status)}</span>`;
  return `<span class="tag tag-working">${esc(lane.status)}…</span>`;
}

function renderRace() {
  const race = state.currentRace;
  if (!race) return;

  $("telemetryBar").classList.remove("hidden");
  $("statRaceId").textContent = race.raceId;
  $("statCheckpoint").textContent = race.baseCheckpoint
    ? `${race.baseCheckpoint.slice(0, 14)}…${race.baseCheckpoint.slice(-8)}`
    : "—";
  $("statForkWall").textContent = race.parallelForkWallMs ? `${fmtMs(race.parallelForkWallMs)} (parallel)` : "forking…";
  $("statDiskPrefix").textContent = race.diskPrefix;

  const hasRunningLoser = race.lanes.some((l) => !l.isWinner && l.sandboxId && l.sandboxState === "running");
  $("freezeLosersBtn").disabled = race.status !== "completed" || !hasRunningLoser;
  $("verifyDiskBtn").disabled = race.status !== "completed" || !race.winnerLaneId;
  $("downloadDiffBtn").disabled = race.status !== "completed" || !race.winnerLaneId;

  // Durable disk verification strip
  const banner = $("verifyBanner");
  if (race.diskVerification) {
    const v = race.diskVerification;
    banner.classList.remove("hidden");
    banner.classList.toggle("is-fail", !v.allPassed);
    banner.innerHTML = `
      <div>
        <div class="verify-title">
          ${v.allPassed ? "Durable Archil Disk Verification Passed" : "Disk Verification Failed"} · ${v.passed}/${v.total} tests in ${fmtMs(v.execMs)}
        </div>
        <div class="verify-sub mono">
          Fresh serverless disk.exec() mounted <strong>${esc(v.diskName)}</strong> (${esc(shortId(v.diskId))}) at ${esc(
      v.path
    )} — artifacts outlive every sandbox.
        </div>
      </div>
      <span class="tag ${v.allPassed ? "tag-ok" : "tag-err"}">${v.allPassed ? "Durability Verified" : "Failed"}</span>
    `;
  } else {
    banner.classList.add("hidden");
  }

  const grid = $("raceGrid");
  if (grid.dataset.raceId !== race.raceId) {
    grid.innerHTML = "";
    grid.dataset.raceId = race.raceId;
  }

  race.lanes.forEach((lane, idx) => {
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

    const existingCol = grid.querySelector(`[data-lane-card="${lane.id}"]`);
    if (existingCol && existingCol.dataset.sig === sig) {
      return;
    }

    const pct = lane.total ? Math.round((lane.passed / lane.total) * 100) : 0;
    const barColor = lane.allPassed ? "var(--ok)" : lane.status === "failed" || lane.status === "error" ? "var(--err)" : "var(--ink)";

    const col = document.createElement("article");
    col.dataset.laneCard = lane.id;
    col.dataset.sig = sig;
    col.className = `lane-col ${lane.isWinner ? "is-winner" : ""}`;

    let viewportHtml = "";
    if (tab === "preview") {
      if (lane.previewUrl) {
        const proxySrc = `/api/preview/${encodeURIComponent(race.raceId)}/${encodeURIComponent(lane.id)}?s=${lane.sandboxState}`;
        viewportHtml = `
          <iframe class="lane-iframe" src="${proxySrc}"></iframe>
          ${
            lane.sandboxState === "paused"
              ? `<div class="paused-overlay">
                  <div class="paused-kicker">sandbox.pause() · $0.00/hr</div>
                  <div class="paused-title">MicroVM state preserved</div>
                  <div class="paused-sub">Memory, processes, and root filesystem are frozen at zero compute cost.</div>
                  <button class="btn btn-secondary btn-sm" data-action="resume" data-lane="${esc(lane.id)}">Resume MicroVM</button>
                </div>`
              : lane.sandboxState === "deleted"
              ? `<div class="paused-overlay">
                  <div class="paused-kicker" style="color:var(--ink-muted)">sandbox.delete()</div>
                  <div class="paused-title">MicroVM terminated</div>
                  <div class="paused-sub">Diffs, test logs, and the winning app bundle remain durable on Archil Disk.</div>
                </div>`
              : ""
          }
        `;
      } else {
        viewportHtml = `
          <div class="paused-overlay" style="background:var(--bg)">
            <div class="paused-kicker" style="color:${lane.status === "error" ? "var(--err)" : "var(--ink-muted)"}">${esc(
          lane.status
        )}</div>
            <div class="paused-title">${lane.status === "error" ? "Lane encountered an error" : "Preparing Firecracker fork"}</div>
            <div class="paused-sub">${esc(lane.error || "Patching code, executing test suite, and binding preview on port 3000...")}</div>
          </div>
        `;
      }
    } else if (tab === "diff") {
      viewportHtml = `<div class="code-pane mono">${
        lane.diff ? renderDiffHtml(lane.diff.unified) : "Waiting for patch generation…"
      }</div>`;
    } else {
      viewportHtml = `<div class="code-pane mono">${esc(lane.testOutput || lane.error || "Waiting for test output…")}</div>`;
    }

    const diffBadge = lane.diff
      ? `<span style="color:var(--ok)">+${lane.diff.added}</span>/<span style="color:var(--err)">-${lane.diff.removed}</span>`
      : "—";
    const egressBadge =
      lane.egressBlocked === true
        ? `<span style="color:var(--ok)">Denied</span>`
        : lane.egressBlocked === false
        ? `<span style="color:var(--err)">Open</span>`
        : "Probing";

    col.innerHTML = `
      <div class="lane-head">
        <div class="lane-title-block">
          <div class="lane-lab-row">
            <span class="lane-idx">0${idx + 1}</span>
            <span class="lane-lab">${esc(lane.lab)}</span>
            <span class="lane-persona">· ${esc(lane.persona)}</span>
          </div>
          <div class="lane-model">${esc(lane.model)}${lane.costUsd != null ? ` · $${lane.costUsd.toFixed(4)}` : ""}</div>
        </div>
        <div class="lane-badges">
          ${lane.isWinner ? `<span class="tag tag-ink">Winner</span>` : ""}
          ${laneStatusTag(lane)}
        </div>
      </div>

      <div class="lane-metrics">
        <div class="metric-cell">
          <span class="metric-k">Fork</span>
          <span class="metric-v">${fmtMs(lane.forkMs)}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">LLM · Test</span>
          <span class="metric-v">${fmtCompactMs(lane.llmMs)} · ${fmtCompactMs(lane.testMs)}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">Diff</span>
          <span class="metric-v">${diffBadge}</span>
        </div>
        <div class="metric-cell">
          <span class="metric-k">Egress</span>
          <span class="metric-v">${egressBadge}</span>
        </div>
      </div>

      <div class="lane-summary">
        <div class="score-row">
          <span class="score-main" style="color:${barColor}">${lane.passed}/${lane.total} tests passing</span>
          <span class="score-time">${lane.totalMs ? `total ${fmtMs(lane.totalMs)}` : ""}</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;background:${barColor}"></div>
        </div>
        <div class="diagnosis">${esc(
          lane.diagnosis ||
            (lane.status === "forking"
              ? "Cloning warm Firecracker checkpoint..."
              : "Synthesizing repair patch via Nous Portal...")
        )}</div>
      </div>

      <div class="lane-tabs">
        <button class="lane-tab ${tab === "preview" ? "active" : ""}" data-tab="preview" data-lane="${esc(lane.id)}">Live Preview</button>
        <button class="lane-tab ${tab === "diff" ? "active" : ""}" data-tab="diff" data-lane="${esc(lane.id)}">Unified Diff</button>
        <button class="lane-tab ${tab === "logs" ? "active" : ""}" data-tab="logs" data-lane="${esc(lane.id)}">Test Output</button>
      </div>

      <div class="lane-viewport">${viewportHtml}</div>

      <div class="lane-foot">
        <span class="sbx-id">
          ${lane.sandboxId ? `sbx ${esc(shortId(lane.sandboxId))}` : "pending fork"}
          ${lane.previewUrl ? ` · <a href="${esc(lane.previewUrl)}" target="_blank">archil.app ↗</a>` : ""}
        </span>
        <div class="lane-actions">
          ${
            lane.sandboxId && lane.sandboxState === "running"
              ? `<button class="btn btn-secondary btn-sm" data-action="pause" data-lane="${esc(lane.id)}">Pause</button>`
              : lane.sandboxId && lane.sandboxState === "paused"
              ? `<button class="btn btn-secondary btn-sm" data-action="resume" data-lane="${esc(lane.id)}">Resume</button>`
              : ""
          }
          ${lane.diff ? `<button class="btn btn-secondary btn-sm" data-action="copy-diff" data-lane="${esc(lane.id)}">Copy Diff</button>` : ""}
        </div>
      </div>
    `;

    col.querySelectorAll(".lane-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTabs[btn.dataset.lane] = btn.dataset.tab;
        renderRace();
      });
    });

    col.querySelectorAll("[data-action]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const action = btn.dataset.action;
        const laneId = btn.dataset.lane;
        if (action === "copy-diff") {
          const l = state.currentRace.lanes.find((x) => x.id === laneId);
          if (l?.diff?.unified) {
            await navigator.clipboard.writeText(l.diff.unified);
            btn.textContent = "Copied";
            setTimeout(() => (btn.textContent = "Copy Diff"), 1200);
          }
          return;
        }
        btn.disabled = true;
        try {
          logEvent(`sandbox.${action}() requested on ${laneId}`, "warn");
          const resp = await fetch(`/api/race/${state.currentRace.raceId}/lane/${laneId}/${action}`, { method: "POST" });
          const updated = await resp.json();
          if (!resp.ok) throw new Error(updated.error);
          state.currentRace = updated;
          renderRace();
          logEvent(`sandbox.${action}() completed for ${laneId}`, "ok");
        } catch (err) {
          logEvent(`sandbox.${action}() failed on ${laneId}: ${err.message}`, "err");
        } finally {
          btn.disabled = false;
        }
      });
    });

    if (existingCol) {
      existingCol.replaceWith(col);
    } else {
      grid.appendChild(col);
    }
  });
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
  openModal("Archil Disk Ledger", `<p class="mono" style="color:var(--ink-muted)">Listing durable objects...</p>`);
  try {
    const resp = await fetch("/api/disk/list");
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error);
    const items = data.objects.length
      ? data.objects
          .map(
            (o) =>
              `<div class="disk-item" data-key="${esc(o.key)}"><span>${esc(o.key)}</span><span style="color:var(--ink-muted)">${o.size} B</span></div>`
          )
          .join("")
      : `<p style="color:var(--ink-muted)">No races persisted yet. Run ForkRace to write diffs and artifacts to Archil Disk.</p>`;

    openModal(
      `Archil Disk · ${data.diskName} (${shortId(data.diskId)})`,
      `<p style="color:var(--ink-muted);margin-bottom:10px">Durable objects persisted via <code>disk.putObject</code> and readable across microVMs even after every sandbox is deleted:</p>
       <div class="disk-list">${items}</div>
       <pre class="pre-box hidden" id="diskObjectViewer"></pre>`
    );

    document.querySelectorAll(".disk-item").forEach((el) => {
      el.addEventListener("click", async () => {
        const viewer = $("diskObjectViewer");
        viewer.classList.remove("hidden");
        viewer.textContent = `Reading ${el.dataset.key}...`;
        const r = await fetch(`/api/disk/object?key=${encodeURIComponent(el.dataset.key)}`);
        const d = await r.json();
        viewer.textContent = d.content || d.error;
      });
    });
  } catch (err) {
    openModal("Archil Disk Ledger", `<p style="color:var(--err)">Error: ${esc(err.message)}</p>`);
  }
}

function connectSSE() {
  const es = new EventSource("/api/events");
  es.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.event === "connected") return;

    if (msg.event === "base_status") {
      if (msg.phase === "ready") state.bases[msg.scenarioId] = msg;
      if (msg.scenarioId === state.selectedScenarioId) renderBaseCard(msg);
      logEvent(`base.${msg.phase}  ${msg.message}`, msg.phase === "ready" ? "ok" : "");
      return;
    }

    if (msg.race) {
      state.currentRace = msg.race;
      renderRace();
    }

    if (msg.event === "race_started") {
      logEvent(`race.start  ${msg.race.raceId} (${msg.race.scenarioTitle})`, "ok");
    } else if (msg.event === "race_update" && msg.message) {
      logEvent(`race.update  ${msg.message}`, "ok");
    } else if (msg.event === "lane_update") {
      const l = msg.race?.lanes?.find((x) => x.id === msg.laneId);
      if (l) {
        if (msg.phase === "forked") {
          logEvent(`sandbox.fork  ${l.lab} -> ${shortId(l.sandboxId)} in ${fmtMs(l.forkMs)}`, "ok");
        } else if (msg.phase === "done") {
          logEvent(
            `lane.done  ${l.lab} ${l.passed}/${l.total} tests (${fmtMs(l.totalMs)}) egress=${l.egressBlocked ? "deny" : "open"}`,
            l.allPassed ? "ok" : "warn"
          );
        } else if (msg.phase === "error") {
          logEvent(`lane.error  ${l.lab}: ${l.error}`, "err");
        }
      }
    } else if (msg.event === "race_complete") {
      const w = msg.race.lanes.find((l) => l.id === msg.race.winnerLaneId);
      logEvent(
        `race.complete  winner=${w ? `${w.lab} (+${w.diff?.added}/-${w.diff?.removed})` : "none"} persisted to Archil Disk`,
        "ok"
      );
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "race_error") {
      logEvent(`race.error  ${msg.error}`, "err");
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "cleanup_done") {
      logEvent(`cleanup.done  deleted ${msg.deletedCount} sandbox(es); durable Archil Disk retained`, "warn");
    }
  };

  es.onerror = () => {
    $("ssePill").innerHTML = `<span class="status-dot" style="background:var(--warn)"></span><span>Reconnecting</span>`;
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

  $("regionPill").textContent = status.region;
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
      `Source · ${s.targetFile}`,
      `<p style="color:var(--ink-muted);margin-bottom:8px">Target source seeded into Golden Base Sandbox (tests in <code>${esc(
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
      logEvent(`base.error  ${err.message}`, "err");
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
      logEvent(`race.error  ${err.message}`, "err");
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
      logEvent(`freeze.error  ${err.message}`, "err");
    }
  });

  $("verifyDiskBtn").addEventListener("click", async () => {
    if (!state.currentRace) return;
    $("verifyDiskBtn").disabled = true;
    logEvent("disk.exec  running fresh serverless verification against Archil Disk...", "warn");
    try {
      const resp = await fetch(`/api/race/${state.currentRace.raceId}/verify-disk`, { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      state.currentRace.diskVerification = data;
      renderRace();
    } catch (err) {
      logEvent(`disk.exec.error  ${err.message}`, "err");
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
    logEvent(`export.diff  downloaded ${a.download}`, "ok");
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
      logEvent(`cleanup.error  ${err.message}`, "err");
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
  logEvent("ready  connected to ForkRace orchestrator", "ok");
}

init().catch((err) => logEvent(`init.error  ${err.message}`, "err"));
