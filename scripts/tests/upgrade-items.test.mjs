import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, existsSync, symlinkSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { scan, finalize, apply, report } from '../upgrade.mjs';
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

test('都按你说的办通过真实 CLI 执行，目录集合不变；预览、登记、AGENTS 都不冒充已建', () => {
  const root = fixture('事项文件夹写法'), before = directories(root);
  const p = plan(root);
  const preview = report(p, { full: true, accept: new Set(['all']) });
  assert.match(preview, /这句话不包含新建空文件夹/);
  const r = spawnSync(process.execPath, [join(here, '../upgrade.mjs'), root, '--write', '--accept', 'all', '--backup-root', temp()], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(directories(root), before);
  const m = readMapping(root);
  assert.equal(m.positions.报告.from, '默认');
  assert.equal(m.positions.收件箱.from, '默认');
  assert.doesNotMatch(readFileSync(join(root, 'AGENTS.md'), 'utf8'), /报告在|收件箱在/);
});

test('all 加单独点名只建选定位置；新根导航不链接未建的空目录', () => {
  const root = fixture('事项最小骨架'); rmSync(join(root, 'README.md'));
  apply(plan(root), { accept: new Set(['all', '建-报告']), backupRoot: temp() });
  assert.ok(existsSync(join(root, '日志与报告/README.md')));
  assert.ok(!existsSync(join(root, '收件箱')));
  assert.equal(readMapping(root).positions.报告.from, '登记');
  assert.doesNotMatch(readFileSync(join(root, 'README.md'), 'utf8'), /\[关于我\]|\[原件\]/);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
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
  const { checkKb, objectFiles } = await import(workbenchCheck);
  for (const [fixtureName, count] of [['事项文件夹写法', 4], ['事项最小骨架', 2]]) {
    const root = fixture(fixtureName); apply(plan(root), { accept: new Set(['all']), backupRoot: temp() });
    const c = readMapping(root).classes[0];
    assert.equal(objectFiles(root, c.folder, c.patterns, c.type).length, count);
    const focus = checkKb(root).pages.find((p) => p.id === 'focus');
    assert.equal(focus.status, '能用');
    assert.equal(focus.classes.find((c) => c.name === '项目').count, count);
  }
});
