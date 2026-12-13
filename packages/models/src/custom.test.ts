import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { clampThinkingLevel } from '@earendil-works/pi-ai';
import { createCatalog } from './catalog.js';
import { customProvider, type CustomProviderConfig } from './custom.js';

const model = (models: CustomProviderConfig['models']) =>
  customProvider({ id: 'custom-relay', name: 'Relay', protocol: 'openai', baseUrl: 'https://relay.example.com/v1', models }).getModels().find((m) => m.id === 'opus')!;

test('a custom model that lists its thinking levels reaches max', () => {
  const m = model([{ id: 'opus', levels: ['low', 'medium', 'high', 'xhigh', 'max'] }]);
  assert.equal(m.reasoning, true);   // listing levels is saying it reasons
  assert.deepEqual(m.thinkingLevelMap, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });
  assert.equal(clampThinkingLevel(m, 'max'), 'max');
});

test("a custom model with no levels listed keeps Pi's ceiling: high", () => {
  const m = model([{ id: 'opus', reasoning: true }]);
  assert.equal(clampThinkingLevel(m, 'max'), 'high');
});

test('a discovered model is not a reasoning model unless it says so', () => {
  const m = model([{ id: 'opus' }]);
  assert.equal(m.reasoning, false);
  assert.equal(clampThinkingLevel(m, 'max'), 'off');
});

test('a model the endpoint lists comes with the reasoning levels it lists, with no hand-written entry', async () => {
  const listed = [
    { id: 'zzq/claude-opus-5-5', reasoning: true, reasoning_levels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'] },
    { id: 'limited', reasoning: true, supported_reasoning_levels: [{ effort: 'low' }, { effort: 'max' }] },
    { id: 'openrouter-style', supported_parameters: ['tools', 'reasoning'] },
    { id: 'chatty', reasoning: false },
  ];
  const server = http.createServer((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: listed })); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  try {
    const cat = await createCatalog({
      keys: [{ providerId: 'custom-relay', apiKey: 'k' }],
      // 'chatty' is written down by hand, and a hand-written entry refines what the endpoint says
      custom: [{ id: 'custom-relay', name: 'Relay', protocol: 'openai', baseUrl, models: [{ id: 'chatty', reasoning: true }], discover: true }],
    });
    const m = cat.get('custom-relay', 'zzq/claude-opus-5-5')!;
    assert.equal(m.reasoning, true);
    assert.deepEqual(m.thinkingLevelMap, { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'max' });   // 'ultra' is not a Pi level
    assert.equal(clampThinkingLevel(m, 'max'), 'max');
    assert.deepEqual(cat.get('custom-relay', 'limited')!.thinkingLevelMap, { low: 'low', max: 'max' });
    assert.equal(cat.get('custom-relay', 'openrouter-style')!.reasoning, true);
    assert.equal(cat.get('custom-relay', 'chatty')!.reasoning, true);
  } finally { server.close(); }
});
