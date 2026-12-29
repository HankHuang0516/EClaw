'use strict';
/**
 * Number-invariant checks (board card 1347).
 * Pure functions: each returns { id, ok, detail } and never throws on bad
 * input — a malformed report is a failed check, not a crashed patrol.
 * Shared by the daily regression report (board card 1338) and patrol;
 * do not build a second copy of these rules elsewhere.
 */
function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function result(id, ok, detail) { return { id, ok: !!ok, detail }; }

// I1 produced = published + pending + discarded
function checkI1({ produced, published, pending, discarded } = {}) {
  const [a, b, c, d] = [produced, published, pending, discarded].map(num);
  if ([a, b, c, d].includes(null)) return result('I1', false, 'missing/non-numeric field');
  const sum = b + c + d;
  return result('I1', a === sum, `produced=${a} published+pending+discarded=${sum} diff=${a - sum}`);
}

// I2 parts sum to total (e.g. selling+sold+deleted+unknown+unchecked = list size)
function checkI2({ total, parts } = {}) {
  const t = num(total);
  if (t === null || !parts || typeof parts !== 'object') return result('I2', false, 'missing total/parts');
  let sum = 0;
  for (const [k, v] of Object.entries(parts)) {
    const n = num(v);
    if (n === null || n < 0) return result('I2', false, `part ${k} invalid: ${v}`);
    sum += n;
  }
  return result('I2', sum === t, `parts sum=${sum} total=${t} diff=${sum - t}`);
}

// I3 group total = sum of breakdown; external count diff must be explained per person
function checkI3({ recorded, breakdown, external, explainedDiff } = {}) {
  const r = num(recorded);
  if (r === null || !Array.isArray(breakdown)) return result('I3', false, 'missing recorded/breakdown');
  let sum = 0;
  for (const v of breakdown) { const n = num(v); if (n === null) return result('I3', false, 'breakdown non-numeric'); sum += n; }
  if (sum !== r) return result('I3', false, `recorded=${r} breakdown sum=${sum} diff=${r - sum}`);
  const e = num(external);
  if (e !== null && e !== r) {
    const x = num(explainedDiff);
    if (x === null || Math.abs(e - r) !== x) return result('I3', false, `recorded=${r} external=${e} diff=${e - r} explained=${explainedDiff}`);
  }
  return result('I3', true, `recorded=${r} breakdown sum=${sum} external=${external} explained=${explainedDiff ?? 0}`);
}

// I5 references must be clickable: card refs written as board-card N, no bare
// #NNNN for Hank, attachment links without guessed suffix, URLs well-formed.
function checkI5({ text, urls } = {}) {
  if (typeof text !== 'string' && !Array.isArray(urls)) return result('I5', false, 'missing text/urls');
  if (urls !== undefined && !Array.isArray(urls)) return result('I5', false, 'urls not an array');
  const problems = [];
  if (typeof text === 'string') {
    // bare internal command numbers like "#7172" without board-card wording nearby
    for (const m of text.matchAll(/(?<!看板卡\s?)(?<!card\s)#(\d{3,5})\b/g)) problems.push(`bare ref #${m[1]}`);
  }
  for (const u of urls || []) {
    let parsed;
    try { parsed = new URL(u); } catch { problems.push(`bad url ${u}`); continue; }
    if (/\/attachments\/\d+\.(webp|png|jpg|jpeg|gif)$/i.test(parsed.pathname)) problems.push(`attachment suffix guess ${u}`);
  }
  return result('I5', problems.length === 0, problems.length ? problems.join('; ') : 'refs clickable form ok');
}

// I6 expected runs = actual runs + missed, every missed line names an owner
function checkI6({ lines } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return result('I6', false, 'no lines');
  const problems = [];
  let expected = 0, actual = 0;
  for (const l of lines) {
    const e = num(l.expected), a = num(l.actual);
    if (e === null || a === null) { problems.push(`${l.name}: non-numeric`); continue; }
    expected += e; actual += a;
    if (a < e && !l.owner) problems.push(`${l.name}: missed ${e - a} without owner`);
    if (a > e) problems.push(`${l.name}: actual ${a} > expected ${e}`);
  }
  const missed = expected - actual;
  return result('I6', problems.length === 0, `expected=${expected} actual=${actual} missed=${missed}` + (problems.length ? '; ' + problems.join('; ') : ''));
}

// I7 inventory coverage: checked = covered; missing-field counts each <= total
// and per-item missing flags recount to the reported counts.
function checkI7({ checked, items, reported } = {}) {
  const c = num(checked);
  if (c === null || !Array.isArray(items)) return result('I7', false, 'missing checked/items');
  if (items.length !== c) return result('I7', false, `checked=${c} items=${items.length} diff=${c - items.length}`);
  const recount = {};
  for (const it of items) for (const f of ['owner', 'schedule', 'faces']) {
    if (!it[f] || it[f] === '缺') recount[f] = (recount[f] || 0) + 1;
  }
  for (const f of ['owner', 'schedule', 'faces']) {
    const rep = num(reported && reported[f]);
    const got = recount[f] || 0;
    if (rep === null) return result('I7', false, `reported.${f} missing (recount=${got})`);
    if (rep !== got) return result('I7', false, `missing ${f}: reported=${rep} recount=${got} diff=${rep - got}`);
    if (rep > c) return result('I7', false, `missing ${f}=${rep} > checked=${c}`);
  }
  return result('I7', true, `checked=covered=${c} missing owner=${recount.owner || 0} schedule=${recount.schedule || 0} faces=${recount.faces || 0}`);
}

const CHECKS = { I1: checkI1, I2: checkI2, I3: checkI3, I5: checkI5, I6: checkI6, I7: checkI7 };
function runAll(input = {}) {
  const results = Object.entries(CHECKS).map(([id, fn]) => fn(input[id] || {}));
  return { ok: results.every(r => r.ok), results };
}
module.exports = { checkI1, checkI2, checkI3, checkI5, checkI6, checkI7, runAll, CHECKS };
