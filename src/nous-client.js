import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";

const DEFAULT_BASE_URL = "https://inference-api.nousresearch.com/v1";

function isFresh(isoStr) {
  if (!isoStr) return false;
  const ts = Date.parse(isoStr);
  return Number.isFinite(ts) && ts > Date.now() + 60_000;
}

function readHermesNousToken() {
  const hermesAuth = path.join(os.homedir(), ".hermes", "auth.json");
  if (!fs.existsSync(hermesAuth)) return null;
  const auth = JSON.parse(fs.readFileSync(hermesAuth, "utf8"));
  const nous = auth?.providers?.nous || {};
  const baseUrl = (nous.inference_base_url || nous.base_url || DEFAULT_BASE_URL).replace(/\/$/, "");
  // Prefer whichever credential is unexpired
  if (nous.agent_key && isFresh(nous.agent_key_expires_at)) {
    return { baseUrl, token: nous.agent_key, source: "hermes-agent-key" };
  }
  if (nous.access_token && isFresh(nous.expires_at)) {
    return { baseUrl, token: nous.access_token, source: "hermes-access-token" };
  }
  // Auto-refresh via Hermes CLI if available
  try {
    execSync("hermes auth refresh nous", { stdio: "ignore", timeout: 15000 });
    const refreshed = JSON.parse(fs.readFileSync(hermesAuth, "utf8"))?.providers?.nous || {};
    const freshToken =
      (refreshed.agent_key && isFresh(refreshed.agent_key_expires_at) ? refreshed.agent_key : null) ||
      refreshed.access_token ||
      refreshed.agent_key;
    if (freshToken) return { baseUrl, token: freshToken, source: "hermes-refreshed" };
  } catch {
    // ignore if hermes CLI not installed
  }
  const fallback = nous.access_token || nous.agent_key;
  return fallback ? { baseUrl, token: fallback, source: "hermes-fallback" } : null;
}

function resolveNousConfig() {
  const envKey = process.env.NOUS_API_KEY || process.env.OPENAI_API_KEY;
  const envUrl = process.env.NOUS_BASE_URL || DEFAULT_BASE_URL;
  if (envKey) {
    return { baseUrl: envUrl.replace(/\/$/, ""), token: envKey, source: "env" };
  }

  const hermes = readHermesNousToken();
  if (hermes) return hermes;
  throw new Error("No Nous Portal credentials found. Set NOUS_API_KEY in .env or sign in via `hermes portal`.");
}

function cleanSummary(str, maxLen = 200) {
  const s = String(str || "").replace(/\s+/g, " ").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).replace(/[.,;:\-]+$/, "") + "…";
}

function extractCodeAndDiagnosis(rawText) {
  const text = (rawText || "").trim();

  // Try JSON response first
  const jsonMatch = text.match(/\{[\s\S]*"code"\s*:\s*"[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]);
      if (typeof parsed.code === "string" && parsed.code.trim().length > 20) {
        return {
          diagnosis: cleanSummary(parsed.diagnosis || "Fixed bugs based on failing test invariants."),
          code: parsed.code.trim() + "\n",
        };
      }
    } catch {
      // fall through to fenced code extraction
    }
  }

  // Extract fenced JS/ESM block
  const fence = text.match(/```(?:javascript|js|mjs)?\s*\n([\s\S]*?)```/i);
  if (fence && fence[1].trim().length > 20) {
    const beforeFence = text.slice(0, fence.index).replace(/^#+\s*/gm, "").trim();
    const diagLine = beforeFence.split("\n").find((l) => l.trim().length > 10) || "Applied targeted bug fixes.";
    return {
      diagnosis: cleanSummary(diagLine.replace(/^\*\*|\*\*$/g, "")),
      code: fence[1].trim() + "\n",
    };
  }

  // Raw JS fallback
  if (text.includes("export ")) {
    return {
      diagnosis: "Generated complete replacement module.",
      code: text + "\n",
    };
  }

  throw new Error("Model response did not contain extractable JavaScript code.");
}

export async function generatePatch({
  model,
  lab,
  persona,
  strategy,
  scenarioTitle,
  targetFile,
  sourceCode,
  testCode,
  baselineTestOutput,
  customInstruction = "",
}) {
  const { baseUrl, token } = resolveNousConfig();
  const t0 = Date.now();

  const systemPrompt = [
    `You are an elite staff software engineer competing in a live coding race as "${persona}" (${lab}).`,
    `Strategy: ${strategy}`,
    `Respond ONLY with valid JSON matching: {"diagnosis": "<concise 1-2 sentence summary of root causes fixed>", "code": "<complete fixed contents of ${targetFile}>"}.`,
    `Rules: Keep all exported function/constant names identical. Use standard Node.js ES modules only (zero external npm packages). Do NOT wrap JSON in markdown prose.`,
  ].join("\n");

  const userPrompt = [
    `# Challenge: ${scenarioTitle}`,
    customInstruction ? `\n## Extra Requirement from User:\n${customInstruction}\n` : "",
    `## Target File to Fix: \`${targetFile}\``,
    "```js",
    sourceCode,
    "```",
    `## Test Suite (read-only, all tests must pass):`,
    "```js",
    testCode,
    "```",
    `## Current Failing Test Output:`,
    "```text",
    baselineTestOutput.slice(0, 2500),
    "```",
    `Return ONLY valid JSON: {"diagnosis": "...", "code": "..."} containing the complete, working replacement for \`${targetFile}\`.`,
  ].join("\n");

  const makeBody = (includeReasoning) => {
    const payload = {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userPrompt },
      ],
      temperature: 0.25,
      max_tokens: 8000,
    };
    if (includeReasoning) {
      if (model.startsWith("x-ai/")) {
        payload.reasoning = { enabled: false };
      } else if (!model.startsWith("mistralai/")) {
        payload.reasoning = { effort: "low" };
      }
    }
    return payload;
  };

  async function callApi(payload) {
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
        "User-Agent": "forkrace-archil-hackathon",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(90_000),
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      const err = new Error(`Nous API ${resp.status}: ${errText.slice(0, 240)}`);
      err.status = resp.status;
      throw err;
    }
    return resp.json();
  }

  let data;
  try {
    data = await callApi(makeBody(true));
  } catch (err) {
    if (err.status === 400 || err.status === 422) {
      data = await callApi(makeBody(false));
    } else {
      throw err;
    }
  }

  const content = data?.choices?.[0]?.message?.content || "";
  const { diagnosis, code } = extractCodeAndDiagnosis(content);
  const usage = data?.usage || {};

  return {
    diagnosis,
    code,
    llmMs: Date.now() - t0,
    promptTokens: usage.prompt_tokens || 0,
    completionTokens: usage.completion_tokens || 0,
    costUsd: typeof usage.cost === "number" ? usage.cost : null,
  };
}
