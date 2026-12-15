/**
 * Pure-JS unified diff generator & patch stats calculator (zero dependencies).
 */
export function computeDiff(oldText, newText, fileName = "src/pricing.js") {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");

  // Myers / LCS DP table (fast for files < 1000 lines)
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const ops = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      ops.push({ type: " ", line: a[i], oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "-", line: a[i], oldLine: i + 1 });
      i++;
    } else {
      ops.push({ type: "+", line: b[j], newLine: j + 1 });
      j++;
    }
  }
  while (i < m) {
    ops.push({ type: "-", line: a[i], oldLine: i + 1 });
    i++;
  }
  while (j < n) {
    ops.push({ type: "+", line: b[j], newLine: j + 1 });
    j++;
  }

  let added = 0;
  let removed = 0;
  for (const op of ops) {
    if (op.type === "+") added++;
    if (op.type === "-") removed++;
  }

  // Group into unified hunks with 3 lines of context
  const CONTEXT = 3;
  const changeIndices = [];
  ops.forEach((op, idx) => {
    if (op.type !== " ") changeIndices.push(idx);
  });

  if (changeIndices.length === 0) {
    return {
      unified: `--- a/${fileName}\n+++ b/${fileName}\n(no changes)`,
      added: 0,
      removed: 0,
      changedLines: 0,
    };
  }

  const hunks = [];
  let hunkStart = Math.max(0, changeIndices[0] - CONTEXT);
  let hunkEnd = Math.min(ops.length - 1, changeIndices[0] + CONTEXT);

  for (let k = 1; k < changeIndices.length; k++) {
    const nextStart = Math.max(0, changeIndices[k] - CONTEXT);
    const nextEnd = Math.min(ops.length - 1, changeIndices[k] + CONTEXT);
    if (nextStart <= hunkEnd + 1) {
      hunkEnd = nextEnd;
    } else {
      hunks.push([hunkStart, hunkEnd]);
      hunkStart = nextStart;
      hunkEnd = nextEnd;
    }
  }
  hunks.push([hunkStart, hunkEnd]);

  const lines = [`--- a/${fileName}`, `+++ b/${fileName}`];
  for (const [start, end] of hunks) {
    const slice = ops.slice(start, end + 1);
    const oldCount = slice.filter((x) => x.type !== "+").length;
    const newCount = slice.filter((x) => x.type !== "-").length;
    const firstOld = slice.find((x) => x.oldLine != null)?.oldLine ?? 1;
    const firstNew = slice.find((x) => x.newLine != null)?.newLine ?? 1;
    lines.push(`@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`);
    for (const op of slice) {
      lines.push(`${op.type}${op.line}`);
    }
  }

  return {
    unified: lines.join("\n"),
    added,
    removed,
    changedLines: added + removed,
  };
}
