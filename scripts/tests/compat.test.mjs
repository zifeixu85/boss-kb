// 事项文件夹写法：原文件不动，登记后能按项目读。全部是假资料。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync, statSync, symlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scan, finalize, apply, report } from '../upgrade.mjs';
import { readMapping, listObjects, readObjectSections, readObjectStatus, writable, classesOf, LOG_KEY } from '../mapping.mjs';
import { runInitNew } from '../init-new.mjs';
import { checkKnowledgeBase } from '../check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const temp = () => mkdtempSync(join(tmpdir(), 'boss-kb-compat-'));
const copy = () => { const root = join(temp(), '小周'); cpSync(join(here, 'fixtures/事项文件夹写法'), root, { recursive: true }); return root; };
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');
const write = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const snapshot = (root, rel = '') => Object.fromEntries(readdirSync(join(root, rel)).flatMap((n) => {
  const r = join(rel, n); return statSync(join(root, r)).isDirectory() ? Object.entries(snapshot(root, r)) : [[r, read(root, r)]];
}));
const draft = (root) => {
  const p = scan(root);
  const places = { 关于我: '全局', 你是谁这一页: '全局/USER.md', 助理: '全局/助理', 报告: '报告', 原件: 'data/原始资料', 收件箱: '收件箱', [LOG_KEY]: '报告/往来记录' };
  for (const v of p.positions) v.path = places[v.key];
  p.classes = [{ type: '项目', folder: '.', confirm: '已确认', patterns: ['工作/*/*/README.md', '个人与家庭/*.md'], nameFrom: '', statusField: '正文/当前情况/状态',
    statusMap: { 进行中: '进行中', 等反馈: '进行中', 草稿: '未开始', 还没开始: '未开始' },
    names: { sections: { 现在: '当前情况', 下一步: '下一步', 往来记录: '动态.md', 来源: '资料与成果入口' }, fields: {}, stripDate: false, writable: false },
    state: '叫法不一样', unmapped: [], others: [] }];
  return p;
};
const register = (root) => apply(finalize(draft(root)), { map: false, accept: new Set(['建-报告', '建-收件箱']), backupRoot: temp() });

test('新库三条路都带根导航，按实际关注类型和报告位置带路，旧 README 不覆盖', () => {
  for (const how of ['空', '梳理', '采访']) {
    const root = temp();
    write(root, '助理/花名册.md', '# 花名册\n');
    runInitNew(root, { how, focus: '学员|11-学员|在读=进行中', date: '2026-12-09' });
    const text = read(root, 'README.md');
    for (const s of ['从哪开始', '01-关于我', '02-项目', '11-学员', '99-原始材料', '[报告](报告)', 'AGENTS.md', '知识库档案.md']) assert.ok(text.includes(s), s);
    assert.ok(!text.includes('[['), '根导航用普通链接，指文件夹也不会被检查报成断链');
    assert.doesNotMatch(text, /10-客户|状态对照|\| 是什么 \| 在哪 \|/);
    assert.deepEqual(checkKnowledgeBase(root).errors, []);
    write(root, 'README.md', '# 我自己的导航\n原文。\n');
    runInitNew(root, { how, date: '2026-12-10' });
    assert.equal(read(root, 'README.md'), '# 我自己的导航\n原文。\n');
  }
  const root = temp();
  const cli = spawnSync(process.execPath, [join(here, '../init.mjs'), root, '--how', '空'], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(existsSync(join(root, 'README.md')));
});

test('旧库根导航只是建议；没选不建，选了才建，已存在不覆盖', () => {
  const root = temp(); runInitNew(root, { how: '空' }); rmSync(join(root, 'README.md'));
  let p = finalize(scan(root));
  assert.ok(p.items.some((i) => i.id === '补根导航'));
  assert.match(report(p), /不补也能照登记读/);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
  apply(p, { map: false, backupRoot: temp() });
  assert.equal(existsSync(join(root, 'README.md')), false);
  apply(p, { map: false, accept: new Set(['补根导航']), backupRoot: temp() });
  assert.match(read(root, 'README.md'), /给人|从哪开始/);
  write(root, 'README.md', '原来的导航\n');
  apply(p, { map: false, accept: new Set(['补根导航']), backupRoot: temp() });
  assert.equal(read(root, 'README.md'), '原来的导航\n', '拿旧草案再写也不覆盖');
  assert.ok(!finalize(scan(root)).items.some((i) => i.id === '补根导航'));
});

test('自动摸底认全局里的关于我、正文状态、当前情况和同目录动态；仍需核对扫描范围', () => {
  const root = copy(); const before = snapshot(root); const p = scan(root);
  assert.equal(p.positions.find((x) => x.key === '关于我').path, '全局');
  const c = p.classes.find((x) => x.type === '项目');
  assert.equal(c.statusField, '正文/当前情况/状态');
  assert.deepEqual(c.names.sections, { 现在: '当前情况', 下一步: '下一步', 来源: '资料与成果入口', 往来记录: '动态.md' });
  assert.equal(listObjects(root, c).length, 2, '扫描只是草案，不自动把内容创作判成项目');
  assert.deepEqual(snapshot(root), before);
});

test('原地登记认四个项目，名称与阶段对上，25 份原文件一个字不变', () => {
  const root = copy(); const before = snapshot(root); register(root);
  for (const [r, text] of Object.entries(before)) assert.equal(read(root, r), text, r);
  assert.deepEqual(Object.keys(snapshot(root)).filter((r) => !(r in before)).sort(), ['报告/README.md', '收件箱/README.md', '知识库档案.md']);
  const m = readMapping(root); assert.deepEqual(m.problems, []);
  const c = m.classes[0]; const objects = listObjects(root, c);
  assert.deepEqual(Object.fromEntries(objects.map((o) => [o.name, o.status])), {
    预约家电检修: '未开始', 年末培训复盘文章: '未开始', 云汀商贸新人培训: '进行中', 栖禾制造主管训练: '进行中',
  });
  assert.equal(objects.find((o) => o.name === '云汀商贸新人培训').raw, '等反馈');
  assert.equal(classesOf(root, m, objects[0].rel).length, 1);
  const r = checkKnowledgeBase(root);
  assert.deepEqual(r.errors, []); assert.deepEqual(r.stats.types, { 项目: 4 });
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0], /AGENTS.md/);
  assert.equal(m.positions.助理.from, '默认', '首助理两行留给 boss-team');
});

test('现在、下一步、来源按标题读，往来读动态原文，不把材料和草稿算对象', () => {
  const root = copy(); register(root); const c = readMapping(root).classes[0];
  const o = listObjects(root, c).find((x) => x.name === '栖禾制造主管训练');
  const s = readObjectSections(root, o.rel, c);
  assert.match(s.现在.text, /范宁提出换成交接班案例/);
  assert.match(s.下一步.text, /2026-12-10 改好案例/);
  assert.match(s.来源.text, /资料\/需求摘记.md/);
  assert.equal(s.往来记录.text, read(root, '工作/客户与项目/栖禾制造主管训练/动态.md'));
  assert.ok(s.往来记录.found);
  write(root, '个人与家庭/旧项目.md', '## 关键进展 / 过程日志\n保留原来的标题。\n');
  assert.equal(readObjectSections(root, '个人与家庭/旧项目.md', { names: { sections: { 往来记录: '关键进展 / 过程日志' } } }).往来记录.text.trim(), '保留原来的标题。');
  c.names.writable = true; assert.equal(writable(c), false, '外置动态和正文状态只读');
  rmSync(join(root, s.往来记录.path));
  assert.match(checkKnowledgeBase(root).warnings.join('\n'), /动态.md.*现在没有或不能读/);
});

test('正文状态只看指定小节的明确行，冲突、引用、代码、历史和口语都不猜', () => {
  const c = draft(copy()).classes[0];
  assert.equal(readObjectStatus('## 当前情况\n- **状态：** 等反馈\n', c).status, '进行中');
  assert.equal(readObjectStatus('## 当前情况\n状态：自定义\n', c).status, '未归类');
  for (const text of [
    '## 当前情况\n进行中。下一步改课件。\n',
    '## 历史\n状态：已结束\n## 当前情况\n还要讨论。\n',
    '## 当前情况\n> 状态：已结束\n```\n状态：进行中\n```\n',
    '## 当前情况\n状态：进行中\n状态：已结束\n',
    '## 当前情况\n状态：进行中\n## 当前情况\n状态：已结束\n',
  ]) assert.equal(readObjectStatus(text, c).status, '没标', text);
  const root = copy(); register(root);
  write(root, '个人与家庭/预约家电检修.md', '# 小事\n' + '背景文字。'.repeat(5000) + '\n## 当前情况\n状态：已结束\n');
  assert.equal(listObjects(root, readMapping(root).classes[0]).find((o) => o.name === '预约家电检修').status, '已结束', '正文状态不在开头时也读全');
});

test('正文状态缺失时不建议补开头字段，也不拿下一步猜阶段', () => {
  const root = copy(); write(root, '个人与家庭/预约家电检修.md', '# 小事\n## 当前情况\n还不确定。\n## 下一步\n再聊。\n');
  const p = finalize(draft(root));
  assert.ok(!p.items.some((i) => i.id === '补状态-项目'));
  assert.match(report(p), /保持|先显示“没标”/);
  assert.deepEqual(p.classes[0].statusMissing, ['预约家电检修']);
});

test('根目录只准登记明确的顶层，外置小节不越目录也不跟随链接', () => {
  const root = copy();
  for (const patterns of [[], ['*.md'], ['*/*/README.md'], ['../README.md']]) {
    const p = draft(root); p.classes[0].patterns = patterns;
    assert.throws(() => finalize(p), /逐个写明|写法不对/);
  }
  const p = draft(root); p.classes[0].names.sections.往来记录 = '../动态.md';
  assert.throws(() => finalize(p), /同目录/);
  register(root); const c = readMapping(root).classes[0];
  const o = listObjects(root, c).find((x) => x.name === '栖禾制造主管训练');
  const rel = '工作/客户与项目/栖禾制造主管训练/动态.md'; rmSync(join(root, rel));
  const outside = temp(); write(outside, '动态.md', '外面的内容'); symlinkSync(join(outside, '动态.md'), join(root, rel));
  assert.equal(readObjectSections(root, o.rel, c).往来记录.found, false);
});

test('根目录认法仍检查收件箱和后备往来重叠', () => {
  const root = copy(); register(root);
  write(root, '知识库档案.md', read(root, '知识库档案.md').replace('| 收件箱 | 收件箱 |', '| 收件箱 | 工作/收件箱 |'));
  assert.ok(readMapping(root).problems.some((x) => /收件箱.*叠在一起/.test(x)));
});

test('草案只改位置路径就按磁盘重看，不在已有全局里多建 README', () => {
  const root = copy(); const p = draft(root); p.positions.find((x) => x.key === '关于我').state = '没有';
  const f = finalize(p); assert.ok(!f.items.some((x) => x.id === '建-关于我'));
  apply(f, { map: false, accept: new Set(['建-报告', '建-收件箱']), backupRoot: temp() });
  assert.equal(readMapping(root).positions.关于我.path, '全局');
  assert.equal(existsSync(join(root, '全局/README.md')), false);
});
