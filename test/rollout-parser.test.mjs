import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, appendFileSync, writeFileSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeFsPath } from '../src/backend/codex-paths.mjs';
import { PricingCatalog } from '../src/backend/pricing.mjs';
import { parseRolloutContentForTest, RolloutParserCache } from '../src/backend/rollout-parser.mjs';

test('normalizeFsPath strips Windows extended prefixes cleanly', () => {
  assert.equal(normalizeFsPath('\\\\?\\D:\\gpt\\Codex\\file.jsonl'), 'D:\\gpt\\Codex\\file.jsonl');
  assert.equal(normalizeFsPath('\\\\?\\UNC\\server\\share\\a.jsonl'), '\\\\server\\share\\a.jsonl');
  assert.equal(normalizeFsPath('C:\\Users\\test\\.codex'), 'C:\\Users\\test\\.codex');
});

test('Rollout parser computes exact per-step TTFT, TPS, 8-channel context, and rate limits', () => {
  const pricing = new PricingCatalog();
  const baseMs = Date.parse('2026-12-04T10:00:00.000Z');
  const lines = [
    {
      timestamp: new Date(baseMs).toISOString(),
      type: 'session_meta',
      payload: {
        session_id: 'sess-1',
        cwd: 'D:\\work\\demo',
        originator: 'codex_work_desktop',
        source: 'vscode',
        base_instructions: 'A'.repeat(3600),
      },
    },
    {
      timestamp: new Date(baseMs + 50).toISOString(),
      type: 'turn_context',
      payload: {
        turn_id: 'turn-1',
        root_turn_id: 'turn-1',
        model: 'gpt-6.1-sol',
        effort: 'high',
      },
    },
    {
      timestamp: new Date(baseMs + 100).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'task_started',
        turn_id: 'turn-1',
        root_turn_id: 'turn-1',
        started_at: Math.floor((baseMs + 100) / 1000),
        model_context_window: 475000,
      },
    },
    {
      timestamp: new Date(baseMs + 100).toISOString(),
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: 'Build a monitor plugin for Codex'.repeat(20) },
    },
    {
      timestamp: new Date(baseMs + 100).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        started_at_ms: baseMs + 100,
        completed_at_ms: baseMs + 100,
        item: { type: 'UserMessage' },
      },
    },
    {
      timestamp: new Date(baseMs + 4100).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        started_at_ms: baseMs + 2100, // TTFT = 2000ms
        completed_at_ms: baseMs + 4100,
        item: { type: 'Reasoning' },
      },
    },
    {
      timestamp: new Date(baseMs + 6100).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        started_at_ms: baseMs + 4100,
        completed_at_ms: baseMs + 6100, // Gen duration = 4000ms
        item: { type: 'AgentMessage' },
      },
    },
    {
      timestamp: new Date(baseMs + 6100).toISOString(),
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: 'Done!'.repeat(200) },
    },
    {
      timestamp: new Date(baseMs + 6100).toISOString(),
      type: 'token_usage_record',
      payload: {
        turn_id: 'turn-1',
        root_turn_id: 'turn-1',
        response_id: 'resp-1',
        usage: {
          input_tokens: 100000,
          cached_input_tokens: 90000,
          cache_write_input_tokens: 0,
          output_tokens: 400,
          reasoning_output_tokens: 150,
          total_tokens: 100400,
        },
        thread_token_usage: {
          input_tokens: 100000,
          cached_input_tokens: 90000,
          cache_write_input_tokens: 0,
          output_tokens: 400,
          reasoning_output_tokens: 150,
          total_tokens: 100400,
        },
      },
    },
    {
      timestamp: new Date(baseMs + 6200).toISOString(),
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          model_context_window: 475000,
          last_token_usage: {
            input_tokens: 100000,
            cached_input_tokens: 90000,
            output_tokens: 400,
            reasoning_output_tokens: 150,
            total_tokens: 100400,
          },
          total_token_usage: {
            input_tokens: 100000,
            cached_input_tokens: 90000,
            output_tokens: 400,
            reasoning_output_tokens: 150,
            total_tokens: 100400,
          },
        },
        rate_limits: {
          limit_id: 'codex',
          primary: { used_percent: 42, window_minutes: 300, resets_at: 1800000000 },
          secondary: { used_percent: 12, window_minutes: 10080, resets_at: 1800500000 },
        },
      },
    },
  ].map((o) => JSON.stringify(o)).join('\n');

  const parsed = parseRolloutContentForTest(lines, pricing);
  assert.equal(parsed.sessionId, 'sess-1');
  assert.equal(parsed.steps.length, 1);

  const st = parsed.steps[0];
  assert.equal(st.ttftMs, 2000);
  assert.equal(st.genDurationMs, 4000);
  assert.equal(st.tps, 100);
  assert.equal(st.reasoningTokens, 150);
  assert.equal(st.textTokens, 250);
  assert.equal(st.cacheHitRate, 0.9);
  assert.equal(st.costKnown, true);
  // 10k uncached * $2/M = $0.02, 90k cached * $0.10/M = $0.009, 400 out * $10/M = $0.004 -> $0.033
  assert.ok(Math.abs(st.costUsd - 0.033) < 1e-6);

  // Context channels must sum exactly to usedTokens (100000)
  const chanSum = parsed.context.channels.reduce((a, c) => a + c.tokens, 0);
  assert.equal(chanSum, 100000);
  assert.equal(parsed.context.limitTokens, 475000);

  // Rate limits parsed cleanly
  assert.equal(parsed.rateLimits.primary.usedPercent, 42);
  assert.equal(parsed.rateLimits.primary.remainingPercent, 58);
  assert.equal(parsed.rateLimits.secondary.usedPercent, 12);

  // User prompt preview extracted for Turn Rail
  assert.ok(st.turnPrompt.startsWith('Build a monitor plugin for Codex'));
});

test('Rollout parser handles compaction, fallback TTFT, and boilerplate prompt stripping', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-mon-comp-'));
  const file = join(dir, 'rollout-comp.jsonl');
  try {
    const pricing = new PricingCatalog();
    const cache = new RolloutParserCache({ pricingCatalog: pricing });
    const t0 = Date.parse('2026-12-04T12:00:00.000Z');
    const events = [
      { timestamp: new Date(t0).toISOString(), type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-6.1-sol' } },
      { timestamp: new Date(t0 + 10).toISOString(), type: 'event_msg', payload: { type: 'task_started', turn_id: 't1', started_at: Math.floor(t0 / 1000) } },
      {
        timestamp: new Date(t0 + 20).toISOString(),
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: '# Files mentioned by the user:\nfoo.png\n## My request:\n请优化网速插件' },
      },
      { timestamp: new Date(t0 + 20).toISOString(), type: 'event_msg', payload: { type: 'item_completed', started_at_ms: t0 + 20, completed_at_ms: t0 + 20, item: { type: 'UserMessage' } } },
      { timestamp: new Date(t0 + 3020).toISOString(), type: 'event_msg', payload: { type: 'item_completed', started_at_ms: t0 + 1520, completed_at_ms: t0 + 3020, item: { type: 'Reasoning' } } },
      {
        timestamp: new Date(t0 + 3020).toISOString(),
        type: 'token_usage_record',
        payload: { turn_id: 't1', usage: { input_tokens: 200000, cached_input_tokens: 180000, output_tokens: 300, reasoning_output_tokens: 100, total_tokens: 200300 } },
      },
      { timestamp: new Date(t0 + 4000).toISOString(), type: 'compacted', payload: { summary: 'Compacted summary' } },
      // Tool-call-only step without Reasoning/AgentMessage item_completed (no TTFT on this step)
      { timestamp: new Date(t0 + 6000).toISOString(), type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } },
      {
        timestamp: new Date(t0 + 6050).toISOString(),
        type: 'token_usage_record',
        payload: { turn_id: 't1', usage: { input_tokens: 40000, cached_input_tokens: 10000, output_tokens: 120, reasoning_output_tokens: 0, total_tokens: 40120 } },
      },
    ];
    writeFileSync(file, events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8');
    const summary = cache.parseFile(file);
    assert.equal(summary.compactionCount, 1);
    assert.equal(summary.steps.length, 2);
    assert.equal(summary.steps[0].turnPrompt, '请优化网速插件');
    assert.equal(summary.steps[0].ttftMs, 1500);
    assert.equal(summary.steps[1].isCompaction, true);
    assert.equal(summary.steps[1].ttftMs, null);
    // Fallback lastKnownTtftMs preserves 1500ms instead of showing --
    assert.equal(summary.lastKnownTtftMs, 1500);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RolloutParserCache incrementally parses appended JSONL lines without re-reading earlier bytes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-mon-test-'));
  const file = join(dir, 'rollout.jsonl');
  try {
    const pricing = new PricingCatalog();
    const cache = new RolloutParserCache({ pricingCatalog: pricing });
    const t0 = Date.parse('2026-12-04T11:00:00.000Z');

    writeFileSync(
      file,
      JSON.stringify({ timestamp: new Date(t0).toISOString(), type: 'turn_context', payload: { turn_id: 't1', model: 'gpt-6.1-sol' } }) + '\n' +
      JSON.stringify({
        timestamp: new Date(t0 + 2000).toISOString(),
        type: 'token_usage_record',
        payload: {
          turn_id: 't1',
          usage: { input_tokens: 10000, cached_input_tokens: 5000, output_tokens: 200, reasoning_output_tokens: 50, total_tokens: 10200 },
        },
      }) + '\n',
      'utf8'
    );

    const first = cache.parseFile(file);
    assert.equal(first.stepCount, 1);

    appendFileSync(
      file,
      JSON.stringify({
        timestamp: new Date(t0 + 7000).toISOString(),
        type: 'token_usage_record',
        payload: {
          turn_id: 't1',
          usage: { input_tokens: 12000, cached_input_tokens: 10000, output_tokens: 500, reasoning_output_tokens: 100, total_tokens: 12500 },
        },
      }) + '\n',
      'utf8'
    );

    const second = cache.parseFile(file);
    assert.equal(second.stepCount, 2);
    assert.equal(second.lastStep.outputTokens, 500);
    assert.equal(second.totalUsage.outputTokens, 700);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('RolloutParserCache expires a cached running turn when its log stops changing', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'codex-monitor-active-turn-'));
  const file = join(dir, 'rollout.jsonl');
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(dir);
  });
  const cache = new RolloutParserCache();
  const started = Date.now();
  writeFileSync(file, JSON.stringify({
    timestamp: new Date(started).toISOString(),
    type: 'event_msg',
    payload: { type: 'task_started', turn_id: 'review-turn' },
  }) + '\n');

  const first = cache.parseFile(file);
  assert.equal(first.isRunning, true);
  const clock = t.mock.method(Date, 'now', () => first.mtimeMs + 89_999);
  assert.equal(cache.parseFile(file), first);
  clock.mock.mockImplementation(() => first.mtimeMs + 90_000);
  const expired = cache.parseFile(file);
  assert.equal(expired.isRunning, false);
  assert.equal(expired.activePhase, 'idle');
  assert.equal(cache.parseFile(file), expired);
});
