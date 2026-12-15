/**
 * Built-in real-world buggy applications for ForkRace.
 * Each scenario is a complete zero-dependency Node.js project with:
 *   - One target source file with realistic production bugs
 *   - A comprehensive `node --test` suite (runs in <250ms inside Archil microVMs)
 *   - A live interactive HTTP preview server on port 3000 (exposed via sandbox.exposePort)
 */

const CHECKOUT_PRICING_JS = `/**
 * Checkout & Promo Pricing Engine
 *
 * Business rules:
 * 1. Each line item has { sku, name, unitPrice (dollars), qty (positive integer) }.
 *    Validate qty > 0 and unitPrice >= 0; throw RangeError on invalid items.
 * 2. Volume tier discount (per line item):
 *    - qty >= 10: 15% off that line item
 *    - qty >= 5:  10% off that line item
 *    - otherwise: 0%
 * 3. Promo codes (passed as array of strings, case-insensitive, whitespace trimmed):
 *    - Known codes:
 *        SAVE10  -> 10% off post-volume subtotal
 *        SAVE20  -> 20% off post-volume subtotal
 *        FLAT15  -> $15.00 off post-volume subtotal
 *    - Unknown/invalid promo codes must be ignored (recorded in \`ignoredPromos\`), never cause NaN.
 *    - Duplicate promo codes must be deduplicated (cannot apply SAVE20 twice!).
 *    - At most ONE percentage promo code may apply (pick the highest discount if multiple valid % codes are given).
 *    - Flat promo codes stack with a percentage promo, but discounted subtotal can never drop below $0.00.
 * 4. Tax:
 *    - Applied to the POST-discount subtotal (never pre-discount), at \`taxRate\` (default 0.0825).
 * 5. Shipping:
 *    - Free shipping ($0.00) ONLY when post-discount subtotal >= $100.00 (and cart is non-empty).
 *    - Otherwise flat $9.95 shipping (or $0.00 if cart is empty).
 * 6. Exact integer-cent accounting:
 *    - All monetary outputs MUST be exact numbers rounded to 2 decimal places (no 19.990000000000002 drift),
 *      and \`total === round2(discountedSubtotal + tax + shipping)\`.
 */

export const PROMO_CATALOG = {
  SAVE10: { type: "percent", value: 10 },
  SAVE20: { type: "percent", value: 20 },
  FLAT15: { type: "flat", value: 15 },
};

export function calculateCheckout({ items = [], promoCodes = [], taxRate = 0.0825 } = {}) {
  // BUG 1: Missing validation for negative qty / negative unitPrice
  let rawSubtotal = 0;
  let volumeDiscount = 0;

  for (const item of items) {
    const lineTotal = item.unitPrice * item.qty;
    rawSubtotal += lineTotal;

    // BUG 2: Off-by-one boundary (> 10 instead of >= 10, > 5 instead of >= 5)
    if (item.qty > 10) {
      volumeDiscount += lineTotal * 0.15;
    } else if (item.qty > 5) {
      volumeDiscount += lineTotal * 0.10;
    }
  }

  const afterVolume = rawSubtotal - volumeDiscount;

  // BUG 3: Does not trim/uppercase, does not deduplicate, crashes to NaN on unknown promo,
  // stacks multiple percentage promos, and allows negative subtotal!
  let promoDiscount = 0;
  const appliedPromos = [];
  const ignoredPromos = [];

  for (const code of promoCodes) {
    const rule = PROMO_CATALOG[code];
    if (rule.type === "percent") {
      promoDiscount += afterVolume * (rule.value / 100);
    } else {
      promoDiscount += rule.value;
    }
    appliedPromos.push(code);
  }

  const discountedSubtotal = afterVolume - promoDiscount;

  // BUG 4: Tax calculated on rawSubtotal instead of discountedSubtotal, and raw float drift
  const tax = rawSubtotal * taxRate;

  // BUG 5: Free shipping checked on rawSubtotal instead of discountedSubtotal (and charges shipping on empty cart!)
  const shipping = rawSubtotal >= 100 ? 0 : 9.95;

  const total = discountedSubtotal + tax + shipping;

  return {
    rawSubtotal,
    volumeDiscount,
    promoDiscount,
    discountedSubtotal,
    tax,
    shipping,
    total,
    appliedPromos,
    ignoredPromos,
  };
}
`;

const CHECKOUT_TEST_JS = `import test from "node:test";
import assert from "node:assert/strict";
import { calculateCheckout } from "../src/pricing.js";

test("1. Empty cart returns all zeros including zero shipping", () => {
  const res = calculateCheckout({ items: [] });
  assert.equal(res.rawSubtotal, 0);
  assert.equal(res.shipping, 0);
  assert.equal(res.tax, 0);
  assert.equal(res.total, 0);
});

test("2. Basic single item with exact cent rounding (no float drift)", () => {
  const res = calculateCheckout({
    items: [{ sku: "A", name: "Starter", unitPrice: 19.99, qty: 3 }],
    taxRate: 0.0825,
  });
  // 59.97 subtotal, tax 4.95, shipping 9.95 -> total 74.87
  assert.equal(res.rawSubtotal, 59.97);
  assert.equal(res.discountedSubtotal, 59.97);
  assert.equal(res.tax, 4.95);
  assert.equal(res.shipping, 9.95);
  assert.equal(res.total, 74.87);
});

test("3. Volume discount boundary: qty === 5 gets 10% off", () => {
  const res = calculateCheckout({
    items: [{ sku: "S", name: "Seat", unitPrice: 10, qty: 5 }],
    taxRate: 0,
  });
  assert.equal(res.volumeDiscount, 5);
  assert.equal(res.discountedSubtotal, 45);
});

test("4. Volume discount boundary: qty === 10 gets 15% off", () => {
  const res = calculateCheckout({
    items: [{ sku: "S", name: "Seat", unitPrice: 12, qty: 10 }],
    taxRate: 0,
  });
  assert.equal(res.volumeDiscount, 18);
  assert.equal(res.discountedSubtotal, 102);
  assert.equal(res.shipping, 0);
  assert.equal(res.total, 102);
});

test("5. Duplicate promo codes cannot stack (SAVE20 twice applies only once)", () => {
  const res = calculateCheckout({
    items: [{ sku: "P", name: "Pro", unitPrice: 100, qty: 1 }],
    promoCodes: ["SAVE20", "save20", " SAVE20 "],
    taxRate: 0,
  });
  assert.equal(res.promoDiscount, 20);
  assert.equal(res.discountedSubtotal, 80);
  assert.deepEqual(res.appliedPromos, ["SAVE20"]);
});

test("6. Unknown promo codes are ignored cleanly instead of throwing or producing NaN", () => {
  const res = calculateCheckout({
    items: [{ sku: "P", name: "Pro", unitPrice: 50, qty: 2 }],
    promoCodes: ["SAVE10", "EXPIRED99", "BOGUS"],
    taxRate: 0.1,
  });
  assert.equal(Number.isNaN(res.total), false);
  assert.equal(res.promoDiscount, 10);
  assert.equal(res.discountedSubtotal, 90);
  assert.deepEqual(res.appliedPromos, ["SAVE10"]);
  assert.deepEqual(res.ignoredPromos, ["EXPIRED99", "BOGUS"]);
});

test("7. Multiple percentage promos pick highest only, flat promo still stacks", () => {
  const res = calculateCheckout({
    items: [{ sku: "E", name: "Enterprise", unitPrice: 200, qty: 1 }],
    promoCodes: ["SAVE10", "SAVE20", "FLAT15"],
    taxRate: 0,
  });
  // Best percent is SAVE20 ($40) + FLAT15 ($15) = $55 off -> $145
  assert.equal(res.promoDiscount, 55);
  assert.equal(res.discountedSubtotal, 145);
  assert.equal(res.appliedPromos.includes("SAVE20"), true);
  assert.equal(res.appliedPromos.includes("FLAT15"), true);
  assert.equal(res.appliedPromos.includes("SAVE10"), false);
});

test("8. Tax & free-shipping threshold apply to POST-discount subtotal", () => {
  const res = calculateCheckout({
    items: [{ sku: "B", name: "Bundle", unitPrice: 110, qty: 1 }],
    promoCodes: ["SAVE20"],
    taxRate: 0.1,
  });
  // Post-discount = 88.00 (< 100 -> shipping 9.95, tax 8.80 -> total 106.75)
  assert.equal(res.discountedSubtotal, 88);
  assert.equal(res.tax, 8.8);
  assert.equal(res.shipping, 9.95);
  assert.equal(res.total, 106.75);
});

test("9. Discounted subtotal floors at $0.00 (never negative)", () => {
  const res = calculateCheckout({
    items: [{ sku: "M", name: "Mini", unitPrice: 10, qty: 1 }],
    promoCodes: ["FLAT15", "SAVE20"],
    taxRate: 0.08,
  });
  assert.equal(res.discountedSubtotal, 0);
  assert.equal(res.tax, 0);
  assert.equal(res.shipping, 9.95);
  assert.equal(res.total, 9.95);
});

test("10. Rejects negative quantity or negative price with RangeError", () => {
  assert.throws(
    () => calculateCheckout({ items: [{ sku: "X", name: "Bad", unitPrice: 10, qty: -2 }] }),
    RangeError
  );
  assert.throws(
    () => calculateCheckout({ items: [{ sku: "X", name: "Bad", unitPrice: -5, qty: 1 }] }),
    RangeError
  );
});
`;

const CHECKOUT_SERVER_JS = `import http from "node:http";
import os from "node:os";
import { execSync } from "node:child_process";
import { calculateCheckout } from "./src/pricing.js";

const LANE_NAME = process.env.FORKRACE_LANE || "Golden Base";
const MODEL_NAME = process.env.FORKRACE_MODEL || "Unpatched";

const DEMO_ORDER = {
  items: [
    { sku: "PRO-ANNUAL", name: "Pro Workspace Plan", unitPrice: 19.99, qty: 2 },
    { sku: "SEAT-ADDON", name: "Team Seats (10x Bulk)", unitPrice: 12.0, qty: 10 },
  ],
  promoCodes: ["SAVE20", "save20", "BOGUS"],
  taxRate: 0.0825,
};

function runSuiteSnapshot() {
  try {
    const out = execSync("node --test test/pricing.test.js", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const pass = Number((out.match(/pass (\\d+)/) || [])[1] || 0);
    const fail = Number((out.match(/fail (\\d+)/) || [])[1] || 0);
    return { pass, fail, total: pass + fail || 10, ok: fail === 0 };
  } catch (err) {
    const out = String(err.stdout || "") + String(err.stderr || "");
    const pass = Number((out.match(/pass (\\d+)/) || [])[1] || 0);
    const fail = Number((out.match(/fail (\\d+)/) || [])[1] || 0);
    return { pass, fail, total: pass + fail || 10, ok: false };
  }
}

function safeCompute() {
  try {
    return { ok: true, data: calculateCheckout(DEMO_ORDER) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

const suite = runSuiteSnapshot();

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ lane: LANE_NAME, model: MODEL_NAME, host: os.hostname(), pid: process.pid, suite, checkout: safeCompute() }));
    return;
  }

  const calc = safeCompute();
  const isHealthy = suite.ok && calc.ok && !Number.isNaN(calc.data.total);
  const statusInk = isHealthy ? "#146C43" : "#B42318";
  const statusBg = isHealthy ? "#ECF7F1" : "#FEF3F2";
  const statusBorder = isHealthy ? "#B7DFC9" : "#FECDCA";
  const fmt = (v) => (typeof v === "number" && !Number.isNaN(v) ? "$" + v.toFixed(2) : "NaN");

  const html = \`<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Preview · \${LANE_NAME}</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: "Geist", -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif;
    background: #FDFCFA; color: #121110; padding: 14px 16px; font-size: 12.5px;
    font-variant-numeric: tabular-nums;
  }
  .top { display: flex; justify-content: space-between; align-items: center; padding-bottom: 10px; margin-bottom: 10px; border-bottom: 1px solid #E4E2DE; gap: 8px; }
  .pill { font-family: "Geist Mono", ui-monospace, monospace; font-weight: 600; font-size: 10.5px; padding: 2px 7px; border-radius: 4px; color: \${statusInk}; background: \${statusBg}; border: 1px solid \${statusBorder}; letter-spacing: 0.02em; }
  .meta { font-family: "Geist Mono", ui-monospace, monospace; font-size: 10px; color: #6E6B66; }
  .section-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.06em; color: #6E6B66; margin-bottom: 6px; }
  .row { display: flex; justify-content: space-between; padding: 5px 0; border-bottom: 1px solid #EFECE7; }
  .row:last-of-type { border-bottom: none; }
  .muted { color: #6E6B66; }
  .mono { font-family: "Geist Mono", ui-monospace, monospace; }
  .tags { display: flex; gap: 5px; flex-wrap: wrap; padding: 7px 0; border-bottom: 1px solid #EFECE7; }
  .tag { font-size: 10px; padding: 1px 6px; border-radius: 3px; background: #F4F2EE; border: 1px solid #E4E2DE; color: #4A4844; font-family: "Geist Mono", ui-monospace, monospace; }
  .total { font-size: 17px; font-weight: 700; color: \${statusInk}; margin-top: 8px; padding-top: 8px; border-top: 1px solid #121110; display: flex; justify-content: space-between; align-items: baseline; letter-spacing: -0.02em; }
  .err { margin-top: 8px; padding: 8px 10px; background: #FEF3F2; border: 1px solid #FECDCA; color: #B42318; border-radius: 5px; font-family: ui-monospace, monospace; font-size: 11px; }
</style>
</head>
<body>
  <div class="top">
    <span class="pill">\${isHealthy ? "PASS" : "FAIL"} · \${suite.pass}/\${suite.total}</span>
    <span class="meta">host \${os.hostname().slice(0, 11)} · pid \${process.pid}</span>
  </div>
  <div class="section-title">Checkout Simulation</div>
  <div class="row"><span>2× Pro Plan (\$19.99)</span><span class="mono">\$39.98</span></div>
  <div class="row"><span>10× Team Seats (\$12.00)</span><span class="mono">\$120.00</span></div>
  <div class="tags">
    <span class="tag">SAVE20</span><span class="tag">save20 (dup)</span><span class="tag">BOGUS</span>
  </div>
  \${calc.ok ? \`
    <div class="row"><span class="muted">Volume discount (15%)</span><span class="mono">-\${fmt(calc.data.volumeDiscount)}</span></div>
    <div class="row"><span class="muted">Promo discount</span><span class="mono">-\${fmt(calc.data.promoDiscount)}</span></div>
    <div class="row"><span class="muted">Tax (8.25%)</span><span class="mono">\${fmt(calc.data.tax)}</span></div>
    <div class="row"><span class="muted">Shipping</span><span class="mono">\${fmt(calc.data.shipping)}</span></div>
    <div class="total"><span>Total</span><span class="mono">\${fmt(calc.data.total)}</span></div>
  \` : \`
    <div class="err">Runtime error: \${calc.error}</div>
  \`}
</body>
</html>\`;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(3000, "0.0.0.0", () => {
  console.log("Preview server ready on :3000");
});
`;

const LIMITER_SRC_JS = `/**
 * Token-Bucket API Rate Limiter & Auth Guard
 *
 * Business rules:
 * 1. createLimiter({ capacity, refillPerSec, validKeys })
 *    - capacity: max tokens in bucket (positive number)
 *    - refillPerSec: tokens added per second (non-negative number)
 *    - validKeys: array of valid API key strings
 * 2. checkRequest({ headers = {}, clientId, cost = 1, nowMs = Date.now() }):
 *    - Auth check:
 *      * Look up \`x-api-key\` header CASE-INSENSITIVELY (e.g. \`X-API-Key\`, \`x-api-key\`).
 *      * Must trim whitespace and validate against \`validKeys\` using crypto.timingSafeEqual
 *        (returning { allowed: false, status: 401, error: "unauthorized", remaining: 0, retryAfterSec: 0 } if missing/invalid).
 *    - Input validation:
 *      * Reject cost <= 0 or !Number.isFinite(cost) with RangeError.
 *    - Token refill:
 *      * Elapsed seconds = Math.max(0, (nowMs - bucket.lastMs) / 1000) — clock skew backwards MUST NOT subtract tokens!
 *      * Refilled tokens MUST be capped at \`capacity\`.
 *    - Decision:
 *      * If tokens >= cost: deduct cost, return { allowed: true, status: 200, remaining: Math.floor(tokens), retryAfterSec: 0 }.
 *      * If tokens < cost: do NOT deduct tokens; compute \`retryAfterSec = Math.ceil((cost - tokens) / refillPerSec)\`
 *        (minimum 1 when refillPerSec > 0, or Infinity if refillPerSec === 0);
 *        return { allowed: false, status: 429, error: "rate_limited", remaining: Math.floor(tokens), retryAfterSec }.
 *    - Isolation:
 *      * Each \`clientId\` has its own independent token bucket.
 */

export function createLimiter({ capacity = 5, refillPerSec = 1, validKeys = ["sk_live_demo"] } = {}) {
  const buckets = new Map();

  return {
    checkRequest({ headers = {}, clientId = "anon", cost = 1, nowMs = Date.now() } = {}) {
      // BUG 1: Case-sensitive lookup misses "X-API-Key"
      const apiKey = headers["x-api-key"];
      if (!apiKey || !validKeys.includes(apiKey)) {
        return { allowed: false, status: 401, error: "unauthorized", remaining: 0, retryAfterSec: 0 };
      }

      // BUG 2: No validation for cost <= 0 or NaN
      let bucket = buckets.get(clientId);
      if (!bucket) {
        bucket = { tokens: capacity, lastMs: nowMs };
        buckets.set(clientId, bucket);
      }

      // BUG 3: Negative clock skew subtracts tokens, and refill is not capped at capacity!
      const elapsedSec = (nowMs - bucket.lastMs) / 1000;
      bucket.tokens = bucket.tokens + elapsedSec * refillPerSec;
      bucket.lastMs = nowMs;

      if (bucket.tokens >= cost) {
        bucket.tokens -= cost;
        return { allowed: true, status: 200, remaining: Math.floor(bucket.tokens), retryAfterSec: 0 };
      }

      // BUG 4: Uses Math.floor (returns 0 instead of ceiling >= 1) and mutates tokens on rejection!
      bucket.tokens -= cost;
      const retryAfterSec = Math.floor((cost - bucket.tokens) / refillPerSec);
      return { allowed: false, status: 429, error: "rate_limited", remaining: Math.floor(bucket.tokens), retryAfterSec };
    },
  };
}
`;

const LIMITER_TEST_JS = `import test from "node:test";
import assert from "node:assert/strict";
import { createLimiter } from "../src/limiter.js";

test("1. Missing API key returns 401 unauthorized", () => {
  const lim = createLimiter({ validKeys: ["sk_live_123"] });
  const res = lim.checkRequest({ headers: {}, clientId: "c1", nowMs: 1000 });
  assert.equal(res.status, 401);
  assert.equal(res.allowed, false);
});

test("2. Case-insensitive X-API-Key header works with trimmed whitespace", () => {
  const lim = createLimiter({ validKeys: ["sk_live_123"] });
  const res = lim.checkRequest({ headers: { "X-API-Key": " sk_live_123 " }, clientId: "c1", nowMs: 1000 });
  assert.equal(res.status, 200);
  assert.equal(res.allowed, true);
});

test("3. Allows burst up to capacity then returns 429", () => {
  const lim = createLimiter({ capacity: 3, refillPerSec: 1, validKeys: ["k"] });
  assert.equal(lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 }).status, 200);
  assert.equal(lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 }).status, 200);
  assert.equal(lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 }).status, 200);
  const blocked = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.allowed, false);
});

test("4. Rejected 429 request must NOT deduct tokens into negative balance", () => {
  const lim = createLimiter({ capacity: 1, refillPerSec: 1, validKeys: ["k"] });
  lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 });
  const r429 = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 100 });
  assert.equal(r429.status, 429);
  assert.ok(r429.remaining >= 0);
  // After 1000ms total, token should have refilled cleanly!
  const recovered = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 1000 });
  assert.equal(recovered.status, 200);
});

test("5. Retry-After rounds UP with Math.ceil (never 0 on 429)", () => {
  const lim = createLimiter({ capacity: 1, refillPerSec: 2, validKeys: ["k"] });
  lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 });
  const blocked = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 100 });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.retryAfterSec, 1);
});

test("6. Refill caps at capacity even after long idle period", () => {
  const lim = createLimiter({ capacity: 2, refillPerSec: 10, validKeys: ["k"] });
  lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 0 });
  const afterIdle = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 60_000 });
  assert.equal(afterIdle.remaining, 1);
});

test("7. Backwards clock skew does not drain bucket", () => {
  const lim = createLimiter({ capacity: 3, refillPerSec: 1, validKeys: ["k"] });
  lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 5000 });
  const skewed = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c1", nowMs: 1000 });
  assert.equal(skewed.status, 200);
  assert.equal(skewed.remaining, 1);
});

test("8. Clients have independent buckets", () => {
  const lim = createLimiter({ capacity: 1, refillPerSec: 1, validKeys: ["k"] });
  lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "alice", nowMs: 0 });
  const bob = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "bob", nowMs: 0 });
  assert.equal(bob.status, 200);
});

test("9. Rejects zero, negative, or NaN cost with RangeError", () => {
  const lim = createLimiter({ capacity: 5, refillPerSec: 1, validKeys: ["k"] });
  assert.throws(() => lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c", cost: 0 }), RangeError);
  assert.throws(() => lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c", cost: -3 }), RangeError);
  assert.throws(() => lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c", cost: NaN }), RangeError);
});

test("10. Multi-token cost works cleanly", () => {
  const lim = createLimiter({ capacity: 5, refillPerSec: 1, validKeys: ["k"] });
  const r1 = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c", cost: 3, nowMs: 0 });
  assert.equal(r1.status, 200);
  assert.equal(r1.remaining, 2);
  const r2 = lim.checkRequest({ headers: { "x-api-key": "k" }, clientId: "c", cost: 3, nowMs: 0 });
  assert.equal(r2.status, 429);
  assert.equal(r2.retryAfterSec, 1);
});
`;

const LIMITER_SERVER_JS = `import http from "node:http";
import os from "node:os";
import { execSync } from "node:child_process";
import { createLimiter } from "./src/limiter.js";

const LANE_NAME = process.env.FORKRACE_LANE || "Golden Base";

function runSuiteSnapshot() {
  try {
    const out = execSync("node --test test/limiter.test.js", { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const pass = Number((out.match(/pass (\\d+)/) || [])[1] || 0);
    const fail = Number((out.match(/fail (\\d+)/) || [])[1] || 0);
    return { pass, fail, total: pass + fail || 10, ok: fail === 0 };
  } catch (err) {
    const out = String(err.stdout || "") + String(err.stderr || "");
    const pass = Number((out.match(/pass (\\d+)/) || [])[1] || 0);
    const fail = Number((out.match(/fail (\\d+)/) || [])[1] || 0);
    return { pass, fail, total: pass + fail || 10, ok: false };
  }
}

function simulateTraffic() {
  const lim = createLimiter({ capacity: 2, refillPerSec: 2, validKeys: ["sk_live_demo"] });
  const checks = [
    { label: "Req #1 (X-API-Key)", res: lim.checkRequest({ headers: { "X-API-Key": "sk_live_demo" }, clientId: "u1", nowMs: 0 }) },
    { label: "Req #2 (burst)", res: lim.checkRequest({ headers: { "x-api-key": "sk_live_demo" }, clientId: "u1", nowMs: 0 }) },
    { label: "Req #3 (over cap)", res: lim.checkRequest({ headers: { "x-api-key": "sk_live_demo" }, clientId: "u1", nowMs: 100 }) },
    { label: "Req #4 (after 1s)", res: lim.checkRequest({ headers: { "x-api-key": "sk_live_demo" }, clientId: "u1", nowMs: 1000 }) },
  ];
  return checks;
}

const suite = runSuiteSnapshot();

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ lane: LANE_NAME, host: os.hostname(), pid: process.pid, suite }));
    return;
  }
  const sim = simulateTraffic();
  const ink = suite.ok ? "#146C43" : "#B42318";
  const bg = suite.ok ? "#ECF7F1" : "#FEF3F2";
  const bd = suite.ok ? "#B7DFC9" : "#FECDCA";
  const rows = sim.map(({ label, res: r }) => {
    const c = r.status === 200 ? "#146C43" : r.status === 429 ? "#9A4D09" : "#B42318";
    return \`<div class="row"><span>\${label}</span><span style="color:\${c};font-weight:600;">HTTP \${r.status} · rem \${r.remaining} · retry \${r.retryAfterSec}s</span></div>\`;
  }).join("");

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(\`<!doctype html><html><head><meta charset="utf-8"/><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:"Geist",-apple-system,sans-serif;background:#FDFCFA;color:#121110;padding:14px 16px;font-size:12px;font-variant-numeric:tabular-nums}
    .top{display:flex;justify-content:space-between;align-items:center;padding-bottom:10px;margin-bottom:10px;border-bottom:1px solid #E4E2DE}
    .pill{font-family:ui-monospace,monospace;font-weight:600;font-size:10.5px;padding:2px 7px;border-radius:4px;color:\${ink};background:\${bg};border:1px solid \${bd}}
    .title{font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:0.06em;color:#6E6B66;margin-bottom:6px}
    .row{display:flex;justify-content:space-between;padding:7px 0;border-bottom:1px solid #EFECE7;font-family:ui-monospace,monospace;font-size:11px}
    .row:last-child{border:none}
  </style></head><body>
    <div class="top"><span class="pill">\${suite.ok ? "PASS" : "FAIL"} · \${suite.pass}/\${suite.total}</span><span style="color:#6E6B66;font-family:ui-monospace,monospace;font-size:10px">host \${os.hostname().slice(0,11)} · pid \${process.pid}</span></div>
    <div class="title">Traffic Burst Probe</div>\${rows}
  </body></html>\`);
});

server.listen(3000, "0.0.0.0", () => console.log("Limiter preview ready on :3000"));
`;

export const SCENARIOS = {
  "checkout-engine": {
    id: "checkout-engine",
    title: "Checkout & Promo Pricing Engine",
    subtitle: "5 real production billing bugs (stacking exploit, NaN crash, float drift, tax & shipping order)",
    targetFile: "src/pricing.js",
    testFile: "test/pricing.test.js",
    testCommand: "node --test test/pricing.test.js",
    files: {
      "package.json": JSON.stringify({ name: "checkout-engine", type: "module" }, null, 2),
      "src/pricing.js": CHECKOUT_PRICING_JS,
      "test/pricing.test.js": CHECKOUT_TEST_JS,
      "server.js": CHECKOUT_SERVER_JS,
    },
  },
  "rate-limiter": {
    id: "rate-limiter",
    title: "API Token-Bucket Rate Limiter & Auth Guard",
    subtitle: "4 real gateway bugs (header case bypass, clock skew drain, negative bucket, Retry-After 0s)",
    targetFile: "src/limiter.js",
    testFile: "test/limiter.test.js",
    testCommand: "node --test test/limiter.test.js",
    files: {
      "package.json": JSON.stringify({ name: "rate-limiter", type: "module" }, null, 2),
      "src/limiter.js": LIMITER_SRC_JS,
      "test/limiter.test.js": LIMITER_TEST_JS,
      "server.js": LIMITER_SERVER_JS,
    },
  },
};

export const DEFAULT_RACERS = [
  {
    id: "lane-openai",
    lab: "OpenAI",
    model: "openai/gpt-6.3-astra",
    persona: "Clean Architect",
    strategy: "Refactor cleanly with crystal-clear helper functions, integer-cent math, and zero redundant branches.",
    color: "#10b981",
  },
  {
    id: "lane-anthropic",
    lab: "Anthropic",
    model: "anthropic/claude-sonnet-5.5",
    persona: "Minimalist Surgeon",
    strategy: "Make the smallest, safest surgical patch that fixes every failing invariant with minimal diff churn.",
    color: "#f59e0b",
  },
  {
    id: "lane-google",
    lab: "Google",
    model: "google/gemini-4-neon",
    persona: "Edge-Case Detective",
    strategy: "Audit every boundary condition, defensive validation, and rounding edge case systematically.",
    color: "#3b82f6",
  },
];

export const AVAILABLE_MODELS = [
  { lab: "OpenAI", model: "openai/gpt-6.3-astra", label: "OpenAI · GPT-6.3 Astra" },
  { lab: "Anthropic", model: "anthropic/claude-sonnet-5.5", label: "Anthropic · Claude Sonnet 5.5" },
  { lab: "Anthropic", model: "anthropic/claude-fable-5.2", label: "Anthropic · Claude Fable 5.2" },
  { lab: "Google", model: "google/gemini-4-neon", label: "Google · Gemini 4 Neon" },
  { lab: "DeepSeek", model: "deepseek/deepseek-v4.1-flash-1214", label: "DeepSeek · V4.1 Flash (1214)" },
  { lab: "Qwen", model: "qwen/qwen4-max", label: "Qwen · Qwen4 Max" },
  { lab: "xAI", model: "x-ai/grok-4.7", label: "xAI · Grok 4.7" },
  { lab: "Z.ai", model: "z-ai/glm-5.4", label: "Z.ai · GLM 5.4" },
  { lab: "MoonshotAI", model: "moonshotai/kimi-k3.1-pro", label: "Moonshot · Kimi K3.1 Pro" },
  { lab: "Meta", model: "meta/muse-wonder", label: "Meta · Muse Wonder" },
  { lab: "Mistral", model: "mistralai/mistral-large-4-0", label: "Mistral · Large 4" },
];
