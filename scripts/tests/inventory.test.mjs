import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mergeInventory } from '../inventory.mjs';
import { metadata, scenario, reviewedSelection } from './fixtures/inventory-scenario.mjs';

const page = (items, extra = {}) => ({ source: '假账号', entry: 'owned', kind: 'drive', response: { ok: true, data: { results: items, has_more: false } }, ...extra });
const doc = (token, extra = {}) => ({ token, type: 'docx', title: '同名资料', url: `https://example.feishu.cn/docx/${token}`, ...extra });
const merge = (pages, previous) => mergeInventory({ pages }, previous);

test('360 份假资料：24 页 480 条观察，跨入口去重 120 条，清单不按正文上限截断', () => {
  const result = mergeInventory(scenario());
  assert.deepEqual(result.stats, { listed: 480, unique: 360, duplicates: 120, unidentifiable: 0, previousNotSeen: 0 });
  assert.equal(result.gaps.length, 0);
  assert.ok(result.entries.every(e => e.complete));
  assert.equal(result.entries.reduce((n, e) => n + e.pages, 0), 24);
  assert.equal(result.documents[0].owner, 'ou_fake_owner');
});

test('虚构首轮计划满足四类覆盖和近 30 天会议要求，去重 41 份，余 319', () => {
  const chosen = Object.values(reviewedSelection).flat();
  assert.equal(new Set(chosen).size, chosen.length);
  assert.ok(chosen.length >= 20 && chosen.length <= 60);
  assert.equal(metadata.length - chosen.length, 319);
  assert.equal(metadata.filter(r => r.category === '私密').length, 40);
  assert.ok(chosen.every(id => metadata.some(r => r.token === id)));
  assert.ok(metadata.filter(r => chosen.includes(r.token)).every(r => !['私密', '转载', '模板', '旧版', '待判断'].includes(r.category)));
  assert.ok(chosen.includes('fake000'), '较旧本人介绍不因日期被机械删除');
  assert.ok(chosen.includes('fake008'), '自营课程不是他人大课');
  assert.ok(chosen.includes('fake009'), '实际在用报价说明不是空模板');
  const selected = metadata.filter(row => chosen.includes(row.token));
  for (const categories of [['关于我', '生意'], ['项目'], ['客户'], ['团队']]) {
    assert.ok(selected.filter(row => categories.includes(row.category)).length >= 3, categories.join('/'));
  }
  // Each fictional meeting has a distinct meeting date in its title.
  const meetingDates = selected.filter(row => row.category === '会议').map(row => row.title.slice(0, 10));
  assert.ok(new Set(meetingDates.filter(date => date >= '2026-11-04' && date <= '2026-12-03')).size >= 5);
});

test('同名不合并；追踪 query/锚点不造成同一飞书文档重复；账号隔离', () => {
  const result = merge([page([doc('a'), doc('b'), { url: 'https://example.feishu.cn/docx/a?from=share#heading', title: '同名资料' }]), page([doc('a')], { source: '另一个假账号' })]);
  assert.equal(result.stats.unique, 3);
  assert.equal(result.stats.duplicates, 1);
});

test('Wiki 节点和 Drive 底层对象通过显式桥接合并，多个空间和入口保留', () => {
  const result = merge([
    page([{ title: '同名资料', url: 'https://example.feishu.cn/wiki/nodeA' }]),
    page([doc('objA')], { entry: 'edited' }),
    page([], { entry: 'wiki/s1/root', space: '空间一', kind: 'wiki', response: { data: { nodes: [{ title: '同名资料', node_token: 'nodeA', obj_token: 'objA', obj_type: 'docx', space_id: 's1', has_child: true }], has_more: false } } }),
    page([], { entry: 'wiki/s2/root', space: '空间二', kind: 'wiki', response: { data: { items: [{ title: '同名资料', node_token: 'nodeB', obj_token: 'objA', obj_type: 'docx', space_id: 's2' }], has_more: false } } }),
  ]);
  assert.equal(result.stats.unique, 1);
  assert.equal(result.documents[0].entries.length, 4);
  assert.equal(result.documents[0].nodes.length, 2);
  assert.ok(result.documents[0].spaces.includes('空间二'));
});

test('空间只算空间；妙记只留元数据，响应夹带的正文/摘要/登录凭证均不输出', () => {
  const result = merge([
    page([], { kind: 'spaces', entry: 'spaces', response: { data: { spaces: [{ space_id: 's1', name: '示例空间', description: '不保留' }], has_more: false } } }),
    page([], { kind: 'minutes', entry: 'minutes', response: { access_token: '敏感凭证', data: { items: [{ token: 'min1', title: '项目例会', display_info: '不保留', meta_data: { app_link: 'https://example.feishu.cn/minutes/min1', description: '不保留' }, content: '不保留' }], has_more: false } } }),
  ]);
  assert.equal(result.spaces.length, 1);
  assert.equal(result.stats.unique, 1);
  assert.equal(result.documents[0].type, 'minutes');
  assert.doesNotMatch(JSON.stringify(result), /不保留|敏感凭证|access_token|display_info|description/);
  assert.ok(result.documents[0].missing.includes('updatedTime'));
});

test('空页还有下一页：顺序无关，必须走到明确终页', () => {
  const a = page([], { response: { data: { results: [], has_more: true, page_token: 'p2' } } });
  const b = page([doc('a')], { cursor: 'p2' });
  assert.equal(merge([b, a]).entries[0].complete, true);
  assert.equal(merge([a]).entries[0].complete, false);
  assert.equal(merge([b]).entries[0].complete, false);
});

test('分页缺游标、循环、重复页、断开的额外页不报列完', () => {
  for (const pages of [
    [page([], { response: { data: { results: [], has_more: true } } })],
    [page([], { response: { data: { results: [], has_more: true, page_token: 'x' } } }), page([], { cursor: 'x', response: { data: { results: [], has_more: true, page_token: 'x' } } })],
    [page([]), page([])],
    [page([]), page([], { cursor: 'disconnected' })],
  ]) {
    const result = merge(pages);
    assert.equal(result.entries[0].complete, false);
    assert.ok(result.gaps.length);
  }
});

test('失败响应、未知结构、缺 has_more 与缺身份条目都留下缺口', () => {
  for (const response of [{ ok: false, error: { code: 131006 } }, { code: 999, data: { results: [] } }, { data: { unexpected: [] } }, { data: { results: [] } }]) {
    const result = merge([page([], { response })]);
    assert.ok(result.gaps.length);
    assert.equal(result.entries[0].complete, false);
  }
  const result = merge([page([{ title: '没有标识的文件' }, doc('valid')])]);
  assert.equal(result.stats.unidentifiable, 1);
  assert.equal(result.stats.unique, 1);
  assert.ok(result.gaps.length);
});

test('预期入口未扫描、接口覆盖提示保留，不把首页成功当全账号完整', () => {
  const result = mergeInventory({ expectedEntries: [{ source: '假账号', entry: 'wiki/s1/child' }], pages: [page([], { response: { data: { results: [], has_more: false, notice: '部分覆盖' } } })] });
  assert.equal(result.gaps.length, 2);
  assert.equal(result.entries.find(e => e.entry === 'wiki/s1/child').complete, false);
});

test('最新元数据优先、旧标题冲突保留，毫秒/秒/ISO 规范为同一时间', () => {
  const result = merge([page([doc('a', { title: '旧标题', update_time: '1704067200' }), doc('a', { title: '新标题', update_time: '1735689600000' })])]);
  assert.equal(result.documents[0].title, '新标题');
  assert.equal(result.documents[0].updatedTime, '2025-01-01T00:00:00.000Z');
  assert.deepEqual(result.documents[0].conflicts, ['title']);
});

test('原生 Drive res_units 与本地清单适配：同一正文只按标识对，不用抓取时间冒充修改时间', () => {
  const result = merge([
    page([], { response: { code: 0, data: { res_units: [{ title_highlighted: '<h>项目</h>记录', result_meta: { doc_types: 'DOCX', owner_id: 'ou_fake', url: 'https://example.feishu.cn/docx/obj', create_time: '1704067200', update_time: '1735689600' } }], has_more: false } } }),
    page([], { kind: 'local', entry: 'local', response: { items: [{ path: '/假目录/项目.md', title: '项目', type: 'md', createdTime: '2026-01-01T00:00:00Z', updatedTime: '2026-02-01T00:00:00Z', fetchedTime: '2099-01-01' }], has_more: false } }),
  ]);
  assert.equal(result.stats.unique, 2);
  assert.equal(result.documents.find(r => r.type === 'docx').title, '项目记录');
  assert.equal(result.documents.find(r => r.type === 'md').updatedTime, '2026-02-01T00:00:00.000Z');
  assert.doesNotMatch(JSON.stringify(result), /2099/);
});

test('二次盘点：新增/改过/没变/未知分别标明，没列到旧件不删', () => {
  const old = merge([page([doc('a', { update_time: '2025-01-01' }), doc('b', { update_time: '2025-01-01' }), doc('unknown'), doc('gone')])]);
  const result = merge([page([doc('a', { update_time: '2025-01-01' }), doc('b', { update_time: '2026-01-01' }), doc('unknown'), doc('new')])], old);
  assert.deepEqual(Object.fromEntries(result.documents.map(r => [r.token, r.delta])), { a: 'unchanged', b: 'changed', new: 'new', unknown: 'unknown' });
  assert.equal(result.stats.previousNotSeen, 1);
  assert.equal(old.documents.length, 4);
  assert.ok(result.documents.every(r => !('read' in r)), '元数据没变不等于读过');
});

test('普通 URL 查询保留身份参数，拒绝伪协议，文件路径可登记', () => {
  const result = merge([page([{ url: 'https://example.com/doc?id=1' }, { url: 'https://example.com/doc?id=2' }, { url: 'javascript:bad' }, { path: '/虚构目录/占位文件', type: 'placeholder' }])]);
  assert.equal(result.stats.unique, 3);
  assert.equal(result.stats.unidentifiable, 1);
});

test('CLI 从标准输入合并，无正文读取、无落文件，坏 JSON 返回非零', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'boss-kb-inventory-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../inventory.mjs', import.meta.url));
  const run = input => spawnSync(process.execPath, [script], { input, cwd, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  const result = run(JSON.stringify(scenario()));
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).stats.unique, 360);
  assert.deepEqual(readdirSync(cwd), []);
  assert.notEqual(run('{broken').status, 0);
  assert.throws(() => mergeInventory({ pages: [{}] }), /source/);
});

test('说明保留确认前零知识库写入、可选读不等回复、已读状态与版本分开', () => {
  const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  for (const file of ['SKILL.md', 'references/梳理已有资料.md', 'references/梳理已有资料-提示词版.md']) {
    const text = read(file);
    assert.doesNotMatch(text, /默认.*五到十份|默认.*5—10份/);
    assert.match(text, /不等.*回复|不等.*回话/);
  }
  assert.match(read('references/单个资料源怎么接.md'), /minutes \+detail --transcript.*落文件/);
  assert.match(read('references/梳理已有资料.md'), /旧盘点不等于已读/);
});

test('首轮入口、独立提示词和登记生成器遵守同一组下限、上限与续读约定', () => {
  const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  for (const path of ['SKILL.md', 'agents/openai.yaml', 'references/梳理已有资料.md',
    'references/梳理已有资料-提示词版.md', 'references/我的知识库-提示词版.md',
    'references/单个资料源怎么接.md', 'references/结构与规矩.md', 'scripts/mine-skill.mjs']) {
    const text = read(path);
    for (const rule of [/四类各至少 3 份/, /近 30 天至少 5 场/, /合计至少 20 份/,
      /首轮(?:最多(?:接触)?|上限) 60 份/, /约 10 份/, /不足/, /缺口/, /再读一批/]) {
      assert.match(text, rule, `${path}: ${rule}`);
    }
    assert.doesNotMatch(text, /(?:首轮最多|上限|计入) 40|够建最小库就提前停/, path);
  }
  for (const path of ['references/模板.md', 'scripts/init-new.mjs', 'references/梳理已有资料.md',
    'references/梳理已有资料-提示词版.md', 'references/结构与规矩.md']) {
    assert.match(read(path), /列到 N 份、读了 R 份[^\n]*上限 60 份/, path);
  }
  const plan = read('references/梳理已有资料.md');
  assert.match(plan, /最多 5 份、每份开头约 800 字以内，计入 60 份/);
  assert.match(plan, /相关候选不足 20 份则全读/);
  const guide = read('references/单个资料源怎么接.md');
  for (const command of ['wiki +node-get', 'docs +fetch', 'sheets +cells-get', 'base +record-list', '/artifacts']) {
    assert.ok(guide.includes(command), command);
  }
});
