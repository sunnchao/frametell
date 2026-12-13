// 「帮我想几个话题」: the model's answer, read as topics whether it is the JSON it was asked for or plain lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseIdeas } from './ideas.js';

const T = (title: string, angle = '') => ({ title, angle });

test('reads the JSON the model was asked for', () => {
  const text = '{"ideas":[{"title":"为什么番茄钟让你更专注","angle":"讲给总是拖延的上班族"},{"title":"复利为什么越早越好","angle":"给刚工作的人"}]}';
  assert.deepEqual(parseIdeas(text), [T('为什么番茄钟让你更专注', '讲给总是拖延的上班族'), T('复利为什么越早越好', '给刚工作的人')]);
});

test('reads it in a code fence, or with a line of prose around it', () => {
  const fenced = '好的，给你几个：\n```json\n[{"title":"地图为什么把北边放在上面","angle":"一个每天都看地图的人不知道的事"}]\n```\n希望有用。';
  assert.deepEqual(parseIdeas(fenced), [T('地图为什么把北边放在上面', '一个每天都看地图的人不知道的事')]);
});

test('takes a plain JSON array too', () => {
  assert.deepEqual(parseIdeas('[{"title":"睡眠债还得回来吗","angle":"给熬夜的人"}]'), [T('睡眠债还得回来吗', '给熬夜的人')]);
});

test('keeps each topic once, in order, up to the count asked for', () => {
  const text = JSON.stringify({ ideas: [{ title: 'A' }, { title: 'a' }, { title: 'B' }, { title: 'C' }] });
  assert.deepEqual(parseIdeas(text, 2), [T('A'), T('B')]);
});

test('falls back to numbered or bulleted lines when the answer is not JSON', () => {
  const text = '给你几条：\n1. 为什么飞机上的窗户是圆的\n- 咖啡因的半衰期有多长\n• 为什么电梯里要装镜子';
  assert.deepEqual(parseIdeas(text, 4), [T('为什么飞机上的窗户是圆的'), T('咖啡因的半衰期有多长'), T('为什么电梯里要装镜子')]);
});

test('strips the quotes a model wraps a topic in, and drops what has no title', () => {
  const text = JSON.stringify([{ title: '「为什么雨后有泥土味」', angle: '' }, { angle: '没有标题' }, { title: '   ' }]);
  assert.deepEqual(parseIdeas(text), [T('为什么雨后有泥土味')]);
});

test('no topics for an answer with none', () => {
  assert.deepEqual(parseIdeas(''), []);
  assert.deepEqual(parseIdeas('我不想回答。'), []);
});
