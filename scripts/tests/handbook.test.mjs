import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInitNew, HOWS } from "../init-new.mjs";
import { readMapping, listObjects, head, sectionTable } from "../mapping.mjs";
import { checkKnowledgeBase } from "../check.mjs";
import { findKb, checkWrite } from "../find_kb.mjs";
import { scan, finalize } from "../upgrade.mjs";
import { newItem } from "../new-item.mjs";

for (const how of Object.keys(HOWS)) test(`手册建库 · ${how} · 直接读写与重复补缺`, t => {
  const root = mkdtempSync(join(tmpdir(), "handbook-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  runInitNew(root, { how, focus: "客户", date: "2026-12-02" });
  const text = readFileSync(join(root, "AGENTS.md"), "utf8");
  assert.deepEqual(sectionTable(text, "建库信息").rows.slice(0, 2), [["格式", "老板知识库/4"], ["建库方式", HOWS[how]]]);
  assert.doesNotMatch(text, /\n---\r?\n|^# 知识库登记$/m);
  assert.deepEqual(readdirSync(root).sort(), ["工作","全局","助理","规范","客户","data","index.md","README.md","CLAUDE.md","AGENTS.md"].sort());
  assert.equal(finalize(scan(root)).profileChanges, false, "预留助理目录不会触发重写登记");
  const map = readMapping(root);
  assert.deepEqual(Object.values(map.positions).map(p => p.path), ["全局", "全局/USER.md", "助理", "全局/报告", "data/原始资料", "全局/收件箱", "全局/往来记录"]);
  assert.equal(existsSync(join(root, "data/原始资料/采访记录/2026-12-02-建库采访.md")), how === "采访");
  assert.deepEqual(checkKnowledgeBase(root).warnings, []);
  for (const [type, name, expected] of [["项目","试吃","工作/产品/试吃/README.md"], ["客户","山野小铺","客户/山野小铺/README.md"]]) {
    const options = { type, name, domain: type === "项目" ? "产品" : undefined, source: "虚构采访" };
    assert.equal(newItem(root, options), expected);
    assert.ok(existsSync(join(root, expected, "..", "output")));
    assert.throws(() => newItem(root, options), /已有同名/);
    assert.deepEqual(Object.keys(head(readFileSync(join(root, expected), "utf8"))), ["类型","名称","状态","更新","确认","隐私","来源"]);
    const cls = map.classes.find(c => c.type === type);
    assert.deepEqual(listObjects(root, cls).map(o => o.rel), [expected]);
    const found = findKb({ kb: root, cwd: root }, {});
    assert.equal(found.mapping.classes.find(c => c.type === type).count, 1);
    for (const file of ["动态.md","output/提纲.md"]) assert.equal(checkWrite(found, join(root, expected, "..", file)).ok, true);
  }
  assert.deepEqual(checkKnowledgeBase(root).stats.types, { 项目: 1, 客户: 1 });
  writeFileSync(join(root, "全局/关于我.md"), "自己的原文\n");
  rmSync(join(root, "全局/目标和责任.md"));
  assert.deepEqual(runInitNew(root, {how}).created, ["全局/目标和责任.md"]);
  assert.equal(readFileSync(join(root, "全局/关于我.md"), "utf8"), "自己的原文\n");
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), text);
});

test("缺省只登记项目，客户和其他领域有就建", t => {
  const root = mkdtempSync(join(tmpdir(), "handbook-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  runInitNew(root);
  for (const path of ["客户","财务与资产","个人与家庭","知识与研究"]) assert.equal(existsSync(join(root,path)),false);
  assert.deepEqual(readMapping(root).classes.map(c => c.type), ["项目"]);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
});

test("新结构的待确认统一在 全局/待确认.md：库外可以追加，旧位置不认", t => {
  const root = mkdtempSync(join(tmpdir(), "handbook-pending-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  runInitNew(root, { how: "空", date: "2026-12-05" });
  assert.ok(existsSync(join(root, "全局/待确认.md")), "建库时已建好");
  const found = findKb({ kb: root, cwd: root }, {});
  const ok = checkWrite(found, join(root, "全局/待确认.md"));
  assert.equal(ok.ok, true, ok.why);
  assert.match(ok.why, /待确认/);
  assert.equal(checkWrite(found, join(root, "全局/报告/待确认的发现.md")).ok, false);
  assert.equal(checkWrite(found, join(root, "全局/往来记录/客户-远山科技.md")).ok, false, "没登记客户这一类，不新建往来");
});

test("AGENTS.md 行数只数登记段以外：多登记几类、加工作台段不报，段外自己写太长才提醒", t => {
  const root = mkdtempSync(join(tmpdir(), "handbook-lines-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  runInitNew(root, { how: "梳理", focus: "客户,产品,学员|学员|在读=进行中；结业=已结束,伙伴", date: "2026-12-05" });
  const file = join(root, "AGENTS.md");
  const generated = readFileSync(file, "utf8");
  assert.ok(generated.split("\n").length > 100, "登记段本身就超过 100 行");
  const workbench = "<!-- 工作台 开始 -->\n## 工作台\n- 打开工作台：说“打开工作台”\n- 待办以工作台为准\n<!-- 工作台 结束 -->\n";
  writeFileSync(file, generated + "\n" + workbench);
  assert.deepEqual(checkKnowledgeBase(root).warnings.filter(w => /AGENTS\.md/.test(w)), []);
  writeFileSync(file, generated + "\n" + workbench + "## 我加的规矩\n" + "- 一条自己写的规矩\n".repeat(100));
  assert.ok(checkKnowledgeBase(root).warnings.some(w => /登记段以外有 \d+ 行内容/.test(w)));
});

// 外测 P2：new-item.mjs 带 --help 或 --dry-run 抛 Node 英文的 parseArgs 原始错。改成中文用法；--dry-run 只说会建什么
test("建事项命令：--help 给中文用法；--dry-run 只预览不建；不认识的参数用中文说", async t => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const script = fileURLToPath(new URL("../new-item.mjs", import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
  const help = run("--help");
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /用法：/);
  assert.match(help.stdout, /--dry-run/);
  assert.doesNotMatch(help.stdout + help.stderr, /ERR_PARSE_ARGS|Unknown option/);
  const root = mkdtempSync(join(tmpdir(), "handbook-new-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  runInitNew(root, { how: "空", focus: "客户", date: "2026-12-02" });
  const before = readdirSync(join(root, "客户"));
  const dry = run(root, "--type", "客户", "--name", "云栖民宿", "--source", "哆啦口述", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /预演/);
  assert.match(dry.stdout, /客户\/云栖民宿\/README\.md/);
  assert.deepEqual(readdirSync(join(root, "客户")), before, "预演不建文件");
  const bad = run(root, "--type", "客户", "--name", "云栖民宿", "--source", "哆啦口述", "--force");
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /看不懂这个参数：--force/);
  assert.match(bad.stderr, /用法：/);
  assert.doesNotMatch(bad.stderr, /ERR_PARSE_ARGS|Unknown option/);
  const ok = run(root, "--type", "客户", "--name", "云栖民宿", "--source", "哆啦口述");
  assert.equal(ok.status, 0, ok.stderr);
  assert.ok(existsSync(join(root, "客户/云栖民宿/README.md")));
});
