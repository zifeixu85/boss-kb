import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { scan, finalize, apply, report, profileSections } from '../upgrade.mjs';
import { readMapping, listObjects } from '../mapping.mjs';
import { checkKnowledgeBase } from '../check.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const temps = [];
const temp = () => { const root = mkdtempSync(join(tmpdir(), 'boss-kb-items-')); temps.push(root); return root; };
after(() => temps.forEach((r) => rmSync(r, { recursive: true, force: true })));
const put = (r, p, text) => { mkdirSync(dirname(join(r, p)), { recursive: true }); writeFileSync(join(r, p), text); };
const fixture = (name) => { const r = temp(); cpSync(join(here, 'fixtures', name), r, { recursive: true }); return r; };
const plan = (r) => finalize(scan(r));
const objects = (r, p) => p.classes.flatMap((c) => listObjects(r, c));
const directories = (r, base = '') => readdirSync(join(r, base), { withFileTypes: true }).filter((e) => e.isDirectory()).flatMap((e) => { const p = join(base, e.name); return [p, ...directories(r, p)]; }).sort();
const first = (p) => report(p, { full: true, accept: new Set(['all']) }).split('—— 下面')[0];

test('事项文件夹自动清单列全四件，登记往返和原文保持一致', () => {
  const root = fixture('事项文件夹写法'); const p = plan(root);
  const expected = ['预约家电检修', '年末培训复盘文章', '云汀商贸新人培训', '栖禾制造主管训练'];
  assert.deepEqual(objects(root, p).map((o) => o.name), expected);
  assert.match(first(p), /项目 4 件我都认出来了/);
  assert.match(first(p), /- 项目 4 件：预约家电检修、年末培训复盘文章、云汀商贸新人培训、栖禾制造主管训练/);
  assert.equal(p.classes[0].folder, '.');
  const original = new Map(objects(root, p).map((o) => [o.rel, readFileSync(join(root, o.rel), 'utf8')]));
  apply(p, { backupRoot: temp() });
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.deepEqual(objects(root, m).map((o) => o.name), expected);
  for (const [rel, text] of original) assert.equal(readFileSync(join(root, rel), 'utf8'), text);
});

test('最小骨架无需客户与项目中间层，两件事项都能原地登记', () => {
  const root = fixture('事项最小骨架'); const p = plan(root);
  assert.deepEqual(objects(root, p).map((o) => o.name), ['预约检修', '准备分享']);
  assert.match(first(p), /项目 2 件/);
  apply(p, { accept: new Set(['all']), backupRoot: temp() });
  assert.deepEqual(objects(root, readMapping(root)).map((o) => [o.name, o.status]), [['预约检修', '未开始'], ['准备分享', '进行中']]);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
});

test('事项不受领域名和深度限制；动态、资料、产出任一项都可，子文件不重复计数', () => {
  const root = temp();
  for (const [dir, sibling] of [['兴趣/一/二/三/深处的事', '动态.md'], ['工作/季度复盘', '资料/原稿.md'], ['学习/研究项目', '产出/初稿.md'], ['资料/整理家谱', '动态.md']]) {
    put(root, `${dir}/README.md`, '# 一件事\n## 当前情况\n状态：进行中\n');
    put(root, `${dir}/${sibling}`, '# 子材料\n状态：进行中\n');
  }
  const p = plan(root);
  assert.deepEqual(new Set(objects(root, p).map((o) => o.name)), new Set(['深处的事', '季度复盘', '研究项目', '整理家谱']));
  assert.ok(!p.positions.some((p) => p.key === '报告' && p.path === '工作/季度复盘'));
});

test('单文件开头或正文写状态都认，历史和引用不当成已确认的当前状态', () => {
  const root = temp();
  put(root, '家庭/开头.md', '---\n状态: 进行中\n---\n# 一件事\n');
  put(root, '学习/正文.md', '# 一件事\n状态：还没开始\n');
  put(root, '工作/历史.md', '# 一件事\n## 历史\n状态：已结束\n');
  put(root, '工作/引用.md', '# 引用\n> 状态：进行中\n```\n状态：进行中\n```\n');
  const p = plan(root);
  assert.equal(objects(root, p).length, 3);
  const historical = p.classes[0].fills.find((f) => f.rel === '工作/历史.md');
  assert.equal(historical.value, '');
  assert.match(first(p), /工作\/历史.md/);
});

test('像事项但认不准的逐处列路径，结论也说明数量，all 不登记这些候选', () => {
  const root = fixture('事项最小骨架');
  put(root, '兴趣/观察/README.md', '# 观察\n## 下一步\n再想想。\n');
  put(root, '家庭/待商量.md', '# 待商量\n## 当前情况\n还没定。\n');
  const p = plan(root), text = first(p);
  assert.equal(objects(root, p).length, 2);
  assert.equal(p.uncertain.length, 2);
  assert.match(text.split('\n')[0], /另有 2 处拿不准/);
  for (const path of ['兴趣/观察/README.md', '家庭/待商量.md']) assert.ok(text.slice(text.indexOf('要你定的：')).includes(path));
  apply(p, { accept: new Set(['all']), backupRoot: temp() });
  assert.equal(objects(root, readMapping(root)).length, 2);
});

test('超过十二件也逐件列名，结论件数和我是这样认的一致', () => {
  const root = temp();
  for (let i = 1; i <= 16; i++) put(root, `生活/事项${i}.md`, '# 事项\n状态：进行中\n');
  const p = plan(root), text = first(p);
  assert.match(text, /项目 16 件我都认出来了/);
  const line = text.split('\n').find((l) => l.startsWith('- 项目 16 件：'));
  assert.equal(line.split('：')[1].split('、').length, 16);
  assert.doesNotMatch(line, / 等$/);
});

test('没有客户就不提议客户类；没有编号的库，建议的位置也不带编号', () => {
  const root = fixture('事项最小骨架'), p = plan(root);
  assert.ok(!p.classes.some((c) => c.type === '客户'));
  assert.ok(!p.items.some((i) => i.id === '建-客户' || i.id === '建-项目'));
  assert.ok(p.items.filter((i) => i.mkdir).every((i) => !/^\d/.test(i.mkdir)));
  assert.doesNotMatch(first(p), /10-客户|90-日志与报告|00-收件箱/);
});

test('原库有编号时延续编号建议', () => {
  const root = temp(); put(root, '01-工作/备课.md', '# 备课\n状态：进行中\n');
  assert.equal(plan(root).positions.find((p) => p.key === '报告').path, '90-日志与报告');
});

const hashOf = (r) => Object.fromEntries(readdirSync(r, { recursive: true }).filter((f) => f.endsWith('.md')).map((f) => [f, readFileSync(join(r, f), 'utf8')]));
const added = (before, after) => after.filter((d) => !before.includes(d));

test('都按你说的办通过真实 CLI 执行：只新增报告（含日报、周报）和收件箱，放在“全局”那一层，不新增客户等业务类别文件夹', () => {
  const root = fixture('事项文件夹写法'), before = directories(root);
  const p = plan(root);
  const preview = report(p, { full: true, accept: new Set(['all']) });
  assert.match(first(p), /我会新建 2 个文件夹（“都按你说的办”就包含）：报告放在 全局\/报告——总助出的日报、周报放这[^\n]*；收件箱放在 全局\/收件箱——新材料先放这，工作台驾驶舱里“要你确认的资料”读这里。放这里是因为你的库有“全局”这一层/);
  assert.match(preview, /这句话包含新建报告、收件箱，不包含新建别的文件夹/);
  assert.doesNotMatch(first(p), /这句话不包含新建空文件夹|需单独说“建”/);
  const r = spawnSync(process.execPath, [join(here, '../upgrade.mjs'), root, '--write', '--accept', 'all', '--backup-root', temp()], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(added(before, directories(root)), ['全局/报告', '全局/报告/周报', '全局/报告/日报', '全局/收件箱'].map((d) => join(...d.split('/'))));
  for (const d of ['全局/报告', '全局/报告/日报', '全局/报告/周报', '全局/收件箱']) {
    const t = readFileSync(join(root, d, 'README.md'), 'utf8');
    assert.ok(t.trim().split('\n').length <= 3, d); assert.match(t, /工作台/, d);
  }
  const m = readMapping(root);
  assert.deepEqual([m.positions.报告, m.positions.收件箱], [{ path: '全局/报告', from: '登记' }, { path: '全局/收件箱', from: '登记' }]);
  assert.equal(m.positions['往来记录（写不进原文件时放这）'].path, '全局/往来记录', '往来记录不塞进只放报告的文件夹');
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /收件箱在 `全局\/收件箱`/);
  assert.match(agents, /报告在 `全局\/报告`（日报放 `全局\/报告\/日报`，周报放 `全局\/报告\/周报`）/);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
  assert.equal(objects(root, readMapping(root)).length, 4, '新建的说明文件不被认成事项');
});

test('最小骨架没有“全局”这一层：报告、收件箱放最外层，不带编号；说“不建报告”就不建、也不登记', () => {
  const root = fixture('事项最小骨架'), before = directories(root);
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  assert.deepEqual(added(before, directories(root)), ['收件箱', '日志与报告', '日志与报告/周报', '日志与报告/日报'].map((d) => join(...d.split('/'))));
  assert.equal(readMapping(root).positions.报告.path, '日志与报告');
  const other = fixture('事项最小骨架'), was = directories(other);
  const p = plan(other);
  assert.match(report(p, { accept: new Set(['all', '不建-报告']) }), /你说了先不建：报告/);
  apply(p, { accept: new Set(['all', '不建-报告']), backupRoot: temp() });
  assert.deepEqual(added(was, directories(other)), ['收件箱']);
  const m = readMapping(other);
  assert.equal(m.positions.报告.from, '默认');
  assert.equal(m.positions.收件箱.path, '收件箱');
  assert.doesNotMatch(readFileSync(join(other, 'AGENTS.md'), 'utf8'), /报告在/);
});

test('库里已有“周报”文件夹：登记现成的，不新建报告', () => {
  for (const name of ['事项最小骨架', '事项文件夹写法']) {
    const root = fixture(name);
    const at = name === '事项最小骨架' ? '工作/周报' : '全局/周报';
    put(root, `${at}/2026-W48.md`, '# 第 48 周\n');
    const before = directories(root), p = plan(root);
    const want = name === '事项最小骨架' ? '工作/周报' : '全局';
    assert.deepEqual(p.positions.find((x) => x.key === '报告'), { key: '报告', path: want, state: '叫法不一样', why: p.positions.find((x) => x.key === '报告').why });
    assert.match(p.positions.find((x) => x.key === '报告').why, new RegExp(`你已有 ${at}`));
    assert.ok(!p.items.some((i) => i.id === '建-报告'));
    apply(p, { accept: new Set(['all']), backupRoot: temp() });
    assert.ok(!added(before, directories(root)).some((d) => /报告/.test(d)), name);
    assert.equal(readMapping(root).positions.报告.path, want);
    assert.equal(objects(root, readMapping(root)).length, name === '事项最小骨架' ? 2 : 4, '报告位置不吞掉事项');
    assert.doesNotThrow(() => apply(plan(root), { accept: new Set(['建-报告']), backupRoot: temp() }), '已有现成的再说“建报告”只照常登记');
  }
});

test('带编号的库跟着编号建：00-收件箱、90-日志与报告', () => {
  const root = temp(); put(root, '01-工作/备课.md', '# 备课\n状态：进行中\n');
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  for (const d of ['00-收件箱', '90-日志与报告', '90-日志与报告/日报', '90-日志与报告/周报']) assert.ok(existsSync(join(root, d, 'README.md')), d);
  const m = readMapping(root);
  assert.deepEqual([m.positions.报告.path, m.positions.收件箱.path, m.positions['往来记录（写不进原文件时放这）'].path], ['90-日志与报告', '00-收件箱', '90-日志与报告/往来记录']);
});

test('关于我仍要单独点名才建；只点名建报告时只建这一处，根导航不链接未建的目录', () => {
  const root = fixture('事项最小骨架'); rmSync(join(root, 'README.md'));
  const p = plan(root);
  assert.match(first(p), /关于我（关于我）现在没有，这次不替你建；要建请单独说“建关于我”/);
  apply(p, { accept: new Set(['建-报告', '补根导航']), backupRoot: temp() });
  assert.ok(existsSync(join(root, '日志与报告/周报/README.md')));
  assert.ok(!existsSync(join(root, '收件箱')) && !existsSync(join(root, '关于我')));
  assert.equal(readMapping(root).positions.报告.from, '登记');
  const nav = readFileSync(join(root, 'README.md'), 'utf8');
  assert.match(nav, /\[报告\]\(日志与报告\)/);
  assert.doesNotMatch(nav, /\[关于我\]|\[原件\]/);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
});

test('已经登记过、当时没建的库：再检查一次或直接说“建报告”“建收件箱”就补建并更新登记，别的不重做', () => {
  // 先照 3.1.2 的做法登记：都按你说的办，但没建这两个文件夹；往来记录登记在旧的默认处
  const old = (name) => {
    const root = fixture(name);
    apply(plan(root), { accept: new Set(['all', '不建-报告', '不建-收件箱']), backupRoot: temp() });
    const f = join(root, 'AGENTS.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/\| 往来记录（写不进原文件时放这） \| [^|]+ \|/, '| 往来记录（写不进原文件时放这） | 日志与报告/往来记录 |'));
    return root;
  };
  // 一、再说一次“检查一下我的知识库”，都按你说的办
  const root = old('事项文件夹写法'), files = hashOf(root);
  const again = plan(root);
  assert.deepEqual(again.items.filter((i) => i.mkdir).map((i) => [i.id, i.mkdir]), [['建-报告', '全局/报告'], ['建-收件箱', '全局/收件箱']]);
  assert.ok(again.classes.every((c) => !(c.fills || []).some((f) => f.value)), '补过的字段不再补；剩下的只是还没定状态的');
  apply(again, { accept: new Set(['all']), backupRoot: temp() });
  const m = readMapping(root);
  assert.deepEqual([m.positions.报告.path, m.positions.收件箱.path, m.positions['往来记录（写不进原文件时放这）'].path], ['全局/报告', '全局/收件箱', '全局/往来记录']);
  const now = hashOf(root);
  for (const [f, t] of Object.entries(files)) if (!/^(知识库档案|AGENTS)\.md$/.test(f)) assert.equal(now[f], t, `${f} 不该被改`);
  assert.match(now['AGENTS.md'], /报告在 `全局\/报告`/);
  // 二、直接说“建收件箱”
  const other = old('事项最小骨架'), was = hashOf(other), dirs = directories(other);
  apply(plan(other), { accept: new Set(['建-收件箱']), backupRoot: temp() });
  assert.deepEqual(added(dirs, directories(other)), ['收件箱']);
  assert.equal(readMapping(other).positions.收件箱.from, '登记');
  assert.equal(readMapping(other).positions.报告.from, '默认');
  const after = hashOf(other);
  for (const [f, t] of Object.entries(was)) if (!/^(知识库档案|AGENTS)\.md$/.test(f)) assert.equal(after[f], t, `${f} 不该被改`);
  // 三、登记过的位置被挪走了：都按你说的办就在原位置补建
  rmSync(join(other, '收件箱'), { recursive: true });
  const lost = plan(other);
  assert.ok(lost.items.some((i) => i.id === '建-收件箱' && i.mkdir === '收件箱'));
  apply(lost, { accept: new Set(['all']), backupRoot: temp() });
  assert.ok(existsSync(join(other, '收件箱/README.md')));
});

test('重复检查不重复计数，新领域再添一件可增量登记', () => {
  const root = fixture('事项最小骨架');
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  put(root, '兴趣/练琴.md', '# 练琴\n状态：进行中\n');
  const p = plan(root); assert.equal(objects(root, p).length, 3);
  apply(p, { accept: new Set(['all']), backupRoot: temp() });
  assert.equal(objects(root, plan(root)).length, 3);
});

test('事项发现不跟随软链接，也不打开登记为不读的领域', () => {
  const root = fixture('事项最小骨架'), outside = temp();
  put(outside, '外面的事.md', '状态：进行中\n'); symlinkSync(outside, join(root, '链接'));
  put(root, '01-AI协作/建库档案.md', '## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n| 原有·不读 | 私人 | 不读 |\n');
  put(root, '私人/不能看.md', '状态：进行中\n');
  const p = plan(root);
  assert.equal(objects(root, p).length, 2);
  assert.doesNotMatch(report(p), /不能看|外面的事/);
});

const workbenchCheck = resolve(here, '../../..', 'boss-workbench/template/scripts/kb-check.mjs');
test('不确定的领域导航不遮住子事项；已标待办的辅助记录不再猜成项目', () => {
  const root = temp();
  put(root, '工作/README.md', '# 工作\n## 下一步\n分头推进。\n');
  put(root, '工作/备课/README.md', '# 备课\n状态：进行中\n');
  put(root, '工作/备课/动态.md', '# 动态\n');
  put(root, '生活/近期要事.md', '---\n类型: 待办\n状态: 进行中\n---\n# 辅助记录\n');
  const p = plan(root);
  assert.deepEqual(objects(root, p).map((o) => o.name), ['备课']);
  assert.deepEqual(p.uncertain.map((u) => u.rel), ['工作/README.md']);
});

test('老板在草案里把候选加入登记后，不再重复问同一路径算不算事项', () => {
  const root = fixture('事项最小骨架');
  put(root, '兴趣/试写.md', '# 试写\n## 下一步\n先写一段。\n');
  const d = scan(root); assert.equal(d.uncertain.length, 1);
  d.classes[0].patterns.push('兴趣/试写.md');
  const p = finalize(d);
  assert.equal(objects(root, p).length, 3);
  assert.deepEqual(p.uncertain, []);
  assert.doesNotMatch(first(p), /这处算不算一件事/);
  assert.match(first(p), /试写.*拿不准|拿不准.*试写/);
});

test('相邻工作台现有检测器能读回跨领域登记的全部事项', { skip: !existsSync(workbenchCheck) }, async () => {
  const { checkKb, objectFiles } = await import(pathToFileURL(workbenchCheck).href);
  for (const [fixtureName, count] of [['事项文件夹写法', 4], ['事项最小骨架', 2]]) {
    const root = fixture(fixtureName); apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
    const c = readMapping(root).classes[0];
    assert.equal(objectFiles(root, c.folder, c.patterns, c.type).length, count);
    const focus = checkKb(root).pages.find((p) => p.id === 'focus');
    assert.equal(focus.status, '能用');
    assert.equal(focus.classes.find((c) => c.name === '项目').count, count);
  }
});

// 外测 A4：归档里的测试项被算成一件、总表状态没读、排除过的下次又问；根 README 状态句没跟着改
const tableKb = () => {
  const root = temp();
  put(root, 'README.md', '# 哆啦的库\n\n- 先看全局/当前事项.md。\n- 还没有做过检查升级。\n');
  put(root, '全局/关于我.md', '# 哆啦\n');
  put(root, '全局/当前事项.md', '# 当前事项\n| 事项 | 状态 |\n|---|---|\n| [改版](../工作/改版/README.md) | 进行中 |\n| [验收](../工作/验收/README.md) | 等人 |\n| [结课](../学习/结课/README.md) | 已结束 |\n');
  for (const d of ['工作/改版', '工作/验收', '学习/结课', '资料与归档/归档/验证/试写文章']) {
    put(root, `${d}/README.md`, `# ${d.split('/').pop()}\n\n## 当前情况\n详见当前事项表。\n\n## 下一步\n待定。\n`);
    put(root, `${d}/动态.md`, '# 动态\n- 2026-12-01 记录。\n');
  }
  return root;
};

test('归档里的不算事项；状态以事项总表为准；表里没有的列成拿不准；说不算后记进不读名单，下次不再问', () => {
  const root = tableKb(), p = plan(root), text = first(p);
  assert.deepEqual(objects(root, p).map((o) => o.name).sort(), ['改版', '结课', '验收']);
  assert.match(text, /^结论：共认出 3 件事：3 个项目。/);
  assert.match(text, /没算成事项：资料与归档/);
  const fills = Object.fromEntries(p.classes[0].fills.map((f) => [f.name, [f.value, f.from]]));
  assert.deepEqual(fills.改版, ['进行中', '总表']);
  assert.deepEqual(fills.结课, ['已结束', '总表']);
  assert.equal(fills.验收[1], '拿不准', '“等人”要老板定算哪个阶段');
  assert.ok(text.indexOf('要你定的：') < text.indexOf('我是这样认的：'), '要选的放在长清单前面');

  put(root, '工作/试写/README.md', '# 试写\n\n## 当前情况\n只是测试。\n');
  put(root, '工作/试写/动态.md', '# 动态\n');
  const again = plan(root);
  assert.deepEqual(again.uncertain.map((u) => [u.rel, /不在事项总表/.test(u.reason)]), [['工作/试写/README.md', true]]);
  const r = spawnSync(process.execPath, [join(here, '../upgrade.mjs'), root, '--write', '--accept', 'all', '--set', '验收=进行中', '--exclude', '工作/试写/README.md', '--backup-root', temp()], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /\| 原有·不读 \| 工作\/试写 \| 升级检查时你说不算事项/);
  const later = plan(root);
  assert.deepEqual(later.uncertain, []);
  assert.doesNotMatch(report(later), /试写/);
  assert.equal(objects(root, readMapping(root)).length, 3);
  assert.match(readFileSync(join(root, '工作/验收/README.md'), 'utf8'), /^---\n[\s\S]*状态: 进行中/);
});

test('根 README 写着“还没有做过检查升级”：列进改动清单，确认后只改这一行', () => {
  const root = tableKb(), p = plan(root), text = first(p);
  assert.ok(p.items.some((i) => i.id === '更新根导航状态'));
  assert.match(text, /根目录 README\.md 里还写着“- 还没有做过检查升级。”/);
  apply(p, { accept: new Set(['建-报告']), backupRoot: temp() });
  assert.match(readFileSync(join(root, 'README.md'), 'utf8'), /还没有做过检查升级/, '没点头不改');
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /还没有做过检查升级/);
  assert.match(readme, /^# 哆啦的库\n\n- 先看全局\/当前事项.md。\n- 已做过检查升级（\d{4}-\d{2}-\d{2}），登记在 AGENTS\.md/);
  assert.ok(!plan(root).items.some((i) => i.id === '更新根导航状态'), '改过就不再提');
});

test('升级完立即复查：不再问换 AGENTS.md 那一段，也没有任何待确认项；真是旧写法时才提议替换', () => {
  for (const make of [tableKb, () => fixture('事项文件夹写法'), () => fixture('事项最小骨架')]) {
    const root = make(), p = finalize({ ...scan(root), sets: { 验收: '进行中', 云汀商贸新人培训: '进行中' } });
    apply(p, { accept: new Set(['all']), backupRoot: temp() });
    const again = plan(root), text = report(again);
    assert.match(text.split('\n')[0], /已经整理好，没有要补的/, text);
    // 外测 P2：复查什么都不用改时收短——不摆空的“要你定的”，不再列一遍要写的全文
    assert.doesNotMatch(text, /要你定的：/);
    assert.match(text, /没有要你确认的，这次什么都不用改/);
    const full = report(again, { full: true, accept: new Set(['all']) });
    assert.doesNotMatch(full, /都按你说的办时/);
    assert.match(full, /登记和 AGENTS\.md 里那一段都已是最新/);
    assert.doesNotMatch(text.split('—— 下面')[0], /换成新的|拿不准|同意我|我收到你的回答才动手/);
    assert.deepEqual(again.uncertain, []);
    assert.deepEqual(apply(again, { accept: new Set(['all']), dryRun: true }).todo, [], '复查不该再有要写的');
  }
  // 只差空白不算旧写法
  const root = tableKb(); apply(finalize({ ...scan(root), sets: { 验收: '进行中' } }), { accept: new Set(['all']), backupRoot: temp() });
  const f = join(root, 'AGENTS.md'), text = readFileSync(f, 'utf8');
  writeFileSync(f, text.replace('## 我的资料在哪（给 AI 看）', '## 我的资料在哪（给 AI 看）   \n'));
  assert.match(report(plan(root)).split('\n')[0], /已经整理好，没有要补的/);
  // 真是旧写法：提议替换
  writeFileSync(f, text.replace(/- 成果放在对象自己的成果文件夹。[^\n]*\n/, ''));
  assert.match(report(plan(root)), /把 AGENTS\.md 里“我的资料在哪”那一段换成新的/);
});

// 外测 P1-11：真实大库里每个项目下都有一份 对标/对标链接.md，被当成 4 个都叫“对标”的项目；领域里的“小红书/复盘”被登记成全库的报告位置
test('每件事里同名的资料子目录不算一件件事；领域里的复盘文件夹不当报告位置', () => {
  const root = fixture('升级-大库对标');
  const p = plan(root);
  const names = objects(root, p).map((o) => o.name).sort();
  assert.deepEqual(names, ['公众号改版', '小红书起号', '线下课筹备', '视频号试水'].sort());
  assert.ok(!names.includes('对标'));
  assert.deepEqual(p.uncertain, [], '认对了就不再一份份问');
  const report = p.positions.find((x) => x.key === '报告');
  assert.notEqual(report.path, '小红书/复盘');
  assert.equal(report.path, '全局/报告');
  assert.equal(report.state, '没有');
});

test('最外层或“全局”里的复盘、日志文件夹仍认作报告位置', () => {
  for (const dir of ['复盘', '全局/工作日志']) {
    const root = temp();
    put(root, '全局/关于我.md', '# 关于我\n');
    put(root, `${dir}/2026-11.md`, '# 十一月\n');
    const report = plan(root).positions.find((x) => x.key === '报告');
    assert.equal(report.path, dir, dir);
  }
});

// 外测 P1-10：正文“小雨一个人回不过来”把客户项目标成私密。隐私只看路径、标题、开头字段和明确的隐私词
test('补隐私：正文里顺口的“一个人”“家庭装”不算私密；路径、标题或明确隐私词才算', async () => {
  const { objectFieldPlan } = await import('../upgrade-fields.mjs');
  const root = temp();
  const cls = { type: '项目', names: { sections: {} } };
  const privacyOf = (rel, text) => { put(root, rel, text); return objectFieldPlan(root, { rel, name: rel.split('/').at(-2) }, cls, text, '进行中').fields.隐私; };
  assert.equal(privacyOf('工作/客户项目/云栖民宿-预订问答/README.md', '# 云栖民宿-预订问答\n\n## 当前情况\n客人多从小红书来问房型，小雨一个人回不过来；还要做家庭房的介绍、个人游客的问答。\n'), '内部');
  assert.equal(privacyOf('工作/客户项目/远山科技-收入看板/README.md', '# 远山科技-收入看板\n\n## 当前情况\n帮客户做销售收入看板。\n'), '内部', '项目名里的“收入”是业务词');
  assert.equal(privacyOf('个人与家庭/体检预约/README.md', '# 体检预约\n\n## 当前情况\n约周六。\n'), '私密', '路径是个人与家庭');
  assert.equal(privacyOf('工作/杂事/办证/README.md', '# 哆啦的个人证件补办\n\n## 当前情况\n等通知。\n'), '私密', '标题写明个人证件');
  assert.equal(privacyOf('工作/杂事/登记/README.md', '# 报名登记\n\n## 当前情况\n表里要填身份证号和家庭住址。\n'), '私密', '正文出现明确的隐私词');
  assert.equal(privacyOf('工作/杂事/保险/README.md', '---\n类型: 项目\n标签: 家庭\n---\n# 保险续保\n'), '私密', '开头字段写着家庭');
});

// 外测 P1-1：工作台的小红书模块要在“位置”表加一行“| 小红书稿件 | <目录> |”才能把草稿存进知识库；
// 加了以后体检报“不认识，只认这七个”、退出码 1。现在认识小红书稿件；别的工具登记的行只提醒、不算错
test('“位置”表：小红书稿件认得；不认识的行只提醒并说明可以保留，体检照样通过', () => {
  const root = fixture('事项最小骨架'); apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(agents, /\| 收件箱 \| [^|\n]+ \|\n/);
  const withRows = agents.replace(/(\| 收件箱 \| [^|\n]+ \|\n)/, '$1| 小红书稿件 | 工作/内容/小红书稿件 |\n| 公众号稿件 | 工作/内容/公众号 |\n');
  writeFileSync(join(root, 'AGENTS.md'), withRows);
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.equal(m.extraPositions?.小红书稿件?.path, '工作/内容/小红书稿件');
  assert.ok(m.warnings.some((w) => w.includes('公众号稿件') && /别的工具/.test(w) && /保留/.test(w)), m.warnings.join('\n'));
  assert.ok(!m.warnings.some((w) => w.includes('“小红书稿件”')), '认得的不提醒');
  const r = checkKnowledgeBase(root);
  assert.deepEqual(r.errors, []);
  const cli = spawnSync(process.execPath, [join(here, '..', 'check.mjs'), root], { encoding: 'utf8' });
  assert.equal(cli.status, 0, cli.stdout + cli.stderr);
});

test('再跑一次升级写登记：“位置”表里别的工具登记的行原样留着', () => {
  const root = fixture('事项最小骨架'); apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8').replace(/(\| 收件箱 \| [^|\n]+ \|\n)/, '$1| 小红书稿件 | 工作/内容/小红书稿件 |\n| 公众号稿件 | 工作/内容/公众号 |\n');
  writeFileSync(join(root, 'AGENTS.md'), agents);
  put(root, '工作/新事/README.md', '# 新事\n状态：进行中\n## 下一步\n先做。\n');
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  const after = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(after, /\| 小红书稿件 \| 工作\/内容\/小红书稿件 \|/);
  assert.match(after, /\| 公众号稿件 \| 工作\/内容\/公众号 \|/);
  assert.equal(readMapping(root).extraPositions.小红书稿件.path, '工作/内容/小红书稿件');
  const table = profileSections(plan(root), new Set(['all'])).位置;
  assert.match(table, /\| 小红书稿件 \| 工作\/内容\/小红书稿件 \|/, '重写“位置”表时也带上');
  assert.match(table, /\| 公众号稿件 \| 工作\/内容\/公众号 \|/);
});

// 外测 P1-2：升级后老板原有结构默认只读（有意的安全设计，不自动改）；报告里要列出哪几类只读、给一句老板可以直接回的确认话，
// 老板点头后 boss-kb 用 --writable 代加“| 可写 | 是 |”，工作台 pa-update 就能写
test('升级报告列出只读的几类并给确认话；--writable 代加可写，原有文字不动', () => {
  const root = fixture('事项文件夹写法');
  const text = report(plan(root), { full: true, accept: new Set(['all']) });
  const line = text.split('\n').find((l) => l.startsWith('只读的几类：'));
  assert.ok(line, text.slice(0, 1500));
  assert.match(line, /项目/);
  assert.match(line, /“项目可以直接写。”/);
  apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
  const before = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.doesNotMatch(before, /\| 可写 \| 是 \|/, '升级默认只读，不自动改成可写');
  const home = temp();
  const run = (...args) => spawnSync(process.execPath, [join(here, '..', 'upgrade.mjs'), root, ...args], { encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home } });
  const preview = run('--writable', '项目');
  assert.equal(preview.status, 0, preview.stdout + preview.stderr);
  assert.equal(readFileSync(join(root, 'AGENTS.md'), 'utf8'), before, '不带 --write 只预览');
  const done = run('--writable', '项目', '--write');
  assert.equal(done.status, 0, done.stdout + done.stderr);
  const after = readFileSync(join(root, 'AGENTS.md'), 'utf8');
  assert.match(after, /## 叫法：项目\n\n\| 标准 \| 我的叫法 \|\n\|---\|---\|\n(?:\|[^\n]*\n)*\| 可写 \| 是 \|/);
  assert.ok(readMapping(root).classes.find((c) => c.type === '项目').names.writable);
  const bad = run('--writable', '不存在的类', '--write');
  assert.notEqual(bad.status, 0);
  assert.match(bad.stdout + bad.stderr, /不存在的类/);
});

test('可选目录调整多了只给一句合计，少的照样逐条列', async () => {
  const { layoutMoveNote } = await import('../upgrade.mjs');
  const moves = Array.from({ length: 14 }, (_, i) => ({ kind: 'output', from: `工作/事${i}/产出`, to: `工作/事${i}/output` }));
  const many = layoutMoveNote(moves);
  assert.equal(many.split('\n').length, 1);
  assert.match(many, /有 14 处可以改/);
  assert.match(many, /--move-layout output/);
  assert.equal(layoutMoveNote(moves.slice(0, 2)).split('\n').length, 3);
});

// 手册的“工作/<领域>/<事项>/”（2026-12-09）：领域（产品、内容创作、客户与项目）是分组，不是类型
const handbookWork = (extra = () => {}) => {
  const r = temp();
  put(r, 'AGENTS.md', '# AGENTS\n\n先读 全局/关于我.md。\n');
  put(r, '全局/关于我.md', '# 关于我\n\n内容。\n');
  const item = (domain, name) => {
    put(r, `工作/${domain}/${name}/README.md`, `# ${name}\n\n## 背景\n为什么做。\n\n## 现状\n在推进。\n\n## 下一步\n- 约下周会议\n`);
    put(r, `工作/${domain}/${name}/动态.md`, '# 动态\n\n## 2026-12-05\n开了启动会。\n');
    put(r, `工作/${domain}/${name}/资料/会议.md`, '# 会议\n');
    put(r, `工作/${domain}/${name}/产出/方案.md`, '# 方案\n');
  };
  item('产品', '工作台二期'); item('内容创作', '公众号周更'); item('内容创作', '视频号试水');
  item('客户与项目', '远山科技-客服助手'); item('客户与项目', '青禾教育-招生助手');
  extra(r, item);
  return r;
};

test('手册的 工作/<领域>/<事项>/：五件都认成项目，“产品”是领域不是产品类型；认法写通配，以后新建的事项也认得到', () => {
  const root = handbookWork(); const p = plan(root);
  assert.deepEqual(p.classes.map((c) => c.type), ['项目'], '只有项目一类，不多出“产品”');
  const project = p.classes[0];
  assert.equal(project.folder, '工作');
  assert.deepEqual(project.patterns, ['*/*/README.md']);
  assert.deepEqual(objects(root, p).map((o) => o.name).sort(), ['公众号周更', '工作台二期', '视频号试水', '远山科技-客服助手', '青禾教育-招生助手'].sort());
  assert.match(first(p), /项目 5 件/);
  assert.match(first(p), /产品、内容创作、客户与项目.*领域/, '说清这几个文件夹当成领域（分组）');
  apply(p, { backupRoot: temp() });
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  put(root, '工作/内容创作/小红书起号/README.md', '# 小红书起号\n\n## 现状\n刚开始。\n');
  assert.ok(objects(root, readMapping(root)).some((o) => o.name === '小红书起号'), '登记后新建的事项不用再登记');
});

test('工作/ 里名字正好是别的类型的文件夹（客户、联系人）不当领域：留给那一类自己认，项目按领域逐个写', () => {
  const root = handbookWork((r) => {
    put(r, '工作/客户/山野小铺.md', '# 山野小铺\n\n## 现状\n在谈。\n');
    put(r, '工作/客户/云杉茶业.md', '# 云杉茶业\n\n## 现状\n合作中。\n');
  });
  const p = plan(root);
  assert.deepEqual(p.classes.map((c) => c.type).sort(), ['客户', '项目']);
  const project = p.classes.find((c) => c.type === '项目');
  assert.equal(project.folder, '工作');
  assert.deepEqual(project.patterns, ['产品/*/README.md', '内容创作/*/README.md', '客户与项目/*/README.md']);
  assert.equal(p.classes.find((c) => c.type === '客户').folder, '工作/客户');
  assert.equal(objects(root, p).filter((o) => o.rel.startsWith('工作/客户/')).length, 2);
});

// 只记录和展示、不管状态的类（2026-12-09）：登记“状态字段”写“不用”
const life = (r) => {
  put(r, '财务与资产/收支与账单/2026-12.md', '# 12月账单\n\n房租 8000\n');
  put(r, '个人与家庭/健康/体检.md', '# 体检记录\n');
  put(r, '个人与家庭/家庭事务/装修.md', '# 装修\n');
  put(r, '知识与研究/我的观点/定价.md', '# 关于定价\n');
  put(r, '知识与研究/阅读笔记/原则.md', '# 读《原则》\n');
  put(r, '规范/信息通道.md', '# 信息通道\n');
  put(r, 'data/资料盘点.md', '# 资料盘点\n');
  put(r, '归档/已结束事项/旧官网改版/README.md', '# 旧官网改版\n\n做完了。\n');
};

test('手册库里的 财务与资产、个人与家庭、知识与研究：登记成只记录的类，状态字段写“不用”；不问状态、不补开头字段；规范、data、归档不算', () => {
  const root = handbookWork(life); const p = plan(root);
  assert.deepEqual(p.classes.map((c) => c.type).sort(), ['个人与家庭', '知识与研究', '财务与资产', '项目'].sort());
  const rec = p.classes.find((c) => c.type === '个人与家庭');
  assert.equal(rec.statusField, '不用');
  assert.equal(rec.folder, '个人与家庭');
  assert.deepEqual(listObjects(root, rec).map((o) => o.name).sort(), ['体检', '装修']);
  assert.equal((rec.fills || []).length, 0, '不补状态');
  const text = first(p);
  assert.match(text, /- (?:(?:财务与资产|个人与家庭|知识与研究)、?){3} 我当成只记录的：不用状态/);
  assert.doesNotMatch(text, /体检\.md → /, '整理建议不劝只记录的类改成一个一个文件夹');
  assert.doesNotMatch(text, /体检（|定价（|2026-12（/, '只记录的类不问算哪个阶段');
  const before = readFileSync(join(root, '个人与家庭/健康/体检.md'), 'utf8');
  apply(p, { backupRoot: temp() });
  assert.equal(readFileSync(join(root, '个人与家庭/健康/体检.md'), 'utf8'), before, '原文件一个字不动');
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.equal(m.classes.find((c) => c.type === '知识与研究').statusField, '不用');
  assert.deepEqual(objects(root, m).filter((o) => o.rel.startsWith('知识与研究/')).map((o) => o.name).sort(), ['原则', '定价']);
  const checked = checkKnowledgeBase(root);
  assert.deepEqual(checked.errors, []);
  assert.ok(!checked.warnings.some((w) => /知识与研究|个人与家庭|财务与资产/.test(w) && /状态/.test(w)), '体检不催这几类写状态');
});

test('项目也可以不用状态：草案里把项目的状态字段写成“不用”，就不再问阶段、不往开头补状态；登记往返还是“不用”', () => {
  const root = handbookWork(); const draft = scan(root);
  assert.match(first(finalize(draft)), /拿不准算哪个阶段[\s\S]*不用状态/, '问阶段时说清可以不用状态');
  draft.classes = draft.classes.map((c) => c.type === '项目' ? { ...c, statusField: '不用' } : c);
  const p = finalize(draft);
  assert.doesNotMatch(first(p), /拿不准算哪个阶段/);
  assert.match(first(p), /项目.*不用状态/);
  apply(p, { backupRoot: temp() });
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.equal(m.classes[0].statusField, '不用');
  assert.equal(objects(root, m).length, 5);
  assert.doesNotMatch(readFileSync(join(root, '工作/产品/工作台二期/README.md'), 'utf8'), /^状态:/m);
});

test('命令行 --no-status 给点名的类写“不用”；点了没登记的类报错', () => {
  const root = handbookWork();
  const run = (...args) => spawnSync(process.execPath, [join(here, '..', 'upgrade.mjs'), root, ...args], { encoding: 'utf8' });
  const out = run('--no-status', '项目').stdout;
  assert.doesNotMatch(out.split('—— 下面')[0], /拿不准算哪个阶段/);
  assert.match(run('--no-status', '学员').stdout, /学员.*不是/);
});

test('清单列出没认进任何一类的最外层文件夹，各说原因和怎么办（给“搭好后体检”引用）', () => {
  const root = handbookWork((r) => {
    life(r);
    put(r, '灵感碎片/a.txt', '不是笔记');
    put(r, '个人与家庭/家庭事务/预约检修.md', '# 预约检修\n\n## 现状\n等师傅上门。\n\n## 下一步\n- 周六确认\n');
    mkdirSync(join(r, '空文件夹'));
  });
  const p = plan(root);
  const by = Object.fromEntries(p.unclaimed.map((u) => [u.folder, u.why]));
  assert.deepEqual(Object.keys(by).sort(), ['data', '归档', '灵感碎片', '空文件夹', '规范'].sort(), '全局是位置、工作和三块记录是类，不列；个人与家庭里有事项，也不列');
  assert.match(by['规范'], /规矩/);
  assert.match(by['归档'], /归档/);
  assert.match(by['空文件夹'], /空的/);
  assert.match(by['灵感碎片'], /没有 \.md/);
  const text = report(p, { full: true, accept: new Set(['all']) });
  assert.match(text, /没认进任何一类的最外层文件夹：/);
  assert.match(text, /- 规范：.*规矩/);
  // 都认进去了就不出这一段
  const clean = handbookWork();
  assert.deepEqual(plan(clean).unclaimed, []);
  assert.doesNotMatch(first(plan(clean)), /没认进任何一类/);
});
