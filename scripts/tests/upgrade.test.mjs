// 运行：node --test scripts/tests/upgrade.test.mjs
// 对照表（mapping.mjs）和升级检查（upgrade.mjs）。三份假数据在 fixtures/：升级-旧结构、升级-新结构、升级-自定义。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  readMapping, listObjects, matchFiles, objectName, objectStatus, parseStatusMap, parsePatterns, sectionTable, classOf, writable, logFileFor,
  POSITION_KEYS, DEFAULT_POSITIONS, LOG_KEY, FOCUS_HEAD, TYPE_LIBRARY, DATED_HEADINGS, NO_STATUS, UNSORTED,
} from "../mapping.mjs";
import { scan, finalize, report, apply, profileSections, agentsBlock, upsertAgents, upsertSections, nextWords, MAP_START, MAP_END, TRIGGER } from "../upgrade.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
const FIX = (name) => join(HERE, "fixtures", `升级-${name}`);
/** 假数据的副本：要写的测试都在副本上做 */
const copy = (name) => { const d = join(mkdtempSync(join(tmpdir(), "boss-kb-up-")), name); cpSync(FIX(name), d, { recursive: true }); return d; };
const read = (root, p) => readFileSync(join(root, p), "utf8");
const write = (root, p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
const backupRoot = () => mkdtempSync(join(tmpdir(), "boss-kb-bak-"));
const plan = (root) => finalize(scan(root));
const cls = (p, type) => p.classes.find((c) => c.type === type);
const pos = (p, key) => p.positions.find((x) => x.key === key);
/** 知识库里所有文件的指纹（看哪些被动过） */
function hashes(root) {
  const out = {};
  const walk = (rel) => { for (const n of readdirSync(join(root, rel))) { const r = rel ? `${rel}/${n}` : n; if (statSync(join(root, r)).isDirectory()) walk(r); else out[r] = createHash("sha256").update(readFileSync(join(root, r))).digest("hex"); } };
  walk("");
  return out;
}
const cli = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "upgrade.mjs"), ...args], { encoding: "utf8", env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), "boss-kb-home-")), USERPROFILE: "" } });

// ---------- 对照表怎么读 ----------

test("对照表：表头和约定第 9 节一字不差；位置是七个名字", () => {
  assert.deepEqual(FOCUS_HEAD, ["类型", "文件夹", "确认", "文件怎么认", "名称取自", "状态字段", "状态对照"]);
  assert.deepEqual(POSITION_KEYS, ["关于我", "你是谁这一页", "助理", "报告", "原件", "收件箱", "往来记录（写不进原文件时放这）"]);
  assert.equal(DEFAULT_POSITIONS[LOG_KEY], "90-日志与报告/往来记录");
  assert.deepEqual(TYPE_LIBRARY.项目, ["进行中", "搁着", "已结束"]);
  assert.deepEqual(TYPE_LIBRARY.客户, ["在谈", "合作中", "沉默"]);
});

test("对照表：状态对照和文件怎么认的写法（中英文分号都认）", () => {
  assert.deepEqual(parseStatusMap("active=进行中；waiting=搁着; completed=已结束"), { active: "进行中", waiting: "搁着", completed: "已结束" });
  assert.deepEqual(parseStatusMap(""), {});
  assert.deepEqual(parsePatterns("*.md；*/*.md"), ["*.md", "*/*.md"]);
});

test("对照表：没有档案的文件夹按默认位置，没有任何一类", () => {
  const m = readMapping(FIX("自定义"));
  assert.equal(m.profile, null);
  assert.equal(m.listed, false);
  assert.equal(m.positions.关于我.path, "01-关于我");
  assert.equal(m.positions.关于我.from, "默认");
  assert.deepEqual(m.classes, []);
});

test("对照表：新结构只有三列的“我关注的”表照样认，后四列按默认", () => {
  const m = readMapping(FIX("新结构"));
  assert.equal(m.profile.path, "知识库档案.md");
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, c.confirm, c.custom]), [["项目", "02-项目", "已确认", false], ["客户", "10-客户", "已确认", false]]);
  const objs = listObjects(FIX("新结构"), m.classes[0]);
  assert.deepEqual(objs.map((o) => [o.name, o.status]), [["书稿第三章", "搁着"], ["春季训练营", "进行中"]]);
});

test("对照表：旧结构没有“我关注的”表，按目录对应推出项目和客户，标待确认；客户在分组文件夹里也找得到", () => {
  const root = FIX("旧结构");
  const m = readMapping(root);
  assert.equal(m.profile.path, "01-AI协作/建库档案.md");
  assert.equal(m.old, true);
  assert.equal(m.positions.关于我.path, "02-关于我");
  assert.equal(m.positions.报告.path, "90-持续生长");
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, c.confirm, c.derived]), [["项目", "06-项目", "待确认", true], ["客户", "04-客户", "待确认", true]]);
  const projects = listObjects(root, m.classes[0]);
  assert.deepEqual(projects.map((o) => `${o.name}:${o.status}`), ["年底企业团购:进行中", "新包装打样:搁着", "春茶预售:已结束"], "近期要事（类型: 待办）不算项目");
  const clients = listObjects(root, m.classes[1]);
  assert.deepEqual(clients.map((o) => `${o.name}:${o.raw}:${o.status}`).sort(), ["云杉物流:报价中:在谈", "周阿姨:流失:沉默", "松果设计:交付中:合作中"]);
});

test("对照表：就地建图的旧结构，客户和项目按“目录对应”登记的实际文件夹", () => {
  const root = copy("旧结构");
  write(root, "01-AI协作/建库档案.md", `${read(root, "01-AI协作/建库档案.md")}\n## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n| 04-客户 | 客户资料 | 原有 |\n| 原有·不读 | 日记 | 不读 |\n`);
  const m = readMapping(root);
  assert.equal(m.classes.find((c) => c.type === "客户").folder, "客户资料");
  assert.equal(m.classes.find((c) => c.type === "项目").folder, "06-项目");
});

test("对照表：表头改了、类型不在类型库里、文件夹指到外面、状态对到没有的状态，都说出来而且不采用", () => {
  const root = copy("新结构");
  write(root, "知识库档案.md", "## 位置\n\n| 是什么 | 在哪 |\n|---|---|\n| 关于我 | ../外面 |\n| 仓库 | 01-关于我 |\n\n## 我关注的\n\n| 类型 | 文件夹 | 确认 | 文件怎么认 | 名称取自 | 状态字段 | 状态对照 |\n|---|---|---|---|---|---|---|\n| 员工 | 03-员工 | 已确认 |  |  |  |  |\n| 项目 | /etc | 已确认 |  |  |  |  |\n| 客户 | 10-客户 | 已确认 |  |  | stage | a=成交 |\n");
  const m = readMapping(root);
  assert.equal(m.positions.关于我.path, "01-关于我", "指到外面的不采用，回到默认");
  assert.deepEqual(m.classes.map((c) => c.type), ["客户"]);
  assert.equal(m.problems.length, 5);
  assert.ok(m.problems.some((p) => p.includes("员工") && p.includes("类型库")));
  assert.ok(m.problems.some((p) => p.includes("a=成交")));
  write(root, "知识库档案.md", "## 我关注的\n\n| 类别 | 文件夹 | 确认 |\n|---|---|---|\n| 项目 | 02-项目 | 已确认 |\n");
  const bad = readMapping(root);
  assert.deepEqual(bad.classes, []);
  assert.ok(bad.problems[0].includes("表头要一字不改"));
});

test("对照表：根目录的档案和旧结构的档案都在时，以根目录那份为准", () => {
  const root = copy("旧结构");
  write(root, "知识库档案.md", "## 我关注的\n\n| 类型 | 文件夹 | 确认 |\n|---|---|---|\n| 项目 | 06-项目 | 已确认 |\n");
  const m = readMapping(root);
  assert.equal(m.profile.path, "知识库档案.md");
  assert.deepEqual(m.classes.map((c) => c.type), ["项目"]);
});

test("对照表：名称怎么取——上一级文件夹名、去掉前缀、去掉日期前缀、README 取文件夹名", () => {
  const c = (extra) => ({ type: "项目", nameFrom: "", names: {}, ...extra });
  assert.equal(objectName("30/客户项目/2026-03-10-茶礼小程序/项目总览.md", null, c({ nameFrom: "上一级文件夹名", names: { stripDate: true } })), "茶礼小程序");
  assert.equal(objectName("30/客户项目/2026-03-10-茶礼小程序/项目总览.md", null, c({ nameFrom: "上一级文件夹名" })), "2026-03-10-茶礼小程序");
  assert.equal(objectName("库/客户-云杉物流.md", null, c({ nameFrom: "文件名去掉“客户-”" })), "云杉物流");
  assert.equal(objectName("02-项目/书稿/README.md", {}, c()), "书稿");
  assert.equal(objectName("02-项目/a.md", { 名称: "春季训练营" }, c()), "春季训练营");
  assert.equal(objectName("02-项目/没写名称.md", {}, c()), "没写名称");
});

test("对照表：状态——自己的值按对照来，对不上的归未归类，没有这个字段的是没标", () => {
  const c = { type: "项目", statusField: "status", statusMap: { active: "进行中" } };
  assert.deepEqual(objectStatus({ status: "active" }, c), { raw: "active", status: "进行中" });
  assert.deepEqual(objectStatus({ status: "on_ice" }, c), { raw: "on_ice", status: UNSORTED });
  assert.deepEqual(objectStatus({ 状态: "进行中" }, c), { raw: null, status: NO_STATUS });
  assert.deepEqual(objectStatus(null, c), { raw: null, status: NO_STATUS });
  assert.deepEqual(objectStatus({ 状态: "搁着" }, { type: "项目", statusField: "状态", statusMap: {} }), { raw: "搁着", status: "搁着" });
});

test("对照表：文件怎么认——* 一段一层；README 和索引只有写死文件名时才算", () => {
  const root = FIX("自定义");
  assert.equal(matchFiles(root, "30-项目实验室", ["*/*/项目总览.md"]).length, 4);
  assert.deepEqual(matchFiles(root, "20-商业资产库/7-商机与项目推进库", ["客户-*.md"]).map((r) => r.split("/").pop()), ["客户-云杉物流.md", "客户-松果设计.md", "客户-远山茶业.md"]);
  assert.equal(listObjects(FIX("新结构"), { type: "项目", folder: "02-项目", patterns: [], statusMap: {} }).length, 2, "<名称>/README.md 算一个");
  assert.equal(listObjects(FIX("旧结构"), { type: "客户", folder: "04-客户", patterns: ["*.md", "*/*.md"], statusField: "阶段", statusMap: {} }).length, 3, "各层的 README 不算客户");
});

// ---------- 升级检查：只读的那一步 ----------

test("升级检查：只读——三份假数据跑完清单，一个文件都没动", () => {
  for (const name of ["旧结构", "新结构", "自定义"]) {
    const root = copy(name);
    const before = hashes(root);
    const r = cli(root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /没有通读，也没有改任何东西/);
    assert.deepEqual(hashes(root), before, name);
  }
});

test("升级检查：对老板说的话里没有 Markdown、frontmatter、schema 这类词", () => {
  for (const name of ["旧结构", "新结构", "自定义"]) {
    const p = plan(FIX(name));
    const said = `${report(p)}\n${nextWords(p)}\n${p.items.map((i) => i.say).join("\n")}`;
    assert.doesNotMatch(said, /markdown|frontmatter|schema|yaml|元信息|字段名|glob/i, name);
  }
});

test("升级检查：旧结构不用问就出对照——位置、项目和客户、状态对照、叫法都填好，标待确认", () => {
  const p = plan(FIX("旧结构"));
  assert.equal(p.kind, "旧结构");
  assert.equal(p.profileTarget, "01-AI协作/建库档案.md");
  assert.equal(pos(p, "关于我").path, "02-关于我");
  assert.equal(pos(p, "你是谁这一页").path, "02-关于我/基本情况.md");
  assert.equal(pos(p, "收件箱").path, "00-收件箱");
  assert.equal(pos(p, LOG_KEY).path, "90-持续生长/往来记录");
  const c = cls(p, "客户");
  assert.equal(c.statusField, "阶段");
  assert.equal(c.statusMap.报价中, "在谈");
  assert.equal(c.confirm, "待确认");
  assert.deepEqual(c.by, { 在谈: 1, 合作中: 1, 沉默: 1 });
  assert.deepEqual(cls(p, "项目").by, { 进行中: 1, 搁着: 1, 已结束: 1 });
  assert.equal(cls(p, "项目").names.sections.现在, "当前状态");
  assert.deepEqual(c.unmapped, []);
  assert.deepEqual(p.items.map((i) => i.id), ["建-助理"], "只有助理是真没有，别的不用问");
  const text = report(p);
  assert.doesNotMatch(text, /状态里这几个值我对不上/);
});

test("升级检查：旧结构里老板自己起的阶段名，常见的提一个对照，认不出的列出来问", () => {
  const root = copy("旧结构");
  write(root, "04-客户/企业客户/云杉物流.md", read(root, "04-客户/企业客户/云杉物流.md").replace("阶段: 报价中", "阶段: 意向客户"));
  write(root, "04-客户/企业客户/松果设计.md", read(root, "04-客户/企业客户/松果设计.md").replace("阶段: 交付中", "阶段: 甲类"));
  const c = cls(plan(root), "客户");
  assert.equal(c.statusMap.意向客户, "在谈");
  assert.deepEqual(c.unmapped, ["甲类"]);
});

test("升级检查：新结构本来就对得上，没有要补要建的，只把登记补全", () => {
  const p = plan(FIX("新结构"));
  assert.equal(p.kind, "个人助理版");
  assert.deepEqual(p.items, []);
  assert.ok(p.positions.every((x) => ["对得上", "用到时再建"].includes(x.state)));
  const secs = profileSections(p);
  assert.match(secs["我关注的"], /\| 项目 \| 02-项目 \| 已确认 \|  \|  \|  \|  \|/);
  assert.deepEqual(Object.keys(secs), ["位置", "我关注的"], "默认写法不用写叫法");
});

test("升级检查：自定义结构——项目在 <类型>/<日期-项目名>/项目总览.md，英文字段和自己的小标题都认出来", () => {
  const p = plan(FIX("自定义"));
  assert.equal(p.kind, "自己的结构");
  assert.equal(p.profileTarget, "知识库档案.md");
  const c = cls(p, "项目");
  assert.equal(c.folder, "30-项目实验室");
  assert.deepEqual(c.patterns, ["*/*/项目总览.md"]);
  assert.equal(c.nameFrom, "上一级文件夹名");
  assert.equal(c.statusField, "status");
  assert.deepEqual(c.statusMap, { active: "进行中", waiting: "搁着", completed: "已结束" });
  assert.deepEqual(c.unmapped, ["on_ice"]);
  assert.deepEqual(c.names.sections, { 现在: "当前状态", 下一步: "下一步", 往来记录: "关键进展 / 过程日志", 来源: "来源与证据" });
  assert.deepEqual(c.names.fields, { 更新: ["last_reviewed"], 隐私: ["sensitivity"], 工作文件夹: ["external_folder_path", "repo_url"] });
  assert.equal(c.names.stripDate, true);
  assert.equal(c.count, 4);
  assert.deepEqual(c.by, { 进行中: 1, 搁着: 1, 已结束: 1, 未归类: 1 });
  assert.ok(c.examples[0].startsWith("茶礼小程序"), "名称去掉了日期前缀");
  assert.match(report(p), /on_ice/);
});

test("升级检查：自定义结构——客户是“客户-<名>.md”，状态在 opportunity_stage，往来是一串带日期的小标题", () => {
  const p = plan(FIX("自定义"));
  const c = cls(p, "客户");
  assert.equal(c.folder, "20-商业资产库/7-商机与项目推进库");
  assert.deepEqual(c.patterns, ["客户-*.md"]);
  assert.equal(c.nameFrom, "文件名去掉“客户-”");
  assert.equal(c.statusField, "opportunity_stage");
  assert.deepEqual(c.statusMap, { 成交交付: "合作中", 商务洽谈中: "在谈", 已流失: "沉默" });
  assert.equal(c.names.sections.往来记录, DATED_HEADINGS);
  assert.equal(c.names.sections.下一步, "下一步动作");
  assert.equal(c.count, 3, "商机总表不算客户");
  assert.equal(pos(p, "关于我").path, "10-自我说明书");
  assert.equal(pos(p, "关于我").state, "叫法不一样");
  assert.equal(pos(p, "收件箱").path, "00-临时方案草稿");
  assert.equal(pos(p, "原件").path, "99-附件库");
  assert.deepEqual(p.items.map((i) => [i.id, i.kind]), [["建-助理", "没有"], ["建-报告", "没有"], ["补总目录", "缺一块"]]);
});

test("升级检查：清单分三种，每种怎么处理都写明；没有的那几样说清对应工作台哪一页", () => {
  const text = report(plan(FIX("自定义")), { full: true });
  for (const h of ["二、有，叫法不一样（只登记，不改你的文件）", "三、有，但缺一块（提议补上，你同意哪项做哪项）", "四、完全没有（要不要现在建）", "你确认以后我才动手"]) assert.ok(text.includes(h), h);
  assert.match(text, /\[建-助理\].*助理页/);
  assert.match(text, /\[建-报告\].*报告页/);
  assert.match(text, /\[地图\].*原有内容一字不动/);
  assert.ok(text.includes("要加进 AGENTS.md 的全文：") && text.includes(MAP_START) && text.includes(MAP_END), "改之前给全文看");
});

test("升级检查：有文件但没写状态——提议补，逐份列出来；老板给了值的才加一行，别的一个字不动", () => {
  const root = copy("自定义");
  const rel = "30-项目实验室/课程项目/2026-10-08-线下大课/项目总览.md";
  write(root, rel, read(root, rel).replace("status: on_ice\n", ""));
  write(root, "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md", "# 没有开头\n\n正文。\n");
  const draft = scan(root);
  let p = finalize(draft);
  const item = p.items.find((i) => i.id === "补状态-项目");
  assert.match(item.say, /2 份没写状态/);
  assert.match(item.say, /status: <你说的状态>/);
  assert.deepEqual(cls(p, "项目").fills.map((f) => f.value), ["", ""]);
  // 老板只说了其中一份
  cls(draft, "项目").fills = [{ rel, value: "waiting" }];
  p = finalize(draft);
  const before = read(root, rel);
  apply(p, { accept: new Set(["补状态-项目"]), map: false, backupRoot: backupRoot() });
  assert.equal(read(root, rel), before.replace("last_reviewed", "last_reviewed").replace("\n---\n\n# ", "\nstatus: waiting\n---\n\n# "));
  assert.equal(read(root, "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md"), "# 没有开头\n\n正文。\n", "没给值的不动");
  cls(draft, "项目").fills = [{ rel: "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md", value: "乱写" }];
  assert.throws(() => apply(finalize(draft), { accept: new Set(["补状态-项目"]), map: false, backupRoot: backupRoot() }), /不认识/);
});

test("升级检查：同一类散在几处——按最多的登记，其余的列出来请老板选，不自己搬", () => {
  const root = copy("自定义");
  write(root, "50-老项目/甲/项目总览.md", "---\nstatus: completed\n---\n");
  write(root, "50-老项目/乙/项目总览.md", "---\nstatus: completed\n---\n");
  const before = hashes(root);
  const p = plan(root);
  const c = cls(p, "项目");
  assert.equal(c.folder, "30-项目实验室");
  assert.deepEqual(c.others.map((o) => [o.folder, o.count]), [["50-老项目", 2]]);
  assert.match(report(p), /项目散在几处.*50-老项目（2 个.*并过去（要搬文件，我会单独列清单、你逐项同意才搬）、另算一类，还是先不管/);
  assert.deepEqual(hashes(root), before);
});

test("升级检查：老板登记“不读”的文件夹不打开、不出现在清单里", () => {
  const root = copy("旧结构");
  write(root, "01-AI协作/建库档案.md", `${read(root, "01-AI协作/建库档案.md")}\n## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n| 原有·不读 | 私人项目 | 不读 |\n`);
  write(root, "私人项目/a.md", "---\n类型: 产品\n名称: 不能看\n---\n");
  write(root, "私人项目/b.md", "---\n类型: 产品\n名称: 也不能看\n---\n");
  const text = report(plan(root), { full: true });
  assert.doesNotMatch(text, /私人项目|不能看/);
});

// ---------- 升级检查：确认后动手 ----------

test("升级检查：自定义结构写入——新建档案、AGENTS.md 末尾加一段，原有的文件一个字没动", () => {
  const root = copy("自定义");
  const before = hashes(root);
  const agents = read(root, "AGENTS.md");
  const bak = backupRoot();
  const r = apply(plan(root), { backupRoot: bak });
  assert.deepEqual(r.todo.map((t) => t.path), ["知识库档案.md", "AGENTS.md"], "没点名的补和建都不做");
  const after = hashes(root);
  for (const [f, h] of Object.entries(before)) if (f !== "AGENTS.md") assert.equal(after[f], h, `${f} 被动了`);
  assert.deepEqual(Object.keys(after).filter((f) => !(f in before)), ["知识库档案.md"]);
  const now = read(root, "AGENTS.md");
  assert.ok(now.startsWith(agents), "原有内容一字不动，只在末尾加");
  assert.ok(now.includes("`30-项目实验室`") && now.includes("active 算进行中") && now.includes("往来记录记在哪"));
  assert.ok(now.includes("AI 只读不改") && now.includes("90-日志与报告/往来记录/<类型>-<名称>.md"));
  assert.equal(readFileSync(join(r.backupDir, "AGENTS.md"), "utf8"), agents, "改之前的那份在备份里");
  // 写下的登记，自己读得回来
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.equal(m.positions.关于我.path, "10-自我说明书");
  assert.equal(m.positions.关于我.from, "登记");
  const c = m.classes.find((x) => x.type === "项目");
  assert.deepEqual([c.folder, c.patterns, c.nameFrom, c.statusField], ["30-项目实验室", ["*/*/项目总览.md"], "上一级文件夹名", "status"]);
  assert.equal(c.names.sections.往来记录, "关键进展 / 过程日志");
  assert.deepEqual(c.names.fields.工作文件夹, ["external_folder_path", "repo_url"]);
  assert.deepEqual(listObjects(root, c).map((o) => `${o.name}:${o.status}`), ["茶礼小程序:进行中", "门店巡检表:搁着", "写作营第三期:已结束", "线下大课:未归类"]);
});

test("升级检查：同意哪项做哪项——只同意建助理，就不建报告、不补总目录；点了清单里没有的项会拒绝", () => {
  const root = copy("自定义");
  apply(plan(root), { accept: new Set(["建-助理"]), backupRoot: backupRoot() });
  assert.ok(existsSync(join(root, "10-自我说明书/助理")));
  assert.ok(!existsSync(join(root, "90-日志与报告")));
  assert.ok(!existsSync(join(root, "index.md")));
  const m = readMapping(root);
  assert.equal(m.positions.助理.path, "10-自我说明书/助理");
  assert.equal(m.positions.报告.from, "默认", "没建的不登记");
  assert.throws(() => apply(plan(root), { accept: new Set(["删掉旧文件"]), backupRoot: backupRoot() }), /不在清单里/);
});

test("升级检查：老板不同意改 AGENTS.md（--no-map）就不动它，登记照写", () => {
  const root = copy("自定义");
  const agents = read(root, "AGENTS.md");
  const r = cli(root, "--write", "--no-map");
  assert.equal(r.status, 0, r.stdout);
  assert.equal(read(root, "AGENTS.md"), agents);
  assert.ok(existsSync(join(root, "知识库档案.md")));
  assert.match(r.stdout, /AGENTS\.md 这次没加那一段/);
});

test("升级检查：旧结构写入——登记写进原来的建库档案，别的小节不动；AGENTS.md 只在末尾加；再跑一次什么都不改", () => {
  const root = copy("旧结构");
  const profile = read(root, "01-AI协作/建库档案.md");
  const agents = read(root, "AGENTS.md");
  apply(plan(root), { accept: new Set(["all"]), backupRoot: backupRoot() });
  const now = read(root, "01-AI协作/建库档案.md");
  assert.ok(now.startsWith(profile.replace(/\n+$/, "\n")), "原来的内容都在，只在后面加小节");
  assert.ok(!existsSync(join(root, "知识库档案.md")), "不另建一份档案");
  assert.ok(read(root, "AGENTS.md").startsWith(agents));
  assert.match(read(root, "AGENTS.md"), /项目、客户的新往来记在各自文件的“往来记录”末尾/);
  const m = readMapping(root);
  assert.equal(m.classes.find((c) => c.type === "客户").statusField, "阶段");
  assert.equal(m.classes.find((c) => c.type === "客户").derived, false);
  assert.equal(m.positions.助理.path, "02-关于我/助理");
  const again = apply(plan(root), { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.deepEqual(again.todo, []);
});

test("升级检查：老板自己改过登记（比如把待确认改成已确认、补了一条状态对照），再检查一次不会改回去", () => {
  const root = copy("自定义");
  apply(plan(root), { backupRoot: backupRoot() });
  write(root, "知识库档案.md", read(root, "知识库档案.md").replace("| 项目 | 30-项目实验室 | 待确认 |", "| 项目 | 30-项目实验室 | 已确认 |").replace("completed=已结束", "completed=已结束；on_ice=搁着"));
  const p = plan(root);
  assert.equal(cls(p, "项目").confirm, "已确认");
  assert.equal(cls(p, "项目").state, "已登记");
  assert.deepEqual(cls(p, "项目").by, { 进行中: 1, 搁着: 2, 已结束: 1 });
  const profile = read(root, "知识库档案.md");
  assert.deepEqual(apply(p, { backupRoot: backupRoot() }).todo.map((t) => t.path), ["AGENTS.md"], "登记不动；AGENTS.md 里的摘要跟着老板改的走");
  assert.equal(read(root, "知识库档案.md"), profile);
  assert.match(read(root, "AGENTS.md"), /waiting、on_ice 算搁着/);
  assert.deepEqual(apply(plan(root), { backupRoot: backupRoot() }).todo, []);
});

test("升级检查：AI 按老板的话改草案（--plan）——补一条状态对照、标可写，写出来的登记跟着变", () => {
  const root = copy("自定义");
  const draft = JSON.parse(cli(root, "--json").stdout);
  const c = draft.classes.find((x) => x.type === "项目");
  c.statusMap.on_ice = "搁着";
  c.names.writable = true;
  const file = join(mkdtempSync(join(tmpdir(), "boss-kb-plan-")), "草案.json");
  writeFileSync(file, JSON.stringify(draft));
  const preview = cli(root, "--plan", file);
  assert.match(preview.stdout, /on_ice=搁着/);
  assert.ok(!existsSync(join(root, "知识库档案.md")), "不带 --write 还是只读");
  assert.equal(cli(root, "--plan", file, "--write").status, 0);
  const m = readMapping(root);
  const got = m.classes.find((x) => x.type === "项目");
  assert.equal(got.statusMap.on_ice, "搁着");
  assert.equal(writable(got), true, "标了可写，四个小节也都对上了");
  assert.equal(writable(m.classes.find((x) => x.type === "客户")), false);
  assert.match(read(root, "AGENTS.md"), /项目的新往来记在各自文件的“往来记录”末尾.*客户是我原有的文件，AI 只读不改/);
  draft.classes[0].statusMap.x = "不存在的状态";
  writeFileSync(file, JSON.stringify(draft));
  assert.equal(cli(root, "--plan", file).status, 1);
});

test("升级检查：AGENTS.md 那一段——没有就新建，有就整段换；只有开始标记没有结束标记时不改", () => {
  const block = `${MAP_START}\n## 我的资料在哪（给 AI 看）\n- 新的\n${MAP_END}`;
  assert.equal(upsertAgents("", block), `${block}\n`);
  assert.equal(upsertAgents("我的规矩\n", block), `我的规矩\n\n${block}\n`);
  const old = `前面\n\n${MAP_START}\n- 旧的\n${MAP_END}\n\n后面我自己加的\n`;
  assert.equal(upsertAgents(old, block), `前面\n\n${block}\n\n后面我自己加的\n`);
  assert.throws(() => upsertAgents(`前面\n${MAP_START}\n- 坏的\n`, block), /没有结束标记/);
  assert.doesNotMatch(upsertAgents("a\r\nb\r\n", block), /[^\r]\n/, "原来用 \\r\\n 的照样用");
});

test("升级检查：往档案里写小节——已有的整节换，没有的加在末尾，别的小节原样", () => {
  const text = "# 档案\n\n## 类型画像\n卖茶。\n\n## 位置\n\n旧的\n\n## 已完成\n- 搭好骨架\n";
  const out = upsertSections(text, { 位置: "| 是什么 | 在哪 |", "叫法：项目": "| 标准 | 我的叫法 |" });
  assert.equal(out, "# 档案\n\n## 类型画像\n卖茶。\n\n## 位置\n\n| 是什么 | 在哪 |\n\n## 已完成\n- 搭好骨架\n\n## 叫法：项目\n\n| 标准 | 我的叫法 |\n");
  assert.deepEqual(sectionTable(out, "位置").head, ["是什么", "在哪"]);
});

test("升级检查：做完给老板一段话拿去搭工作台，写明知识库在哪、登记了哪几类", () => {
  const root = copy("自定义");
  const r = cli(root, "--write");
  assert.match(r.stdout, /接着搭工作台，把下面这段话发给 AI：/);
  const words = nextWords(plan(root));
  assert.ok(words.includes(root) && words.includes("知识库档案.md") && words.includes("项目（在 30-项目实验室，4 个）") && words.includes("客户（在 20-商业资产库/7-商机与项目推进库，3 个）"));
  assert.ok(r.stdout.includes(words));
});

test("升级检查：按登记找一份文件属于哪一类；写不进原文件的往来记到哪", () => {
  const root = copy("自定义");
  apply(plan(root), { backupRoot: backupRoot() });
  const m = readMapping(root);
  assert.equal(classOf(root, m, "30-项目实验室/客户项目/2026-03-10-茶礼小程序/项目总览.md").type, "项目");
  assert.equal(classOf(root, m, "30-项目实验室/客户项目/2026-03-10-茶礼小程序/会议纪要-2026-11-18.md"), null, "同一个文件夹里别的文件不是对象");
  assert.equal(classOf(root, m, "20-商业资产库/7-商机与项目推进库/商机总表.md"), null);
  assert.equal(logFileFor(m, m.classes[1], "云杉物流"), "90-日志与报告/往来记录/客户-云杉物流.md");
});

test("升级检查：工作台检测给的那句话原文，SKILL.md 和参考文件里都认", () => {
  assert.equal(TRIGGER, "检查一下我的知识库");
  for (const f of ["SKILL.md", "references/升级检查.md"]) {
    const text = readFileSync(join(SCRIPTS, "..", f), "utf8");
    for (const say of [TRIGGER, "升级一下我的知识库", "工作台说要先做升级检查"]) assert.ok(text.includes(say), `${f} 里没有“${say}”`);
  }
});

test("升级检查：文件夹不存在、参数不对时说人话", () => {
  assert.equal(cli(join(tmpdir(), "没有这个文件夹-boss-kb")).status, 2);
  assert.equal(cli().status, 1);
  assert.equal(cli(FIX("新结构"), "--乱写").status, 1);
});
