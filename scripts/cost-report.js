// Cost report from usage/usage.jsonl: one row per chat message (turn), then averages and totals by model.
// Prices come from pricing.json (USD per 1M tokens). Run: npm run cost [-- --last 10] [-- --since 2026-12-07T15:00]
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { USAGE_FILE, groupByTurn, rowCost } from '../server/usage.js';

const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const last = Number(opt('--last')) || null;
const since = opt('--since');

const pricingFile = fileURLToPath(new URL('../pricing.json', import.meta.url));
const pricing = existsSync(pricingFile) ? JSON.parse(readFileSync(pricingFile, 'utf8')) : { models: {} };
const models = pricing.models || {};
const webPer1k = pricing.web_search_per_1k_calls ?? null;

if (!existsSync(USAGE_FILE)) {
  console.log('No usage logged yet. Start the app (npm start), send some chat messages, then run this again.');
  process.exit(0);
}

let rows = readFileSync(USAGE_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
if (since) rows = rows.filter((r) => r.ts >= since);
let turns = groupByTurn(rows);
if (last) turns = turns.slice(-last);

const money = (n) => (n == null ? 'n/a' : `$${n.toFixed(4)}`);
const k = (n) => n.toLocaleString('en-US');
const turnCost = (t) => {
  const costs = t.rows.map((r) => rowCost(r, models, webPer1k));
  return costs.some((c) => c == null) ? null : costs.reduce((s, c) => s + c, 0);
};

console.log(`Prices: ${pricing.checked_on ? `checked ${pricing.checked_on}` : 'NOT SET (fill in pricing.json)'}${pricing.source ? ` from ${pricing.source}` : ''}\n`);
console.table(turns.map((t) => ({
  time: t.start.slice(0, 19).replace('T', ' '),
  turn: t.turn,
  'model calls': t.calls,
  'chat rounds': t.chat_rounds,
  'web searches': t.web_searches,
  'input tok': k(t.input_tokens),
  'cached tok': k(t.cached_input_tokens),
  'output tok': k(t.output_tokens),
  'reasoning tok': k(t.reasoning_tokens),
  seconds: (t.ms / 1000).toFixed(1),
  cost: money(turnCost(t)),
})));

const chatTurns = turns.filter((t) => t.turn !== 'background');
if (chatTurns.length) {
  const avg = (f) => chatTurns.reduce((s, t) => s + f(t), 0) / chatTurns.length;
  const costs = chatTurns.map(turnCost);
  const avgCost = costs.some((c) => c == null) ? null : costs.reduce((s, c) => s + c, 0) / costs.length;
  console.log(`\nAverage per chat message (${chatTurns.length} messages): ${avg((t) => t.calls).toFixed(1)} model calls, ` +
    `${k(Math.round(avg((t) => t.input_tokens)))} input tokens, ${k(Math.round(avg((t) => t.output_tokens)))} output tokens, ` +
    `${avg((t) => t.web_searches).toFixed(1)} web searches, ${(avg((t) => t.ms) / 1000).toFixed(1)} s, ${money(avgCost)}`);
}

const byModel = {};
for (const r of turns.flatMap((t) => t.rows)) {
  const m = (byModel[r.model] ||= { calls: 0, input: 0, cached: 0, output: 0, searches: 0, cost: 0, priced: true });
  m.calls++; m.input += r.input_tokens; m.cached += r.cached_input_tokens; m.output += r.output_tokens; m.searches += r.web_searches;
  const c = rowCost(r, models, webPer1k);
  if (c == null) m.priced = false; else m.cost += c;
}
console.log('\nTotals by model:');
console.table(Object.entries(byModel).map(([model, m]) => ({
  model, calls: m.calls, 'input tok': k(m.input), 'cached tok': k(m.cached), 'output tok': k(m.output), 'web searches': m.searches, cost: m.priced ? money(m.cost) : 'n/a',
})));
