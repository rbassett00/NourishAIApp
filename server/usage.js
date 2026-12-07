// Token-usage logging for the cost report. Records numbers only (model, tokens, web searches, time),
// never message text, one JSON line per model call in usage/usage.jsonl. Turn it off with USAGE_LOG=off.
import { appendFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';

export const USAGE_DIR = fileURLToPath(new URL('../usage/', import.meta.url));
export const USAGE_FILE = `${USAGE_DIR}usage.jsonl`;

/** A turn id from the client header: the chat message a call belongs to. Anything else is dropped. */
export function cleanTurnId(value) {
  const v = String(value || '');
  return /^[a-z0-9_-]{1,40}$/i.test(v) ? v : null;
}

/**
 * One log row from an OpenAI response. Works for the Responses API (input_tokens_details /
 * output_tokens_details) and the transcription API (input_token_details.audio_tokens).
 */
export function usageRow({ endpoint, turn = null, model, usage = {}, output = [], ms = 0, ts = new Date().toISOString() }) {
  const u = usage || {};
  return {
    ts,
    turn,
    endpoint,
    model: model || 'unknown',
    input_tokens: u.input_tokens ?? 0,
    cached_input_tokens: u.input_tokens_details?.cached_tokens ?? 0,
    audio_input_tokens: u.input_token_details?.audio_tokens ?? 0,
    output_tokens: u.output_tokens ?? 0,
    reasoning_tokens: u.output_tokens_details?.reasoning_tokens ?? 0,
    web_searches: (output || []).filter((o) => o.type === 'web_search_call').length,
    ms,
  };
}

export async function recordUsage(meta) {
  if (String(config.USAGE_LOG).toLowerCase() === 'off') return;
  try {
    await mkdir(USAGE_DIR, { recursive: true });
    await appendFile(USAGE_FILE, `${JSON.stringify(usageRow(meta))}\n`);
  } catch (err) {
    console.error(`usage log failed: ${err.message}`);
  }
}

/** Price entry for a model: exact name, else the longest configured name it starts with (dated snapshots). */
export function priceFor(model, pricing = {}) {
  if (pricing[model]) return pricing[model];
  const key = Object.keys(pricing).filter((k) => model.startsWith(k)).sort((a, b) => b.length - a.length)[0];
  return key ? pricing[key] : null;
}

/**
 * Cost of one row in USD, or null when a needed price is missing.
 * Cached input is a discounted part of input_tokens; reasoning tokens are already inside output_tokens.
 * Audio input (speech-to-text) is priced separately when the model lists an audio_input price.
 */
export function rowCost(row, pricing = {}, webSearchPer1k = null) {
  const p = priceFor(row.model, pricing);
  if (!p || p.input == null || p.output == null) return null;
  const perM = (n, rate) => (n * rate) / 1e6;
  const audio = row.audio_input_tokens || 0;
  const cached = row.cached_input_tokens || 0;
  const textIn = Math.max(row.input_tokens - cached - audio, 0);
  let cost = perM(textIn, p.input) + perM(cached, p.cached_input ?? p.input) + perM(row.output_tokens, p.output);
  if (audio) {
    if (p.audio_input == null) return null;
    cost += perM(audio, p.audio_input);
  }
  if (row.web_searches) {
    if (webSearchPer1k == null) return null;
    cost += (row.web_searches * webSearchPer1k) / 1000;
  }
  return cost;
}

/** Group rows by chat message (turn). Calls with no turn (weekly note) are grouped as "background". */
export function groupByTurn(rows) {
  const groups = new Map();
  for (const r of rows) {
    const key = r.turn || 'background';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  return [...groups.entries()].map(([turn, list]) => ({
    turn,
    start: list[0].ts,
    calls: list.length,
    chat_rounds: list.filter((r) => r.endpoint === 'chat').length,
    web_searches: list.reduce((s, r) => s + r.web_searches, 0),
    input_tokens: list.reduce((s, r) => s + r.input_tokens, 0),
    cached_input_tokens: list.reduce((s, r) => s + r.cached_input_tokens, 0),
    output_tokens: list.reduce((s, r) => s + r.output_tokens, 0),
    reasoning_tokens: list.reduce((s, r) => s + r.reasoning_tokens, 0),
    ms: list.reduce((s, r) => s + r.ms, 0),
    rows: list,
  }));
}
