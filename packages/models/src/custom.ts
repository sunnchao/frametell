// Providers the user configures: Volcengine Ark (OpenAI-compatible) and any OpenAI- or Anthropic-compatible endpoint.
import { createProvider, envApiKeyAuth, type Model } from '@earendil-works/pi-ai';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';

export type CustomProtocol = 'openai' | 'anthropic';

export interface CustomProviderConfig {
  id: string;                 // e.g. 'my-proxy'
  name: string;
  protocol: CustomProtocol;
  baseUrl: string;            // OpenAI: the /v1 root; Anthropic: the root that /v1/messages hangs off
  models: {
    id: string; name?: string; vision?: boolean; reasoning?: boolean; contextWindow?: number;
    /** the thinking levels the model takes, sent as reasoning_effort (or effort) values of the same name; a model whose
     *  endpoint lists its levels already has them, so this is only for an endpoint that lists none. Listing xhigh/max is
     *  what lets it run at the deepest level (Pi stops a model with no level map at high) */
    levels?: ('minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max')[];
  }[];
  /** list models from GET {baseUrl}/models when the endpoint supports it */
  discover?: boolean;
}

type LevelName = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
const LEVELS: LevelName[] = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** what a listed /models entry may say about a model (endpoints differ; only the fields that matter here) */
interface Listed {
  id: string;
  reasoning?: unknown;
  reasoning_levels?: unknown;
  supported_reasoning_levels?: unknown;
  /** OpenRouter-style: the parameters the model takes, 'reasoning' among them when it reasons */
  supported_parameters?: unknown;
}

/** the thinking levels an endpoint lists for a model, by the names Pi knows ('ultra' and the like are dropped) */
function listedLevels(d: Listed): LevelName[] | undefined {
  const raw = Array.isArray(d.supported_reasoning_levels)
    ? d.supported_reasoning_levels.map((x) => (typeof x === 'string' ? x : (x as { effort?: unknown })?.effort))
    : Array.isArray(d.reasoning_levels) ? d.reasoning_levels : [];
  const levels = [...new Set(raw.filter((x): x is LevelName => LEVELS.includes(x as LevelName)))];
  return levels.length ? levels : undefined;
}

/** a listed model as the config describes one: an endpoint that says it reasons (and how deep) needs no hand-written entry */
function listedModel(d: Listed): CustomProviderConfig['models'][number] {
  const levels = listedLevels(d);
  const supports = Array.isArray(d.supported_parameters) && d.supported_parameters.includes('reasoning');
  // an endpoint that says it does not reason is believed over a generic 'reasoning' in its parameter list
  const reasoning = d.reasoning === false ? false : (d.reasoning === true || !!levels || supports) ? true : undefined;
  return { id: d.id, ...(reasoning !== undefined ? { reasoning } : {}), ...(levels ? { levels } : {}) };
}

function model(cfg: CustomProviderConfig, m: CustomProviderConfig['models'][number]): Model<'openai-completions' | 'anthropic-messages'> {
  const api = cfg.protocol === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
  const levels = m.levels ?? [];
  const out: Model<typeof api> = {
    id: m.id, name: m.name || m.id, api, provider: cfg.id, baseUrl: cfg.baseUrl,
    reasoning: m.reasoning ?? (levels.length > 0),
    input: m.vision === false ? ['text'] : ['text', 'image'],
    // Pi reaches xhigh/max only when the model says which value each level takes; a model with no levels (an endpoint
    // that lists none, or none written by hand) is clamped to high
    ...(levels.length ? { thinkingLevelMap: Object.fromEntries(levels.map((l) => [l, l])) } : {}),
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: m.contextWindow ?? 128_000, maxTokens: 32_000,
  };
  return out;
}

export function customProvider(cfg: CustomProviderConfig) {
  const envName = cfg.id.toUpperCase().replace(/[^A-Z0-9]+/g, '_') + '_API_KEY';
  return createProvider({
    id: cfg.id,
    name: cfg.name,
    baseUrl: cfg.baseUrl,
    auth: { apiKey: envApiKeyAuth(`${cfg.name} API key`, [envName]) },
    models: cfg.models.map((m) => model(cfg, m)),
    fetchModels: cfg.discover && cfg.protocol === 'openai'
      ? async ({ signal, credential }) => {
          const key = credential?.type === 'api_key' ? credential.key : undefined;
          const res = await fetch(`${cfg.baseUrl.replace(/\/$/, '')}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {}, signal });
          if (!res.ok) throw new Error(`${cfg.name} /models: HTTP ${res.status}`);
          const body = (await res.json()) as { data?: Listed[] };
          // the endpoint's word fills in each discovered model's capabilities; a hand-written entry for the same id refines
          // or overrides them (the config wins, field by field)
          const known = new Map(cfg.models.map((m) => [m.id, m]));
          return (body.data || []).map((d) => model(cfg, { ...listedModel(d), ...known.get(d.id) }));
        }
      : undefined,
    api: cfg.protocol === 'anthropic' ? anthropicMessagesApi() : openAICompletionsApi(),
  });
}

/** Volcengine Ark: OpenAI-compatible; model ids are Ark model names or inference endpoint ids (ep-…). */
export const VOLCENGINE_ARK: CustomProviderConfig = {
  id: 'volcengine-ark',
  name: 'Volcengine Ark',
  protocol: 'openai',
  baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
  models: [],
  discover: true,
};
