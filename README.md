# ⚡ ForkRace — Multi-Model Parallel Patch Arena on Archil

> **One warm Firecracker sandbox. Forked 3× in under 2 seconds. Three frontier AI labs race live in isolated, egress-locked microVMs with real test suites and live side-by-side web previews. Only the cleanest passing patch ships — losers freeze at $0/hr, and the winner is verified on a fresh serverless `disk.exec()`.**

Built for the **[Archil Holiday Hackathon](https://archil.com/holiday-hackathon)** (`#ArchilHolidayHack`) · **[▶ Watch 90s Live Demo on YouTube](https://youtu.be/Q2JmrSQELMQ)**

![ForkRace Live Arena on Archil](assets/forkrace-arena.png)

---

## Why ForkRace Exists

Coding agents normally debug **serially**: guess a fix, wait for tests, hit a regression, retry, repeat. Running parallel attempts in containers requires rebuilding images, reinstalling dependencies, and risking host exposure when executing untrusted AI-generated patches.

**ForkRace turns speculative multi-model debugging into an Archil runtime primitive:**
1. Boot and seed a **Golden Base Sandbox** *once*, verify the failing baseline tests, and freeze it with `sandbox.pause()`.
2. Click **Start ForkRace** → Archil branches the frozen checkpoint into **3 isolated Firecracker microVMs in parallel** (`sandbox.fork()`).
3. **3 frontier AI labs** (e.g., OpenAI GPT-6.3 Astra vs. Anthropic Claude Sonnet 5.5 vs. Google Gemini 4 Neon — or any of 11 models via Nous Portal / OpenAI-compatible API) race simultaneously inside KVM-isolated, egress-denied forks.
4. Each fork applies its patch, runs the full test suite, and boots a **live HTTP preview** on port `3000` exposed via `sandbox.exposePort(3000)`.
5. ForkRace ranks candidates objectively (**Tests Passed → Smallest Clean Diff → Total Time**), freezes losing microVMs with `sandbox.pause()` (**$0.00/hr compute** while keeping RAM & disk intact for instant `resume()`), writes all diffs/telemetry/winner code to a **durable Archil Disk**, and proves durability by re-running tests on a brand-new stateless microVM via **`disk.exec()`**.

---

## How ForkRace Uses Archil

ForkRace uses **five core Archil primitives** together via the official TypeScript [`disk`](https://www.npmjs.com/package/disk) SDK (`disk@1.21.1`):

| Archil Primitive | Where It's Used in ForkRace | Why It Matters |
|---|---|---|
| **Warm Checkpoints + Parallel `sandbox.fork()`** | `ensureGoldenBase()` pauses 1 seeded Firecracker VM; `_executeRace()` calls `Promise.all(racers.map(() => base.fork()))` | Clones the entire warm environment into 3 isolated VMs in **~1.7–1.9s parallel wall time** — zero repeated setup. |
| **Hardware KVM Isolation + `network.egress: { default: "deny" }`** | Every Golden Base and fork boots with default-deny egress + a live probe verifies outbound requests are blocked | Untrusted LLM-generated patches execute safely and cannot phone home or exfiltrate workspace data. |
| **Live Exposed Ports (`sandbox.exposePort(3000)` + `sandbox.run()`)** | Each fork launches its patched web app on `:3000` and exposes an HTTPS `*.archil.app` preview | Lets developers visually inspect all 3 competing microVMs side-by-side in real time. |
| **Zero-Cost `sandbox.pause()` / `sandbox.resume()`** | **Freeze Losers ($0/hr)** pauses non-winning VMs; per-lane Pause/Resume buttons | Preserves losing branches' exact RAM, process, and disk state for post-mortem inspection at **$0 compute billing**. |
| **Durable Archil Disk (`disks.create`, `putObject`, `listObjects`, `getObject`, `disk.exec`)** | Persists every race's `summary.json`, per-lane `patch.diff`, test logs, and runnable `winner/` bundle to `forkrace-ledger` | **Verify Winner via `disk.exec()`** mounts the durable disk in a fresh serverless microVM (**~547ms**) — proving winning artifacts survive VM deletion. |

---

## Architecture

```mermaid
flowchart LR
    UI["ForkRace Pit Wall UI\n(SSE Live Telemetry + 3-Col Previews)"] <--> API["Node.js Orchestrator\nsrc/server.js"]
    API --> BASE["Golden Base Sandbox\n(node:22-slim · egress: deny)\nPaused Warm Checkpoint"]
    BASE -- "sandbox.fork() ×3\n(~1.8s parallel)" --> F1["Fork 1 · OpenAI\nKVM + Egress Deny\n:3000 Preview"]
    BASE -- "sandbox.fork()" --> F2["Fork 2 · Anthropic\nKVM + Egress Deny\n:3000 Preview"]
    BASE -- "sandbox.fork()" --> F3["Fork 3 · Google\nKVM + Egress Deny\n:3000 Preview"]
    API <--> NOUS["Nous Portal / OpenAI-Compatible API\n(11 Frontier Lab Models)"]
    F1 & F2 & F3 --> DISK["Durable Archil Disk\n(forkrace-ledger)\nDiffs · Logs · Winner Bundle"]
    DISK -- "disk.exec() (~550ms)" --> VERIFY["Fresh Stateless MicroVM\nIndependent Verification"]
```

---

## Live Measured Benchmarks (`aws-us-east-1`)

Recorded live during end-to-end testing on the `Checkout & Promo Pricing Engine` scenario (10 unit tests, 5 real production billing bugs):

- **3× Parallel `sandbox.fork()` wall time:** `1.68s – 1.91s` (all 3 Firecracker microVMs ready simultaneously)
- **Egress Firewall check inside every fork:** `DENIED 🔒` (`default: "deny"`)
- **Fresh serverless `disk.exec()` winner verification:** `547ms` (`10/10 tests passing` directly off `/mnt/archil/races/<raceId>/winner`)
- **Sample race scoreboard (`race-mxo8kg84`):**
  - 🏆 **Anthropic (`claude-sonnet-5.5` · Minimalist Surgeon):** `10/10 pass` · fork `1.91s` · diff `+54/-53` · total `13.42s`
  - **OpenAI (`gpt-6.3-astra` · Clean Architect):** `10/10 pass` · fork `1.86s` · diff `+81/-59` · total `14.55s` → `sandbox.pause()` (`$0/hr`)
  - **Google (`gemini-4-neon` · Edge-Case Detective):** `10/10 pass` · fork `1.90s` · diff `+94/-32` · total `40.84s` → `sandbox.pause()` (`$0/hr`)

---

## Built-In Scenarios

1. **Checkout & Promo Pricing Engine (`src/pricing.js`)** — 5 realistic production billing bugs (stackable duplicate promo exploit, `NaN` crash on unknown coupon, integer-cent rounding drift, pre-discount tax/free-shipping calculation, off-by-one volume tier boundaries) + live interactive Checkout Preview web UI.
2. **API Token-Bucket Rate Limiter & Auth Guard (`src/limiter.js`)** — 4 realistic gateway bugs (case-sensitive `X-API-Key` header miss, backwards clock-skew bucket drain, uncapped refill overflow, negative balance & `Retry-After: 0` on 429) + live Traffic Probe web UI.

You can also enter any **custom instruction** before launching a race and swap any lane's model across **11 frontier models** (OpenAI, Anthropic, Google, DeepSeek, Qwen, xAI, Z.ai, MoonshotAI, Meta, Mistral).

---

## Quickstart

### Prerequisites
- **Node.js 22+**
- An **[Archil](https://archil.com)** API key (`ARCHIL_API_KEY`) in a sandbox-enabled region (`aws-us-east-1`, `aws-us-west-2`, or `aws-eu-west-1`)
- An API key for **Nous Portal** (`NOUS_API_KEY`) or any OpenAI-compatible inference gateway (`OPENAI_API_KEY` + `NOUS_BASE_URL`). *(If you are already logged in via `hermes portal`, ForkRace automatically reuses `~/.hermes/auth.json`.)*

### 1. Clone & Install
```bash
git clone https://github.com/itsolaph/forkrace.git
cd forkrace
npm install
```

### 2. Configure Environment
```bash
cp .env.example .env
```
Edit `.env`:
```env
ARCHIL_API_KEY=key-...
ARCHIL_REGION=aws-us-east-1
PORT=4321
# Optional if signed in via `hermes portal`:
NOUS_API_KEY=your-nous-or-openrouter-key
NOUS_BASE_URL=https://inference-api.nousresearch.com/v1
```

### 3. Run ForkRace
```bash
npm start
```
Open **[http://127.0.0.1:4321](http://127.0.0.1:4321)** in your browser:
1. Click **🔥 Warm Golden Base** to boot, seed, verify failing baseline tests, and pause the golden checkpoint.
2. Pick your 3 competing frontier models and click **🏁 START FORKRACE (3× PARALLEL FORK)**.
3. Watch all 3 Firecracker microVMs fork in parallel, patch code, pass tests, and stream **live web previews** side-by-side.
4. Click **❄ Freeze Losers ($0/hr)** to call `sandbox.pause()` on non-winning branches, **⚡ Verify Winner via `disk.exec()`** to verify durability on a fresh serverless microVM, or **💾 forkrace-ledger** to browse persisted files on your Archil Disk.
5. Click **🗑 Cleanup VMs** when done — then click **⚡ Verify Winner via `disk.exec()`** again to prove the durable disk outlives every sandbox!

---

## Project Structure

```text
forkrace/
├── src/
│   ├── server.js               # Zero-dep HTTP + SSE server & live preview proxy
│   ├── archil-orchestrator.js  # Archil SDK: golden base, parallel fork(), exposePort(), egress deny, pause/resume, durable disk & disk.exec()
│   ├── nous-client.js          # Multi-lab model client (Nous Portal / OpenAI-compatible)
│   ├── scenarios.js            # 2 self-contained buggy Node apps + test suites + live :3000 preview servers
│   └── diff.js                 # Pure-JS unified diff generator & line-churn stats
├── public/
│   ├── index.html              # Pit Wall multi-model race dashboard
│   ├── styles.css              # Dark telemetry UI
│   └── app.js                  # Real-time SSE client, live preview tabs, diff viewer & Archil Disk browser
└── assets/
    └── forkrace-arena.png      # Live screenshot from aws-us-east-1
```

---

## License

MIT — see [LICENSE](LICENSE).
