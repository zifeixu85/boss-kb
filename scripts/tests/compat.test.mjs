// 事项文件夹写法：原地登记，确认后补标准字段，正文逐字保留。全部是假资料。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, rmSync, readdirSync, statSync, symlinkSync, utimesSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { scan, finalize, apply, report } from '../upgrade.mjs';
import { readMapping, listObjects, readObjectSections, readObjectStatus, writable, classesOf, LOG_KEY, head } from '../mapping.mjs';
import { bodyStatusClue, bodyOf } from '../upgrade-fields.mjs';
import { appendLogText } from '../object-log.mjs';
import { findKb, checkWrite } from '../find_kb.mjs';
import { runInitNew } from '../init-new.mjs';
import { checkKnowledgeBase } from '../check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const temps = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), 'boss-kb-compat-')); temps.push(dir); return dir; };
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const can = (root, rel) => checkWrite(findKb({ kb: root, cwd: root }, {}), join(root, rel));
const copy = () => { const root = join(temp(), '小周'); cpSync(join(here, 'fixtures/事项文件夹写法'), root, { recursive: true }); return root; };
const read = (root, rel) => readFileSync(join(root, rel), 'utf8');
const write = (root, rel, text) => { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeFileSync(join(root, rel), text); };
const snapshot = (root, rel = '') => Object.fromEntries(readdirSync(join(root, rel)).flatMap((n) => {
  const r = rel ? `${rel}/${n}` : n; return statSync(join(root, r)).isDirectory() ? Object.entries(snapshot(root, r)) : [[r, read(root, r)]]; // 键一律用 /，Windows 上也一样
}));
const draft = (root) => {
  const p = scan(root);
  const places = { 关于我: '全局', 你是谁这一页: '全局/USER.md', 助理: '全局/助理', 报告: '报告', 原件: 'data/原始资料', 收件箱: '收件箱', [LOG_KEY]: '报告/往来记录' };
  for (const v of p.positions) v.path = places[v.key];
  p.classes = [{ type: '项目', folder: '.', confirm: '已确认', patterns: ['工作/*/*/README.md', '个人与家庭/*.md'], nameFrom: '', statusField: '状态',
    statusMap: { 进行中: '进行中', 等反馈: '进行中', 草稿: '未开始', 还没开始: '未开始' },
    names: { sections: { 现在: '当前情况', 下一步: '下一步', 往来记录: '动态.md', 来源: '资料与成果入口' }, fields: {}, stripDate: false, writable: true },
    state: '叫法不一样', unmapped: [], others: [] }];
  return p;
};
const register = (root) => apply(finalize(draft(root)), { map: false, accept: new Set(['建-报告', '建-收件箱', '补状态-项目']), backupRoot: temp() });

test('新库三条路都带根导航，按实际关注类型和报告位置带路，旧 README 不覆盖', () => {
  for (const how of ['空', '梳理', '采访']) {
    const root = temp();
    write(root, '助理/花名册.md', '# 花名册\n');
    runInitNew(root, { how, focus: '学员|学员|在读=进行中', date: '2026-12-09' });
    const text = read(root, 'README.md');
    for (const s of ['从哪开始', '全局', '工作', '学员', 'data/原始资料', '[报告](报告)', 'AGENTS.md', '知识库登记']) assert.ok(text.includes(s), s);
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

test('自动摸底认全局里的关于我、正文状态、当前情况和同目录动态，四件事项全部认出', () => {
  const root = copy(); const before = snapshot(root); const p = scan(root);
  assert.equal(p.positions.find((x) => x.key === '关于我').path, '全局');
  const c = p.classes.find((x) => x.type === '项目');
  assert.equal(c.statusField, '状态');
  assert.ok(finalize(p).classes.find((c) => c.type === '项目').fills.some((f) => f.from === '正文' && f.value === '进行中'));
  assert.deepEqual(c.names.sections, { 现在: '当前情况', 下一步: '下一步', 来源: '资料与成果入口', 往来记录: '动态.md' });
  assert.equal(listObjects(root, c).length, 4, '同一种事项写法跨领域也全部登记');
  assert.deepEqual(new Set(listObjects(root, c).map((o) => o.name)), new Set(['预约家电检修', '年末培训复盘文章', '云汀商贸新人培训', '栖禾制造主管训练']));
  assert.deepEqual(snapshot(root), before);
});

test('确认后补齐四个项目开头，名称与阶段对上，25 份原文件正文一个字不变', () => {
  const root = copy(); const before = snapshot(root); register(root);
  for (const [r, text] of Object.entries(before)) {
    if (r === "AGENTS.md") assert.ok(read(root, r).startsWith(text));
    else assert.equal(bodyOf(read(root, r)), bodyOf(text), r);
  }
  assert.deepEqual(Object.keys(snapshot(root)).filter((r) => !(r in before)).sort(), ['报告/README.md', '报告/周报/README.md', '报告/日报/README.md', '收件箱/README.md']);
  assert.doesNotMatch(read(root, 'AGENTS.md'), /正文\//);
  const m = readMapping(root); assert.deepEqual(m.problems, []);
  const c = m.classes[0]; const objects = listObjects(root, c);
  assert.deepEqual(Object.fromEntries(objects.map((o) => [o.name, o.status])), {
    预约家电检修: '未开始', 年末培训复盘文章: '未开始', 云汀商贸新人培训: '进行中', 栖禾制造主管训练: '进行中',
  });
  assert.equal(objects.find((o) => o.name === '云汀商贸新人培训').raw, '等反馈');
  for (const o of objects) {
    const fm = head(read(root, o.rel));
    for (const key of ['类型', '名称', '状态', '更新', '确认', '隐私']) assert.ok(fm[key], `${o.name}：${key}`);
    if (o.name === '预约家电检修') assert.equal(Object.hasOwn(fm, '来源'), false);
    else assert.deepEqual(fm.来源, [`${dirname(o.rel)}/资料/需求摘记.md`]);
  }
  assert.equal(classesOf(root, m, objects[0].rel).length, 1);
  const r = checkKnowledgeBase(root);
  assert.deepEqual(r.errors, []); assert.deepEqual(r.stats.types, { 项目: 4 });
  assert.equal(r.warnings.length, 1); assert.match(r.warnings[0], /AGENTS.md/);
  assert.equal(m.positions.助理.from, '默认', '首助理两行留给 boss-team');
});

test('升级来源：资料目录和来源小节只收现存原件，去重后按路径排序，最多五份', () => {
  const root = copy(); const rel = '工作/客户与项目/栖禾制造主管训练/README.md';
  const dir = dirname(rel);
  for (const name of ['6', '3', '1', '5', '2', '4']) write(root, `${dir}/资料/${name}.txt`, '原件。');
  write(root, `${dir}/资料/草稿/不算.txt`, '草稿。');
  write(root, `${dir}/资料/成稿.md`, '产出。');
  write(root, rel, read(root, rel) + '\n- [再链一次](资料/1.txt)\n- [不存在](资料/没有.md)\n');
  const before = read(root, rel);
  const p = finalize(draft(root));
  const expected = ['1', '2', '3', '4', '5'].map((n) => `${dir}/资料/${n}.txt`);
  assert.deepEqual(p.classes[0].fills.find((f) => f.rel === rel).fields.来源, expected);
  assert.ok(report(p).includes(`来源：补 ${expected.join('、')}`));
  register(root);
  assert.deepEqual(head(read(root, rel)).来源, expected);
  assert.equal(bodyOf(read(root, rel)), before);
  assert.ok(!finalize(scan(root)).items.some((i) => i.id === '补状态-项目'));
});

test('升级来源：来源小节的普通链接、双链和正文中指向登记原件位置的链接都能补', () => {
  for (const rawRoot of ['data/原始资料', '99-原始材料']) {
    const root = copy(); const rel = '个人与家庭/预约家电检修.md';
    write(root, '凭据/检修来信.txt', '原件。');
    write(root, `${rawRoot}/电话记录.md`, '原件。');
    write(root, `${rawRoot}/未关联.md`, '没有关联，不收。');
    const before = read(root, rel) + `\n## 资料与成果入口\n- [来信](../凭据/检修来信.txt)\n- [[凭据/检修来信.txt|同一份]]\n- [失效](../凭据/没有.txt)\n\n## 备注\n- [[${rawRoot}/电话记录#记录]]\n`;
    write(root, rel, before);
    const d = draft(root); d.positions.find((p) => p.key === '原件').path = rawRoot;
    apply(finalize(d), { map: false, accept: new Set(['补状态-项目']), backupRoot: temp() });
    assert.deepEqual(head(read(root, rel)).来源, [`${rawRoot}/电话记录.md`, '凭据/检修来信.txt'].sort());
    assert.equal(bodyOf(read(root, rel)), before);
  }
});

test('升级来源：断链、目录、自身、草稿产出、动态和库外软链接都不算原件', () => {
  const root = copy(); const rel = '个人与家庭/预约家电检修.md';
  const outside = temp(); write(outside, '外面.txt', '不读。');
  symlinkSync(outside, join(root, '外部'));
  write(root, rel, read(root, rel) + '\n## 资料与成果入口\n- [没有](没有.txt)\n- [目录](../data/原始资料)\n- [自己](预约家电检修.md)\n- [外部](../外部/外面.txt)\n- [初稿](../工作/客户与项目/栖禾制造主管训练/产出/初稿.md)\n- [动态](../工作/客户与项目/栖禾制造主管训练/动态.md)\n');
  const before = read(root, rel); const p = finalize(draft(root));
  assert.equal(p.classes[0].fills.find((f) => f.rel === rel).source, '没有原件，不补');
  register(root);
  assert.equal(Object.hasOwn(head(read(root, rel)), '来源'), false);
  assert.equal(bodyOf(read(root, rel)), before);
  const checked = checkKnowledgeBase(root);
  assert.deepEqual(checked.errors, []);
  assert.deepEqual(checked.warnings, ['AGENTS.md 里还没有“我的资料在哪”那一段：说“检查一下我的知识库”可以补上']);
});

test('升级来源：已有来源或同义属性连空值也原样保留，有原件也不覆盖', () => {
  for (const opening of ['来源: 原先写的出处\n', 'source:\n  - 老板笔记\n', 'sources:\n', '出处: 留着\n']) {
    const root = copy(); const rel = '工作/客户与项目/栖禾制造主管训练/README.md';
    const before = `---\n${opening}---\n${read(root, rel)}`;
    write(root, rel, before);
    const d = draft(root); d.classes[0].names.fields.来源 = ['出处'];
    const p = finalize(d);
    assert.match(p.classes[0].fills.find((f) => f.rel === rel).source, /沿用原有/);
    apply(p, { map: false, accept: new Set(['补状态-项目']), backupRoot: temp() });
    const after = read(root, rel);
    assert.ok(after.includes(opening));
    assert.equal(bodyOf(after), bodyOf(before));
    assert.equal(Object.keys(head(after)).filter((k) => /^(来源|source|sources|出处)$/.test(k)).length, 1);
  }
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
  assert.equal(writable(c), true, '外置动态与标准的独立往来记录用同一套可写规矩');
  rmSync(join(root, s.往来记录.path));
  assert.match(checkKnowledgeBase(root).warnings.join('\n'), /动态.md.*现在没有或不能读/);
});

test('正文状态只作升级预填；日常只读开头，冲突、引用、代码、历史和口语都不猜', () => {
  const root = copy(); const c = draft(root).classes[0];
  assert.equal(bodyStatusClue('## 当前情况\n- **状态：** 等反馈\n', c).value, '等反馈');
  for (const text of [
    '## 当前情况\n进行中。下一步改课件。\n',
    '## 历史\n状态：已结束\n## 当前情况\n还要讨论。\n',
    '## 当前情况\n> 状态：已结束\n```\n状态：进行中\n```\n',
    '## 当前情况\n状态：进行中\n状态：已结束\n',
    '## 当前情况\n状态：进行中\n## 当前情况\n状态：已结束\n',
  ]) {
    assert.equal(bodyStatusClue(text, c).value, '', text);
    assert.equal(readObjectStatus(text, c).status, '没标', text);
  }
  const rel = '个人与家庭/预约家电检修.md';
  write(root, rel, '# 小事\n' + '背景文字。'.repeat(5000) + '\n## 当前情况\n状态：已结束\n');
  const p = finalize(draft(root));
  assert.equal(p.classes[0].fills.find((f) => f.rel === rel).value, '已结束', '升级读全当前小节');
  assert.equal(listObjects(root, c).find((o) => o.rel === rel).status, '没标', '未确认不登记成当前状态');
  const before = read(root, rel); register(root);
  assert.equal(bodyOf(read(root, rel)), before);
  write(root, rel, read(root, rel).replace('状态：已结束', '状态：进行中'));
  assert.equal(listObjects(root, c).find((o) => o.rel === rel).status, '已结束', '正文变了不影响开头状态');
});

test('没有唯一正文状态的列为拿不准，整份不写；--set 后补齐，备份与正文不变', () => {
  for (const status of ['还不确定。', '状态：进行中\n状态：已结束']) {
    const root = copy(); const rel = '个人与家庭/预约家电检修.md';
    write(root, rel, `# 小事\n## 当前情况\n${status}\n## 下一步\n再聊。\n`);
    const before = read(root, rel); const p = finalize(draft(root));
    assert.equal(p.classes[0].fills.find((f) => f.rel === rel).from, '拿不准');
    assert.match(report(p), /拿不准.*预约家电检修/);
    const backup = temp(); apply(p, { map: false, accept: new Set(['补状态-项目']), backupRoot: backup });
    assert.equal(read(root, rel), before, '状态不明时连其他开头字段也不写');
    const file = join(temp(), '草案.json'); writeFileSync(file, JSON.stringify(draft(root)));
    const cli = spawnSync(process.execPath, [join(here, '../upgrade.mjs'), root, '--plan', file, '--write', '--registration-only', '--accept', '补状态-项目', '--set', '预约家电检修=进行中', '--backup-root', temp()], { encoding: 'utf8' });
    assert.equal(cli.status, 0, cli.stdout + cli.stderr);
    assert.equal(bodyOf(read(root, rel)), before);
    assert.equal(listObjects(root, readMapping(root).classes[0]).find((o) => o.rel === rel).status, '进行中');
  }
});

test('只预览、或只写登记不接受补状态，都不改对象；旧正文登记报升级并能转成开头字段', () => {
  const root = copy(); const before = snapshot(root); const p = finalize(draft(root));
  assert.deepEqual(snapshot(root), before);
  const result = apply(p, { map: false, backupRoot: temp() });
  for (const [r, text] of Object.entries(before)) {
    if (r === "AGENTS.md") assert.ok(read(root, r).startsWith(text));
    else assert.equal(read(root, r), text);
  }
  write(root, 'AGENTS.md', read(root, 'AGENTS.md').replace('| 状态 |', '| 正文/当前情况/状态 |'));
  const errors = checkKnowledgeBase(root).errors.join('\n');
  assert.match(errors, /要升级：请补开头字段/); assert.match(errors, /检查一下我的知识库/);
  assert.ok(listObjects(root, readMapping(root).classes[0]).every((o) => o.status === '没标'));
  const upgraded = finalize(scan(root));
  const done = apply(upgraded, { map: false, accept: new Set(['补状态-项目']), backupRoot: temp() });
  assert.doesNotMatch(read(root, 'AGENTS.md'), /正文\//);
  for (const [r, text] of Object.entries(before)) {
    if (r === "AGENTS.md") { assert.ok(read(root, r).startsWith(text)); continue; }
    assert.equal(bodyOf(read(root, r)), bodyOf(text));
    if (read(root, r) !== text) assert.equal(read(done.backupDir, r), text, '原文先备份');
  }
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
});

test('更新日期先用明确业务日期，缺日期说明用修改时间；同义属性不重补，确认不抬高，正文保留 BOM 和混合换行', () => {
  const root = copy(); const rel = '个人与家庭/预约家电检修.md';
  const before = '\uFEFF---\r\nstatus: 还没开始\r\nlast_reviewed: 2026-12-01\r\nconfirmed: 待确认\r\nprivacy: 私密\r\nsource:\r\n  - 老板笔记\r\n标签: 留着\r\n---\r\n# 小事\n\r\n## 当前情况\n状态：已结束\n';
  write(root, rel, before);
  const d = draft(root); d.classes[0].statusField = 'status';
  const p = finalize(d); apply(p, { map: false, accept: new Set(['补状态-项目']), backupRoot: temp() });
  const after = read(root, rel);
  assert.equal(bodyOf(after), bodyOf(before)); assert.ok(after.startsWith('\uFEFF'));
  assert.doesNotMatch(after, /\n(?:更新|状态|来源|确认|隐私):/);
  assert.match(after, /标签: 留着/); assert.match(after, /类型: 项目/); assert.match(after, /名称: 预约家电检修/);
  const other = copy(); const old = read(other, rel);
  write(other, rel, old + '\n截至日期：2026-12-08\n');
  let f = finalize(draft(other)).classes[0].fills.find((f) => f.rel === rel);
  assert.equal(f.updated, '2026-12-08'); assert.match(f.dateFrom, /截至日期/);
  write(other, rel, old); utimesSync(join(other, rel), new Date('2026-12-06T08:00:00Z'), new Date('2026-12-06T08:00:00Z'));
  const plan = finalize(draft(other)); f = plan.classes[0].fills.find((f) => f.rel === rel);
  assert.equal(f.updated, '2026-12-06'); assert.match(report(plan), /文件修改日期/);
  assert.equal(f.confirm, '待确认'); assert.equal(f.privacy, '私密');
  assert.equal(plan.classes[0].fills.find((f) => f.name === '栖禾制造主管训练').updated, '2026-12-09');
});

test('动态和标准独立往来同样可写，照原排法追加，未登记可写或链接不放行', () => {
  for (const desc of [false, true]) {
    const root = copy(); register(root);
    const rel = '工作/客户与项目/栖禾制造主管训练/动态.md';
    const entries = ['## 2026-12-08\n原记录一。\n\n', '## 2026-12-09\n原记录二。\n'];
    const before = '# 动态\n\n' + (desc ? entries.reverse() : entries).join(''); write(root, rel, before);
    const permit = can(root, rel); assert.equal(permit.ok, true, permit.why);
    assert.match(permit.why, desc ? /第一条记录前面/ : /最后一条记录后面/);
    const addition = '## 2026-12-10\n新往来（已确认 2026-12-10）。';
    write(root, rel, appendLogText(before, addition));
    assert.equal(read(root, rel).replace(addition + '\n\n', ''), before);
    const c = readMapping(root).classes[0];
    assert.match(readObjectSections(root, rel.replace('动态.md', 'README.md'), c).往来记录.text, /新往来/);
    write(root, 'AGENTS.md', read(root, 'AGENTS.md').replace('| 可写 | 是 |', '| 可写 | 否 |'));
    const denied = can(root, rel);
    assert.equal(denied.ok, false);
    // 外测 P1-2：工作台 pa-update 只拿到“这类还没登记可写”，老板不知道怎么办。拒绝要说清为什么只读、下一步怎么做、给一句确认话
    assert.match(denied.why, /只读/);
    assert.match(denied.why, /升级/);
    assert.match(denied.why, /## 叫法：项目/);
    assert.match(denied.why, /\| 可写 \| 是 \|/);
    assert.match(denied.why, /“[^”]*项目[^”]*”/, '给一句老板可以直接回的确认话');
    assert.match(denied.why, /boss-kb|检查一下我的知识库/);
  }
  const root = temp(); runInitNew(root, { numbered: true, how: '空' });
  write(root, '02-项目/甲/README.md', '---\n类型: 项目\n名称: 甲\n状态: 进行中\n---\n');
  write(root, '02-项目/甲/往来记录.md', '# 往来记录\n## 2026-12-09\n原记录。\n');
  assert.equal(can(root, '02-项目/甲/往来记录.md').ok, true);
  const cls = readMapping(root).classes[0];
  assert.match(readObjectSections(root, '02-项目/甲/README.md', cls).往来记录.text, /原记录/);
  cls.names.sections.往来记录 = '往来记录';
  assert.match(readObjectSections(root, '02-项目/甲/README.md', cls).往来记录.text, /原记录/, '登记标准小节名时，仍按标准形态读独立记录');
  rmSync(join(root, '02-项目/甲/往来记录.md'));
  assert.equal(can(root, '02-项目/甲/往来记录.md').ok, false, '缺失的标准记录不误当成可直接新建的草稿');
  assert.throws(() => appendLogText('## 2026-12-09\n## 2026-12-07\n## 2026-12-08\n', '新记录'), /排法不一致/);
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
  assert.equal(can(root, rel).ok, false, '写前检查也不能顺着链接改');
});

test('根目录认法仍检查收件箱和后备往来重叠', () => {
  const root = copy(); register(root);
  write(root, 'AGENTS.md', read(root, 'AGENTS.md').replace('| 收件箱 | 收件箱 |', '| 收件箱 | 工作/收件箱 |'));
  assert.ok(readMapping(root).problems.some((x) => /收件箱.*叠在一起/.test(x)));
});

test('草案只改位置路径就按磁盘重看，不在已有全局里多建 README', () => {
  const root = copy(); const p = draft(root); p.positions.find((x) => x.key === '关于我').state = '没有';
  const f = finalize(p); assert.ok(!f.items.some((x) => x.id === '建-关于我'));
  apply(f, { map: false, accept: new Set(['建-报告', '建-收件箱']), backupRoot: temp() });
  assert.equal(readMapping(root).positions.关于我.path, '全局');
  assert.equal(existsSync(join(root, '全局/README.md')), false);
});

test('反复检查不重新从正文读状态，空开头和正文横线也逐字保留', () => {
  const root = copy(); const rel = '个人与家庭/预约家电检修.md';
  const original = '---\n---\n\n# 小事\n## 当前情况\n状态：还没开始\n状态：还没开始\n\n---\n末尾原文。  \n';
  write(root, rel, original); register(root);
  const after = read(root, rel);
  assert.equal(bodyOf(after), bodyOf(original));
  const p = finalize(scan(root));
  assert.ok(!p.items.some((i) => i.id === '补状态-项目'));
  apply(p, { map: false, backupRoot: temp() });
  assert.equal(read(root, rel), after);
});

test('升级来源：只有来源待补也能预览；普通链接按所在文件找，不读排除目录', () => {
  const root = copy(); const rel = '个人与家庭/预约家电检修.md';
  write(root, '资料/来信.txt', '同名，别选这份。');
  write(root, '个人与家庭/资料/来信.txt', '这份才是。');
  write(root, '个人与家庭/不读/原件.txt', '不收。');
  write(root, '个人与家庭/隐私/原件.txt', '不收。');
  write(root, '01-AI协作/建库档案.md', '## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n| 原有·不读 | 个人与家庭/不读 | 不读 |\n| 原有·只读 | 个人与家庭/隐私 | 不读 |\n');
  const before = '---\n类型: 项目\n名称: 预约家电检修\n状态: 还没开始\n更新: 2026-12-09\n确认: 待确认\n隐私: 私密\n---\n# 小事\n## 资料与成果入口\n- [来信](资料/来信.txt)\n- [不读](不读/原件.txt)\n- [隐私](隐私/原件.txt)\n';
  write(root, rel, before);
  const p = finalize(draft(root));
  const f = p.classes[0].fills.find((f) => f.rel === rel);
  assert.deepEqual(f.fields, { 来源: ['个人与家庭/资料/来信.txt'] });
  apply(p, { map: false, accept: new Set(['补状态-项目']), backupRoot: temp() });
  assert.deepEqual(head(read(root, rel)).来源, ['个人与家庭/资料/来信.txt']);
  assert.equal(bodyOf(read(root, rel)), bodyOf(before));
});
