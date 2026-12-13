// 「帮我想几个话题」: a few lines to start a film from, written by the model the user already runs. One short session
// with no tools — nothing is read or written — so the box is never blank and the first sentence is a choice, not a chore.
import { piRuntime } from '@frametell/agent';
import { createCatalog } from '@frametell/models';
import type { Config } from './config.js';
import { systemLocale, tr } from './i18n.js';
import type { Idea, IdeasInput, IdeasView } from './types.js';

/** one short call; a provider that hangs must not hold the panel */
const TIMEOUT_MS = 45_000;

/** how much of 「创作偏好」 the prompt takes: enough to set the voice, short enough to keep the call quick */
const PREFS_MAX = 800;

const clean = (v: unknown, max: number): string | undefined => {
  if (typeof v !== 'string') return undefined;
  const s = v.replace(/\s+/g, ' ').trim().replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, '').trim();
  return s ? s.slice(0, max) : undefined;
};

/**
 * The topics in the model's answer: the JSON it was asked for (`[...]` or `{"ideas": [...]}`), inside a code fence or
 * with a line of prose around it; failing that, its numbered or bulleted lines. Repeated topics are kept once, in order.
 */
export function parseIdeas(text: string, count = 4): Idea[] {
  const raw = String(text ?? '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  const s = (fenced?.[1] ?? raw).trim();
  const open = [s.indexOf('['), s.indexOf('{')].filter((i) => i >= 0);
  const start = open.length ? Math.min(...open) : -1;
  const end = Math.max(s.lastIndexOf(']'), s.lastIndexOf('}'));
  const body = start >= 0 && end > start ? s.slice(start, end + 1) : s;
  let list: unknown;
  try {
    const parsed = JSON.parse(body) as unknown;
    const o = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
    list = Array.isArray(parsed) ? parsed : o?.ideas ?? o?.topics;
  } catch {
    // not JSON: its numbered or bulleted lines are the same answer, roughly; prose is not a topic and is dropped
    list = raw.split('\n').flatMap((l) => {
      const m = /^\s*(?:[-*•]|\d+[.)、])\s+(.+)$/.exec(l);
      return m ? [m[1].trim()] : [];
    });
  }
  const out: Idea[] = [];
  const seen = new Set<string>();
  for (const it of Array.isArray(list) ? list : []) {
    const o = typeof it === 'string' ? { title: it } : it && typeof it === 'object' ? (it as Record<string, unknown>) : undefined;
    const title = clean(o?.title, 140);
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, angle: clean(o?.angle, 160) ?? '' });
    if (out.length >= count) break;
  }
  return out;
}

function system(lang: 'zh' | 'en', o: { count: number; minutes: number; style?: string; prefs?: string }): string {
  const prefs = o.prefs?.trim().slice(0, PREFS_MAX);
  if (lang === 'zh') {
    return [
      `你在给一个短视频工作室想选题。用户要做的是一条约 ${o.minutes} 分钟的讲解视频${o.style ? `，风格是「${o.style}」` : ''}。`,
      prefs ? `\n用户的创作偏好：\n${prefs}\n` : '',
      `用户会把一句话填进输入框，工作室照它做出成片，所以每条选题都要是一句可以直接开始的话。\n给 ${o.count} 条选题，要求：`,
      '- 一句话，具体、有观点或有一个明确的承诺；真人看到会想点开',
      '- 说清讲给谁、或者从什么角度讲；不要宽泛的领域词（「人工智能」）、不要清单体（「5 个方法」）、不要正确的废话',
      `- ${o.minutes} 分钟能讲透（每页只有几十个字），不要大而无当`,
      '- 彼此在题材和切入方式上都不一样',
      '',
      '只返回 JSON，不要别的话：{"ideas":[{"title":"<用户会填进输入框的那句话>","angle":"<一句话：为什么这个选题成立，或者讲给谁>"}]}',
    ].filter(Boolean).join('\n');
  }
  return [
    `You suggest topics for a short narrated explainer studio. The person is making a ${o.minutes}-minute film${o.style ? ` in the "${o.style}" style` : ''}.`,
    prefs ? `\nWhat they want in every film:\n${prefs}\n` : '',
    `They will type one sentence into a box and the studio will make the film from it, so every topic must be a line they can start from as it is.\nGive ${o.count} topics. Each one:`,
    '- is a single sentence, concrete, with a point of view or a clear promise — something a real person would click',
    '- says who it is for or what angle it takes; no broad fields ("artificial intelligence"), no listicles ("5 ways to…"), no obvious truths',
    `- can be told well in ${o.minutes} minutes (a few dozen words a page), not a subject for a book`,
    '- differs from the others in subject and in shape',
    '',
    'Return JSON only, no other words: {"ideas":[{"title":"<the sentence they would type>","angle":"<one short line: why it works, or who it is for>"}]}',
  ].filter(Boolean).join('\n');
}

/** the model to think with: the one the panel picked, else the user's saved default, else the recommended one they can run */
async function modelFor(cfg: Config, ref?: string) {
  const only = ref ? [ref.split('/')[0]] : undefined;
  const catalog = await createCatalog({
    keys: Object.entries(cfg.keys).map(([providerId, apiKey]) => ({ providerId, apiKey })),
    custom: cfg.custom, baseUrls: cfg.baseUrls, models: cfg.models, ...(only ? { only } : {}),
  });
  let model: ReturnType<typeof catalog.get>;
  if (ref) { const [provider, ...rest] = ref.split('/'); model = catalog.get(provider, rest.join('/')); }
  if (!model) {
    const fallback = await catalog.defaultModel();
    model = fallback ? catalog.get(fallback.provider, fallback.id) : undefined;
  }
  if (!model) throw new Error(tr('还没有连接模型：先连接一个，再想话题', 'No model is connected yet: connect one first'));
  return { model, models: catalog.models };
}

export async function generateIdeas(cfg: Config, input: IdeasInput, cwd: string): Promise<IdeasView> {
  const count = Math.min(Math.max(Math.round(input.count ?? 4), 1), 6);
  const lang: 'zh' | 'en' = input.lang ?? systemLocale();
  const minutes = Math.max(1, Math.round((input.durationSec ?? 60) / 60));
  const { model, models } = await modelFor(cfg, input.model ?? cfg.defaults.model);
  // topics are a short answer: a little thinking, never the long deliberation a storyboard gets
  const runtime = piRuntime(models, model, { thinking: 'low' });
  const session = await runtime.open({
    name: 'ideas',
    system: system(lang, { count, minutes, style: input.style, prefs: cfg.preferences }),
    cwd,
    maxTurns: 2,
    tools: 'none',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  }, undefined);
  try {
    const res = await session.send({
      text: lang === 'zh' ? `想 ${count} 条适合 ${minutes} 分钟视频的选题。` : `Suggest ${count} topics for a ${minutes}-minute film.`,
      thinking: 'low',
      maxTurns: 2,
    });
    if (!res.ok) throw new Error(res.error || tr('没能想出话题，再试一次', 'Could not come up with topics: try again'));
    const ideas = parseIdeas(res.text, count);
    if (!ideas.length) throw new Error(tr('这次没想出合适的话题，再试一次', 'No usable topics this time: try again'));
    return { ideas, model: `${runtime.model.provider}/${runtime.model.id}` };
  } finally {
    await session.close().catch(() => {});
  }
}
