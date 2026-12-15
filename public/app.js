const state = {
  scenarios: [],
  availableModels: [],
  racers: [],
  selectedScenarioId: "checkout-engine",
  bases: {},
  currentRace: null,
  activeTabs: {},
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

function updateTopologySvg() {
  const base = state.bases[state.selectedScenarioId];
  const nodeBase = $("node-base");
  const baseSub = $("node-base-sub");
  if (nodeBase) {
    nodeBase.classList.remove("is-ready", "is-active");
    if (base && (!base.phase || base.phase === "ready")) {
      nodeBase.classList.add("is-ready");
      if (baseSub) baseSub.textContent = "PAUSED OK";
    } else if (base && base.phase) {
      nodeBase.classList.add("is-active");
      if (baseSub) baseSub.textContent = base.phase.toUpperCase();
    } else if (baseSub) {
      baseSub.textContent = "CHECKPOINT";
    }
  }

  state.racers.forEach((r, idx) => {
    const lbl = $(`node-lbl-${idx}`);
    if (lbl) lbl.textContent = `0${idx + 1} ${r.lab.toUpperCase()}`;
    const cable = $(`cable-${idx}`);
    const node = $(`node-${idx}`);
    if (!cable || !node) return;
    cable.classList.remove("is-active", "is-pass", "is-paused");
    node.classList.remove("is-ready", "is-active", "is-winner");

    const lane = state.currentRace?.lanes?.[idx];
    if (!lane) return;
    if (lane.sandboxState === "paused" || lane.sandboxState === "deleted") {
      cable.classList.add("is-paused");
    } else if (lane.isWinner) {
      cable.classList.add("is-pass");
      node.classList.add("is-winner");
    } else if (lane.allPassed) {
      cable.classList.add("is-pass");
      node.classList.add("is-ready");
    } else if (["forking", "racing", "testing", "previewing"].includes(lane.status)) {
      cable.classList.add("is-active");
      node.classList.add("is-active");
    }
  });
}

function renderScenarioTabs() {
  const wrap = $("scenarioTabs");
  wrap.innerHTML = "";
  for (const s of state.scenarios) {
    const btn = document.createElement("button");
    btn.className = `seg-btn ${s.id === state.selectedScenarioId ? "active" : ""}`;
    btn.textContent = s.id === "checkout-engine" ? "01 Checkout Engine" : "02 Rate Limiter";
    btn.addEventListener("click", () => {
      state.selectedScenarioId = s.id;
      $("scenarioSelect").value = s.id;
      renderScenarioTabs();
      renderScenarioInfo();
    });
    wrap.appendChild(btn);
  }
}

function renderScenarioInfo() {
  const s = getScenario();
  if (!s) return;
  $("scenarioTargetTag").textContent = s.targetFile;
  $("scenarioSubtitle").textContent = s.subtitle;
  renderBaseCard();
  updateTopologySvg();
}

function renderBaseCard(override = null) {
  const base = override || state.bases[state.selectedScenarioId];
  const chip = $("baseStatusChip");
  const dot = $("baseStatusDot");
  const meta = $("baseMeta");

  if (!base) {
    dot.className = "base-dot";
    chip.textContent = "BASE NOT WARMED";
    meta.textContent = "Warm Golden Base once to seed & pause a reusable checkpoint before forking.";
    updateTopologySvg();
    return;
  }

  if (base.phase && base.phase !== "ready") {
    dot.className = "base-dot is-working";
    chip.textContent = `BASE · ${base.phase.toUpperCase()}`;
    meta.textContent = base.message || "Booting Golden Base Firecracker microVM...";
    updateTopologySvg();
    return;
  }

  dot.className = "base-dot is-ready";
  chip.textContent = "PAUSED CHECKPOINT · READY";
  const b = base.baseline;
  const score = b ? `${b.passed}/${b.total} passing (${b.failed} failing)` : "seeded";
  const ckptShort = base.checkpoint ? `${base.checkpoint.slice(0, 14)}…${base.checkpoint.slice(-8)}` : "warm";
  meta.innerHTML = `GOLDEN BASE <strong>${esc(shortId(base.sandboxId || ""))}</strong> · ckpt <strong>${esc(
    ckptShort
  )}</strong> · baseline <span style="color:var(--err);font-weight:700">${esc(score)}</span>`;
  updateTopologySvg();
}

function renderRacerPickers() {
  const wrap = $("racerPickers");
  wrap.innerHTML = "";
  state.racers.forEach((r, idx) => {
    const pill = document.createElement("div");
    pill.className = "racer-pill";
    const opts = state.availableModels
      .map(
        (m) =>
          `<option value="${esc(m.model)}" data-lab="${esc(m.lab)}" ${m.model === r.model ? "selected" : ""}>${esc(
            m.label
          )}</option>`
      )
      .join("");
    pill.innerHTML = `<span class="racer-pill-num">0${idx + 1}</span><select data-lane-idx="${idx}">${opts}</select>`;
    pill.querySelector("select").addEventListener("change", (e) => {
      const sel = e.target.selectedOptions[0];
      state.racers[idx].model = e.target.value;
      state.racers[idx].lab = sel.dataset.lab;
      updateTopologySvg();
    });
    wrap.appendChild(pill);
  });
  updateTopologySvg();
}

function laneStatusTag(lane) {
  if (lane.sandboxState === "paused") return `<span class="tag tag-warn">PAUSED · $0/HR</span>`;
  if (lane.sandboxState === "deleted") return `<span class="tag tag-neutral">DELETED</span>`;
  if (lane.status === "passed") return `<span class="tag tag-ok">PASS</span>`;
  if (lane.status === "failed" || lane.status === "error") return `<span class="tag tag-err">${esc(lane.status)}</span>`;
  return `<span class="tag tag-working">${esc(lane.status)}…</span>`;
}

function renderRace() {
  const race = state.currentRace;
  if (!race) return;

  updateTopologySvg();

  $("telemetryBar").classList.remove("hidden");
  $("statRaceId").textContent = race.raceId;
  $("statCheckpoint").textContent = race.baseCheckpoint
    ? `${race.baseCheckpoint.slice(0, 12)}…${race.baseCheckpoint.slice(-7)}`
    : "—";
  $("statForkWall").textContent = race.parallelForkWallMs ? fmtMs(race.parallelForkWallMs) : "FORKING…";
  $("statDiskPrefix").textContent = race.diskPrefix;

  const hasRunningLoser = race.lanes.some((l) => !l.isWinner && l.sandboxId && l.sandboxState === "running");
  $("freezeLosersBtn").disabled = race.status !== "completed" || !hasRunningLoser;
  $("verifyDiskBtn").disabled = race.status !== "completed" || !race.winnerLaneId;
  $("downloadDiffBtn").disabled = race.status !== "completed" || !race.winnerLaneId;

  const banner = $("verifyBanner");
  if (race.diskVerification) {
    const v = race.diskVerification;
    banner.classList.remove("hidden");
    banner.classList.toggle("is-fail", !v.allPassed);
    banner.innerHTML = `
      <div>
        <div class="verify-title">
          ${v.allPassed ? "Durable Archil Disk Verification Passed" : "Disk Verification Failed"} — ${v.passed}/${v.total} tests in ${fmtMs(v.execMs)}
        </div>
        <div class="verify-sub mono">
          Fresh serverless disk.exec() mounted <strong>${esc(v.diskName)}</strong> (${esc(shortId(v.diskId))}) at ${esc(
      v.path
    )} — winning code survives sandbox pause &amp; deletion.
        </div>
      </div>
      <span class="tag ${v.allPassed ? "tag-ok" : "tag-err"}">${v.allPassed ? "DURABILITY VERIFIED" : "FAILED"}</span>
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
    const scoreColor = lane.allPassed ? "var(--ok)" : lane.status === "failed" || lane.status === "error" ? "var(--err)" : "var(--ink)";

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
                  <div class="paused-title">MicroVM state frozen</div>
                  <div class="paused-sub">Memory, live processes, and root filesystem preserved at zero compute cost.</div>
                  <button class="btn-ink-sm" data-action="resume" data-lane="${esc(lane.id)}">RESUME MICROVM</button>
                </div>`
              : lane.sandboxState === "deleted"
              ? `<div class="paused-overlay">
                  <div class="paused-kicker" style="color:var(--ink-muted)">sandbox.delete()</div>
                  <div class="paused-title">MicroVM terminated</div>
                  <div class="paused-sub">Diffs, test logs, and the runnable winner bundle remain durable on Archil Disk.</div>
                </div>`
              : ""
          }
        `;
      } else {
        viewportHtml = `
          <div class="paused-overlay">
            <div class="paused-kicker" style="color:${lane.status === "error" ? "var(--err)" : "var(--vermilion)"}">${esc(
          lane.status
        )}</div>
            <div class="paused-title">${lane.status === "error" ? "Lane errored" : "Running inside isolated fork"}</div>
            <div class="paused-sub">${esc(lane.error || "Applying patch, executing test suite, and binding live preview on port 3000...")}</div>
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
        ? `<span style="color:var(--ok)">DENY</span>`
        : lane.egressBlocked === false
        ? `<span style="color:var(--err)">OPEN</span>`
        : "…";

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
          ${lane.isWinner ? `<span class="tag tag-winner">WINNER</span>` : ""}
          ${laneStatusTag(lane)}
        </div>
      </div>

      <div class="lane-scoreboard">
        <div class="big-score" style="color:${scoreColor}">
          ${lane.passed}/${lane.total}<span>TESTS</span>
        </div>
        <div class="lane-mini-stats">
          <div><span class="mini-k">FORK</span><span class="mini-v" style="color:var(--vermilion)">${fmtMs(lane.forkMs)}</span></div>
          <div><span class="mini-k">LLM·TEST</span><span class="mini-v">${fmtCompactMs(lane.llmMs)}·${fmtCompactMs(lane.testMs)}</span></div>
          <div><span class="mini-k">DIFF</span><span class="mini-v">${diffBadge}</span></div>
          <div><span class="mini-k">EGRESS</span><span class="mini-v">${egressBadge}</span></div>
        </div>
      </div>

      <div class="progress-track">
        <div class="progress-fill" style="width:${pct}%;background:${scoreColor}"></div>
      </div>

      <div class="diagnosis">${esc(
        lane.diagnosis ||
          (lane.status === "forking"
            ? "Branching warm Firecracker checkpoint..."
            : "Generating repair patch via Nous Portal...")
      )}</div>

      <div class="lane-tabs">
        <button class="lane-tab ${tab === "preview" ? "active" : ""}" data-tab="preview" data-lane="${esc(lane.id)}">Preview</button>
        <button class="lane-tab ${tab === "diff" ? "active" : ""}" data-tab="diff" data-lane="${esc(lane.id)}">Diff</button>
        <button class="lane-tab ${tab === "logs" ? "active" : ""}" data-tab="logs" data-lane="${esc(lane.id)}">Logs</button>
      </div>

      <div class="lane-viewport">${viewportHtml}</div>

      <div class="lane-foot">
        <span class="sbx-id">
          ${lane.sandboxId ? `sbx ${esc(shortId(lane.sandboxId))}` : "pending"}
          ${lane.previewUrl ? ` · <a href="${esc(lane.previewUrl)}" target="_blank">archil.app ↗</a>` : ""}
        </span>
        <div class="lane-actions">
          ${
            lane.sandboxId && lane.sandboxState === "running"
              ? `<button class="btn-ink-sm" data-action="pause" data-lane="${esc(lane.id)}">PAUSE</button>`
              : lane.sandboxId && lane.sandboxState === "paused"
              ? `<button class="btn-ink-sm" data-action="resume" data-lane="${esc(lane.id)}">RESUME</button>`
              : ""
          }
          ${lane.diff ? `<button class="btn-ink-sm" data-action="copy-diff" data-lane="${esc(lane.id)}">COPY DIFF</button>` : ""}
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
            btn.textContent = "COPIED";
            setTimeout(() => (btn.textContent = "COPY DIFF"), 1200);
          }
          return;
        }
        btn.disabled = true;
        try {
          logEvent(`sandbox.${action}() -> ${laneId}`, "warn");
          const resp = await fetch(`/api/race/${state.currentRace.raceId}/lane/${laneId}/${action}`, { method: "POST" });
          const updated = await resp.json();
          if (!resp.ok) throw new Error(updated.error);
          state.currentRace = updated;
          renderRace();
          logEvent(`sandbox.${action}() complete (${laneId})`, "ok");
        } catch (err) {
          logEvent(`sandbox.${action}() failed: ${err.message}`, "err");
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
      : `<p style="color:var(--ink-muted)">No races persisted yet.</p>`;

    openModal(
      `Archil Disk · ${data.diskName} (${shortId(data.diskId)})`,
      `<p style="color:var(--ink-muted);margin-bottom:10px">Durable objects stored via <code>disk.putObject</code> — survives sandbox pause &amp; deletion:</p>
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
          logEvent(`sandbox.fork  ${l.lab} -> ${shortId(l.sandboxId)} (${fmtMs(l.forkMs)})`, "ok");
        } else if (msg.phase === "done") {
          logEvent(
            `lane.done  ${l.lab} ${l.passed}/${l.total} (${fmtMs(l.totalMs)}) egress=${l.egressBlocked ? "deny" : "open"}`,
            l.allPassed ? "ok" : "warn"
          );
        } else if (msg.phase === "error") {
          logEvent(`lane.error  ${l.lab}: ${l.error}`, "err");
        }
      }
    } else if (msg.event === "race_complete") {
      const w = msg.race.lanes.find((l) => l.id === msg.race.winnerLaneId);
      logEvent(
        `race.complete  winner=${w ? `${w.lab} (+${w.diff?.added}/-${w.diff?.removed})` : "none"} saved to Archil Disk`,
        "ok"
      );
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "race_error") {
      logEvent(`race.error  ${msg.error}`, "err");
      $("startRaceBtn").disabled = false;
    } else if (msg.event === "cleanup_done") {
      logEvent(`cleanup.done  deleted ${msg.deletedCount} sandbox(es); Archil Disk retained`, "warn");
    }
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

  renderScenarioTabs();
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
    logEvent("disk.exec  verifying winning bundle on fresh serverless microVM...", "warn");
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
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  connectSSE();
  logEvent("ready  connected to ForkRace orchestrator", "ok");
}

init().catch((err) => logEvent(`init.error  ${err.message}`, "err"));
