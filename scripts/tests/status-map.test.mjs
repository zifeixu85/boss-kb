import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readMapping, objectStatus, PHASES, normalizeStatusMap, statusMapLocation, sectionTable, parseStatusMap, head } from '../mapping.mjs';
import { checkKnowledgeBase } from '../check.mjs';
import { scan, finalize, report, apply } from '../upgrade.mjs';
import { runInitNew } from '../init-new.mjs';
const plan = (root) => finalize(scan(root));
const cases = JSON.parse(readFileSync(new URL('./fixtures/status-map-cases.json', import.meta.url), 'utf8'));
const profile = (type, value) => `## 我关注的\n| 类型 | 文件夹 | 确认 | 文件怎么认 | 名称取自 | 状态字段 | 状态对照 |\n|---|---|---|---|---|---|---|\n| ${type} | 对象 | 已确认 | | | 阶段 | ${value} |\n`;
const temp = (t) => { const p = mkdtempSync(join(tmpdir(), 'kb-status-')); t.after(() => rmSync(p, { recursive: true, force: true })); return p; };
for (const c of cases) test(`跨工具状态对照：${c.name}`, (t) => {
  const root = temp(t), text = profile(c.type, c.mapping);
  writeFileSync(join(root, '知识库档案.md'), text);
  const m = readMapping(root), parsed = normalizeStatusMap(c.type, c.mapping);
  assert.deepEqual(m.classes[0].statusMap, c.map, c.name);
  assert.equal(m.problems.length, c.errors, c.name);
  assert.equal(parsed.legacy, c.legacy, c.name);
  assert.equal(m.warnings.length, c.legacy ? 1 : 0, c.name);
  for (const [label, phase] of Object.entries(c.map)) assert.equal(objectStatus({ 阶段: label }, m.classes[0]).status, PHASES.includes(phase) ? phase : '未归类', `${c.name} / ${label}`);
  for (const p of m.problems) assert.match(p, /知识库档案.md 第 4 行.*未开始、进行中、已结束/);
});
test('旧登记体检只提醒并给出完整改写行；预览不改，确认升级才改，重复升级不再提醒', (t) => {
  const root = temp(t), before = profile('客户', '方案中=在谈；合作中=合作中；流失=沉默');
  writeFileSync(join(root, '知识库档案.md'), before);
  mkdirSync(join(root, '对象'));
  const object = '---\n阶段: 方案中\n---\n原文保留。\n';
  writeFileSync(join(root, '对象/甲.md'), object);
  const checked = checkKnowledgeBase(root);
  assert.deepEqual(checked.errors, []);
  const warning = checked.warnings.filter((w) => w.includes('旧的默认叫法'));
  assert.equal(warning.length, 1);
  assert.match(warning[0], /\| 客户 \| 对象 \| 已确认 \|  \|  \| 阶段 \| 方案中=进行中；合作中=进行中；流失=进行中 \|/);
  const p = plan(root);
  assert.match(report(p), /旧登记.*\n.*第 4 行[\s\S]*方案中=进行中/);
  assert.equal(readFileSync(join(root, '知识库档案.md'), 'utf8'), before);
  apply(p, { map: false, backupRoot: join(temp(t), '备份') });
  assert.equal(readFileSync(join(root, '对象/甲.md'), 'utf8'), object);
  assert.deepEqual(readMapping(root).warnings, []);
  assert.deepEqual(plan(root).warnings, []);
});
test('新建空库和带旧叫法的 --focus 都只生成阶段右值', (t) => {
  for (const focus of [undefined, '客户|客户|方案中=在谈；合作中=合作中；流失=已结束', '学员|学员|报名=未开始；在读=进行中；结业=已结束']) {
    const root = temp(t);
    runInitNew(root, { how: '空', date: '2026-11-30', ...(focus ? { focus } : {}) });
    const text = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    for (const row of sectionTable(text, '我关注的').rows) for (const v of Object.values(parseStatusMap(row[6]))) assert.ok(PHASES.includes(v), `${row[0]}: ${v}`);
    assert.deepEqual(readMapping(root).warnings, []);
  }
});
test('旧档案路径和 BOM/CRLF 的行号正确，代码块里的示例不算', () => {
  const text = '\uFEFF```md\r\n' + profile('客户', 'x=在谈').replaceAll('\n', '\r\n') + '```\r\n' + profile('客户', 'x=在谈').replaceAll('\n', '\r\n');
  assert.match(statusMapLocation(text, '客户', '01-AI协作/建库档案.md'), /01-AI协作\/建库档案.md 第 10 行/);
});

test('相邻工作台的状态规则和测试数据逐行一致', { skip: !existsSync(new URL('../../../boss-workbench/scripts/kb-rules.json', import.meta.url)) }, (t) => {
  const wb = new URL('../../../boss-workbench/', import.meta.url);
  const config = JSON.parse(readFileSync(new URL('scripts/kb-rules.json', wb), 'utf8'));
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  // 工作台登记的那一版（kb-rules.json 的 ref）里的原文；取不到（没有 git、提交不在本仓库）返回 null
  const pinned = (source) => {
    const r = spawnSync('git', ['show', `${config.ref}:${source}`], { cwd: repo, encoding: 'utf8' });
    return r.status === 0 ? r.stdout : null;
  };
  const waiting = [];
  for (const f of config.files) {
    const current = readFileSync(new URL('../../' + f.source, import.meta.url), 'utf8');
    for (const target of f.targets) {
      const text = readFileSync(new URL(target, wb), 'utf8');
      if (text === current) continue;
      // boss-kb 这边刚改了规则、工作台还停在它登记的那一版：不算副本坏了，等工作台同步（发版顺序如此）
      if (text === pinned(f.source)) { waiting.push(`${f.source} → ${target}`); continue; }
      const expected = current.split('\n'), actual = text.split('\n');
      for (let i = 0; i < Math.max(expected.length, actual.length); i++) assert.equal(actual[i], expected[i], `${f.source} → ${target} 第 ${i + 1} 行`);
    }
  }
  if (waiting.length) t.skip(`工作台副本还是它登记的 ${config.ref.slice(0, 7)} 那一版，boss-kb 已改：${waiting.join('；')}。到 boss-workbench 跑 sync-kb-rules.mjs 同步后恢复逐行检查`);
});

test('确认补字段时顺手规范状态对照，已有阶段值与正文原样保留', (t) => {
  const root = temp(t);
  writeFileSync(join(root, '知识库档案.md'), profile('客户', '方案中=在谈；流失=已结束'));
  mkdirSync(join(root, '对象'));
  const original = '---\n阶段: 方案中\n---\n## 现在\n方案讨论中。\n';
  writeFileSync(join(root, '对象/甲.md'), original);
  const p = plan(root);
  assert.ok(p.items.some((i) => i.id === '补状态-客户'));
  apply(p, { map: false, accept: new Set(['补状态-客户']), backupRoot: join(temp(t), '备份') });
  const after = readFileSync(join(root, '对象/甲.md'), 'utf8');
  assert.equal(head(after).阶段, '方案中');
  assert.equal(head(after).类型, '客户');
  assert.equal(after.split('---')[2], original.split('---')[2]);
  assert.deepEqual(readMapping(root).classes[0].statusMap, {方案中:'进行中',流失:'已结束'});
  assert.deepEqual(readMapping(root).warnings, []);
});
