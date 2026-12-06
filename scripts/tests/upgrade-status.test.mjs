import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { scan, finalize, report, apply } from '../upgrade.mjs';
import { head, readMapping, objectStatus, toPhase } from '../mapping.mjs';

const cases = [
  ['客户', '远山科技', '方案中', '进行中'],
  ['项目', '店面续租', '在谈', '进行中'],
  ['项目', '差评和退款怎么处理', '等回复', null],
  ['项目', '年货坚果礼盒上新', '筹备中', null],
  ['项目', '跟进反馈', '等反馈', null],
  ['项目', '旧事项', '搁着', '已结束'],
  ['项目', '交付事项', '已交付', null],
  ['客户', '持续合作', '合作中', '进行中'],
];
const temp = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'kb-upgrade-status-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
};
const pathOf = (type, name) => `${type}/${name}/README.md`;
function add(root, type, name, label) {
  const text = `# ${name}\n\n## 当前情况\n状态：${label}\n截至 2026-12-01\n\n## 下一步\n等老板安排。\n`;
  const path = join(root, pathOf(type, name));
  mkdirSync(join(root, type, name), { recursive: true });
  writeFileSync(path, text);
  return text;
}
const fillOf = (p, name) => p.classes.flatMap((c) => c.fills || []).find((f) => f.name === name);
const firstScreen = (p) => report(p).split('—— 下面是明细')[0];
const write = (p, t) => apply(p, { accept: new Set(['all']), map: false, backupRoot: temp(t) });

for (const [type, name, label, phase] of cases) test(`正文状态不猜：${type}“${label}”${phase ? `算${phase}` : '等本人定'}`, (t) => {
  const root = temp(t), original = add(root, type, name, label);
  const p = finalize(scan(root)), f = fillOf(p, name), text = firstScreen(p);
  assert.equal(toPhase(type, label), phase, '预填和统一读取规则一致');
  assert.equal(f.value, phase ? label : '');
  assert.equal(f.fields.状态, phase ? label : '', 'JSON 草案也不能暗藏猜的值');
  if (!phase) {
    assert.equal(f.from, '拿不准');
    assert.match(text, /另有 1 处拿不准/);
    assert.match(text, /这几份等你定了再写/);
    assert.ok(text.slice(text.indexOf('要你定的：')).includes(label));
    assert.ok(!p.classes.find((c) => c.type === type).statusMap[label]);
  } else assert.ok(text.includes(`“${label}” → ${phase}`));
  write(p, t);
  const after = readFileSync(join(root, pathOf(type, name)), 'utf8');
  if (!phase) assert.equal(after, original, '都按你说的办仍不补这份的任何字段');
  else {
    assert.equal(head(after).状态, label);
    assert.ok(after.endsWith(original), '正文原样保留');
    const cls = readMapping(root).classes.find((c) => c.type === type);
    assert.equal(objectStatus(head(after), cls).status, phase);
  }
});

test('多个未知叫法放在同一个问题，逐份计数，结论前句和我是这样认的保持原样', (t) => {
  const root = temp(t);
  cases.forEach(([type, name, label]) => add(root, type, name, label));
  const p = finalize(scan(root)), screen = firstScreen(p);
  assert.match(screen, /^结论：共认出 6 件事：6 个项目；另有 2 家客户。不用搬、不用改名，原地登记，确认后补齐对象开头的标准字段，再接工作台。/);
  assert.match(screen, /我是这样认的：\n- 项目 6 件：[\s\S]*\n- 客户 2 家：/);
  assert.match(screen, /另有 4 处拿不准/);
  const questions = screen.slice(screen.indexOf('要你定的：')).split('\n').filter((l) => /^\d+\. /.test(l));
  const pending = questions.filter((q) => /等回复|筹备中|等反馈|已交付/.test(q));
  assert.equal(pending.length, 1);
  for (const label of ['等回复', '筹备中', '等反馈', '已交付']) assert.ok(pending[0].includes(label));
  assert.match(pending[0], /各算未开始、进行中还是已结束？这几份等你定了再写/);
});

test('先只接受已知项，再用 CLI 回答：记住状态对照，新添的同叫法不再问', (t) => {
  const root = temp(t), name = '退款处理';
  const original = add(root, '项目', name, '等回复');
  write(finalize(scan(root)), t);
  assert.equal(readFileSync(join(root, pathOf('项目', name)), 'utf8'), original);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('../upgrade.mjs', import.meta.url)), root,
    '--write', '--accept', 'all', '--registration-only', '--set', `${name}=进行中`, '--backup-root', temp(t)], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const cls = readMapping(root).classes.find((c) => c.type === '项目');
  assert.equal(cls.statusMap.等回复, '进行中');
  const after = readFileSync(join(root, pathOf('项目', name)), 'utf8');
  assert.equal(head(after).状态, '等回复');
  assert.ok(after.endsWith(original));
  add(root, '项目', '新退款', '等回复');
  const p = finalize(scan(root));
  assert.equal(fillOf(p, '新退款').value, '等回复');
  assert.doesNotMatch(firstScreen(p), /拿不准算哪个阶段|另有 \d+ 处拿不准/);
  write(p, t);
  assert.equal(readMapping(root).classes.find((c) => c.type === '项目').statusMap.等回复, '进行中');
});

test('同类多个文件用同一个未知叫法，答一份就都按登记；不同类仍分别问', (t) => {
  const root = temp(t);
  add(root, '项目', '甲', '等反馈'); add(root, '项目', '乙', '等反馈'); add(root, '客户', '丙', '等反馈');
  const p = finalize({ ...scan(root), sets: { 甲: '进行中' } });
  assert.equal(fillOf(p, '甲').value, '等反馈');
  assert.equal(fillOf(p, '乙').value, '等反馈');
  assert.equal(fillOf(p, '丙').value, '');
  assert.match(firstScreen(p), /另有 1 处拿不准/);
  write(p, t);
  assert.equal(readMapping(root).classes.find((c) => c.type === '项目').statusMap.等反馈, '进行中');
});

test('同一个叫法回答互相冲突或回答仍认不出，整次拒绝且不写库', (t) => {
  const root = temp(t), a = add(root, '项目', '甲', '等反馈'), b = add(root, '项目', '乙', '等反馈');
  assert.throws(() => finalize({ ...scan(root), sets: { 甲: '进行中', 乙: '已结束' } }), /两个不同阶段/);
  assert.throws(() => finalize({ ...scan(root), sets: { 甲: '随便吧' } }), /回答.*不认识/);
  assert.equal(readFileSync(join(root, pathOf('项目', '甲')), 'utf8'), a);
  assert.equal(readFileSync(join(root, pathOf('项目', '乙')), 'utf8'), b);
});

test('已有明确登记优先于默认规则，JSON 草案往返也不替未知叫法做决定', (t) => {
  const root = temp(t);
  add(root, '项目', '甲', '在谈'); add(root, '项目', '乙', '筹备中');
  const draft = scan(root);
  draft.classes.find((c) => c.type === '项目').statusMap.在谈 = '未开始';
  const p = finalize(draft), roundtrip = finalize(JSON.parse(JSON.stringify(p)));
  assert.match(firstScreen(roundtrip), /“在谈” → 未开始/);
  assert.equal(fillOf(roundtrip, '乙').value, '');
  assert.equal(fillOf(roundtrip, '乙').fields.状态, '');
  write(roundtrip, t);
  assert.equal(readMapping(root).classes.find((c) => c.type === '项目').statusMap.在谈, '未开始');
});

test('唯一明确的正文状态不走词根猜测，也不从历史或下一步中认状态', (t) => {
  const root = temp(t);
  for (const label of ['待交付', '已交付', '合作待定', '筹备中', '等回复', 'constructor']) add(root, '项目', label, label);
  add(root, '项目', '冲突', '等回复\n状态：等反馈');
  const rel = pathOf('项目', '只在下一步');
  mkdirSync(join(root, '项目', '只在下一步'), { recursive: true });
  writeFileSync(join(root, rel), '# 只在下一步\n## 当前情况\n还要核对。\n## 下一步\n状态：进行中\n');
  const p = finalize(scan(root));
  assert.equal(p.classes.find((c) => c.type === '项目').fills.length, 8);
  assert.ok(p.classes.find((c) => c.type === '项目').fills.every((f) => !f.value));
  assert.match(firstScreen(p), /另有 8 处拿不准/);
});
