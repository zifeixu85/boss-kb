import { resolveRegistration, registrationSection, putRegistration } from "../registration.mjs";
// 运行：node --test scripts/tests/upgrade.test.mjs
// 对照表（mapping.mjs）和升级检查（upgrade.mjs）。三份假数据在 fixtures/：升级-旧结构、升级-新结构、升级-自定义。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync, statSync, rmSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  readMapping, listObjects, matchFiles, objectName, objectStatus, parseStatusMap, parsePatterns, sectionTable, classOf, classesOf, writable, logFileFor,
  POSITION_KEYS, DEFAULT_POSITIONS, LOG_KEY, FOCUS_HEAD, TYPE_LIBRARY, PHASES, hasPhases, DATED_HEADINGS, NO_STATUS, UNSORTED,
} from "../mapping.mjs";
import { bodyOf } from "../upgrade-fields.mjs";
import { scan, finalize, report, apply, profileSections, upsertAgents, upsertSections, insertStatus, nextWords, MAP_START, MAP_END, TRIGGER } from "../upgrade.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
const FIX = (name) => join(HERE, "fixtures", `升级-${name}`);
/** 假数据的副本：要写的测试都在副本上做 */
const copy = (name) => { const d = join(mkdtempSync(join(tmpdir(), "boss-kb-up-")), name); cpSync(FIX(name), d, { recursive: true }); return d; };
const read = (root, p) => readFileSync(join(root, p), "utf8");
const write = (root, p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
const registered = (root) => resolveRegistration(root).text;
const editRegistration = (root, text) => write(root, "AGENTS.md", putRegistration(read(root, "AGENTS.md"), text));
const guide = (root) => registrationSection(read(root, "AGENTS.md")).guide;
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
// 临时的用户文件夹：Windows 上 homedir() 读 USERPROFILE，空着会报 uv_os_homedir ENOENT（外测 Windows 单测），两个都指到同一处
const cli = (...args) => { const home = mkdtempSync(join(tmpdir(), "boss-kb-home-")); return spawnSync(process.execPath, [join(SCRIPTS, "upgrade.mjs"), ...args], { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } }); };

// ---------- 对照表怎么读 ----------

test("对照表：表头和约定第 9 节一字不差；位置是七个名字", () => {
  assert.deepEqual(FOCUS_HEAD, ["类型", "文件夹", "确认", "文件怎么认", "名称取自", "状态字段", "状态对照"]);
  assert.deepEqual(POSITION_KEYS, ["关于我", "你是谁这一页", "助理", "报告", "原件", "收件箱", "往来记录（写不进原文件时放这）"]);
  assert.equal(DEFAULT_POSITIONS[LOG_KEY], "90-日志与报告/往来记录");
  assert.deepEqual(PHASES, ["未开始", "进行中", "已结束"], "本体只定三个大阶段");
  assert.deepEqual(TYPE_LIBRARY.项目, { 还没开始: "未开始", 进行中: "进行中", 方案中: "进行中", 合作中: "进行中", 在谈: "进行中", 搁着: "已结束", 已结束: "已结束" }, "默认叫法各归一个阶段；搁着算已结束");
  assert.deepEqual(TYPE_LIBRARY.客户, { 在谈: "进行中", 方案中: "进行中", 合作中: "进行中", 沉默: "进行中" }, "沉默只是很久没跟进，算进行中");
  assert.equal(hasPhases("案例"), false, "案例没有生命周期，不套阶段");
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
  assert.equal(m.profile.path, "AGENTS.md");
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, c.confirm, c.custom]), [["项目", "02-项目", "已确认", false], ["客户", "10-客户", "已确认", false]]);
  const objs = listObjects(FIX("新结构"), m.classes[0]);
  assert.deepEqual(objs.map((o) => [o.name, o.status]), [["书稿第三章", "已结束"], ["春季训练营", "进行中"]]);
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
  assert.deepEqual(projects.map((o) => `${o.name}:${o.status}`), ["年底企业团购:进行中", "新包装打样:已结束", "春茶预售:已结束"], "近期要事（类型: 待办）不算项目");
  const clients = listObjects(root, m.classes[1]);
  assert.deepEqual(clients.map((o) => `${o.name}:${o.raw}:${o.status}`).sort(), ["云杉物流:报价中:未开始", "周阿姨:流失:已结束", "松果设计:交付中:进行中"]);
});

test("对照表：就地建图的旧结构，客户和项目按“目录对应”登记的实际文件夹", () => {
  const root = copy("旧结构");
  write(root, "01-AI协作/建库档案.md", `${read(root, "01-AI协作/建库档案.md")}\n## 目录对应\n| 层 | 实际位置 | 说明 |\n|---|---|---|\n| 04-客户 | 客户资料 | 原有 |\n| 原有·不读 | 日记 | 不读 |\n`);
  const m = readMapping(root);
  assert.equal(m.classes.find((c) => c.type === "客户").folder, "客户资料");
  assert.equal(m.classes.find((c) => c.type === "项目").folder, "06-项目");
});

test("对照表：表头改了、类型名不能用、文件夹指到外面、状态对到没有的状态，都说出来而且不采用；类型库里没有的当自定义的一类", () => {
  const root = copy("新结构");
  editRegistration(root, "## 位置\n\n| 是什么 | 在哪 |\n|---|---|\n| 关于我 | ../外面 |\n| 仓库 | 01-关于我 |\n\n## 我关注的\n\n| 类型 | 文件夹 | 确认 | 文件怎么认 | 名称取自 | 状态字段 | 状态对照 |\n|---|---|---|---|---|---|---|\n| 员工 | 03-员工 | 已确认 |  |  |  | 在职=进行中 |\n| 收件箱 | 00-收件箱 | 已确认 |  |  |  |  |\n| 项目 | /etc | 已确认 |  |  |  |  |\n| 客户 | 10-客户 | 已确认 |  |  | stage | a=成交 |\n");
  const m = readMapping(root);
  assert.equal(m.positions.关于我.path, "01-关于我", "指到外面的不采用，回到默认");
  assert.deepEqual(m.classes.map((c) => [c.type, Boolean(c.customType)]), [["员工", true], ["客户", false]], "类型库里没有的“员工”是自定义的一类");
  assert.equal(m.problems.length, 4);
  assert.ok(m.warnings.some((w) => w.includes("“仓库”") && w.includes("可以保留")), "“位置”表里不认识的一行（多半是别的工具登记的）只提醒，不算登记出错（外测 P1-1）");
  assert.ok(m.problems.some((p) => p.includes("收件箱") && p.includes("保留的名字")));
  assert.ok(m.problems.some((p) => p.includes("a=成交")));
  editRegistration(root, "## 我关注的\n\n| 类别 | 文件夹 | 确认 |\n|---|---|---|\n| 项目 | 02-项目 | 已确认 |\n");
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
  assert.deepEqual(objectStatus({ 状态: "搁着" }, { type: "项目", statusField: "状态", statusMap: {} }), { raw: "搁着", status: "已结束" }, "默认叫法：搁着算已结束");
  assert.deepEqual(objectStatus({ 状态: "沉默" }, { type: "客户", statusField: "状态", statusMap: {} }), { raw: "沉默", status: "进行中" });
  assert.deepEqual(objectStatus({ 状态: "报价中" }, { type: "客户", statusField: "状态", statusMap: { 报价中: "未开始" } }), { raw: "报价中", status: "未开始" }, "老板自己加的状态，登记了阶段就认");
  assert.deepEqual(objectStatus({ 状态: "可对外" }, { type: "案例", statusField: "状态", statusMap: {} }), { raw: "可对外", status: "可对外" });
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
    assert.match(r.stdout, /登记为不读的位置没打开，也没改任何东西/);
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
  assert.equal(p.profileTarget, "AGENTS.md");
  assert.equal(pos(p, "关于我").path, "02-关于我");
  assert.equal(pos(p, "你是谁这一页").path, "02-关于我/基本情况.md");
  assert.equal(pos(p, "收件箱").path, "00-收件箱");
  assert.equal(pos(p, LOG_KEY).path, "90-持续生长/往来记录");
  const c = cls(p, "客户");
  assert.equal(c.statusField, "阶段");
  assert.equal(c.statusMap.报价中, "未开始");
  assert.equal(c.confirm, "待确认");
  assert.deepEqual(c.by, { 未开始: 1, 进行中: 1, 已结束: 1 });
  assert.deepEqual(cls(p, "项目").by, { 进行中: 1, 已结束: 2 });
  assert.equal(cls(p, "项目").names.sections.现在, "当前状态");
  assert.deepEqual(c.unmapped, []);
  assert.deepEqual(p.items.map((i) => i.id), ["补根导航"], "只有可选的根导航，不影响原结构");
  const text = report(p);
  assert.doesNotMatch(text, /状态里这几个值我对不上/);
});

test("升级检查：旧结构里老板自己起的阶段名，常见的提一个对照，认不出的列出来问", () => {
  const root = copy("旧结构");
  write(root, "04-客户/企业客户/云杉物流.md", read(root, "04-客户/企业客户/云杉物流.md").replace("阶段: 报价中", "阶段: 意向客户"));
  write(root, "04-客户/企业客户/松果设计.md", read(root, "04-客户/企业客户/松果设计.md").replace("阶段: 交付中", "阶段: 甲类"));
  const c = cls(plan(root), "客户");
  assert.equal(c.statusMap.意向客户, "未开始");
  assert.deepEqual(c.unmapped, ["甲类"]);
});

test("升级检查：新结构本来就对得上，没有要补要建的，只把登记补全", () => {
  const p = plan(FIX("新结构"));
  assert.equal(p.kind, "已有登记");
  assert.deepEqual(p.items.map((i) => i.id), ["补根导航"]);
  assert.ok(p.positions.every((x) => ["对得上", "用到时再建"].includes(x.state)));
  const secs = profileSections(p);
  assert.match(secs["我关注的"], /\| 项目 \| 02-项目 \| 已确认 \|  \|  \|  \|  \|/);
  assert.deepEqual(Object.keys(secs), ["位置", "我关注的"], "默认写法不用写叫法");
});

test("升级检查：自定义结构——项目在 <类型>/<日期-项目名>/项目总览.md，英文字段和自己的小标题都认出来", () => {
  const p = plan(FIX("自定义"));
  assert.equal(p.kind, "自己的结构");
  assert.equal(p.profileTarget, "AGENTS.md");
  const c = cls(p, "项目");
  assert.equal(c.folder, "30-项目实验室");
  assert.deepEqual(c.patterns, ["*/*/项目总览.md"]);
  assert.equal(c.nameFrom, "上一级文件夹名");
  assert.equal(c.statusField, "status");
  assert.deepEqual(c.statusMap, { active: "进行中", waiting: "已结束", completed: "已结束" });
  assert.deepEqual(c.unmapped, ["on_ice"]);
  assert.deepEqual(c.names.sections, { 现在: "当前状态", 下一步: "下一步", 往来记录: "关键进展 / 过程日志", 来源: "来源与证据" });
  assert.deepEqual(c.names.fields, { 更新: ["last_reviewed"], 隐私: ["sensitivity"], 工作文件夹: ["external_folder_path", "repo_url"] });
  assert.equal(c.names.stripDate, true);
  assert.equal(c.count, 4);
  assert.deepEqual(c.by, { 进行中: 1, 已结束: 2, 未归类: 1 });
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
  assert.deepEqual(c.statusMap, { 成交交付: "进行中", 商务洽谈中: "未开始", 已流失: "已结束" });
  assert.equal(c.names.sections.往来记录, DATED_HEADINGS);
  assert.equal(c.names.sections.下一步, "下一步动作");
  assert.equal(c.count, 3, "商机总表不算客户");
  assert.equal(pos(p, "关于我").path, "10-自我说明书");
  assert.equal(pos(p, "关于我").state, "叫法不一样");
  assert.equal(pos(p, "收件箱").path, "00-临时方案草稿");
  assert.equal(pos(p, "原件").path, "99-附件库");
  assert.deepEqual(p.items.map((i) => [i.id, i.kind]), [["建-报告", "没有"], ["补状态-项目", "缺一块"], ["补状态-客户", "缺一块"], ["补根导航", "缺一块"], ["补总目录", "缺一块"], ["登记-创作资料", "登记"]], "库里有说话方式.md，列成创作资料候选");
});

test("升级检查：清单分三种，每种怎么处理都写明；没有的那几样说清对应工作台哪一页", () => {
  const text = report(plan(FIX("自定义")), { full: true });
  for (const h of ["有，叫法不一样（原地登记，确认后补开头字段）", "我收到你的回答才动手"]) assert.ok(text.includes(h), h);
  assert.match(text, /能用的：“我关注的”（项目、客户）、报告页、驾驶舱里“要你确认的资料”。/, "默认要建的报告算进能用的页面");
  assert.match(text, /我会新建 1 个文件夹（“都按你说的办”就包含）：报告放在 90-日志与报告——总助出的日报、周报放这（里面分日报、周报两个位置），工作台的报告页读这里。放这里是因为你最外层的文件夹带编号/);
  assert.match(text, /不要就说“不建报告”；想放别处，告诉我放哪/);
  const skip = report(plan(FIX("自定义")), { full: true, accept: new Set(["all", "不建-报告"]) });
  assert.match(skip, /还用不了：报告页（要先有放报告的文件夹）/, "说了不建的，说清对应工作台哪一页用不了");
  assert.match(skip, /你说了先不建：报告。工作台上对应那一页先用不了，以后说“建报告”再补/);
  assert.match(text, /在你的 AGENTS\.md 末尾加一段，说明各样东西在哪（全文在最后，原有内容一字不动）/);
  const first = text.slice(0, text.indexOf("—— 下面是明细"));
  assert.doesNotMatch(first, /\[|草案|脚本/, "第一屏不出现方括号标签和内部用词");
  assert.ok(text.includes("要加进 AGENTS.md 的全文：") && text.includes(MAP_START) && text.includes(MAP_END), "改之前给全文看");
});

test("升级检查：有文件但没写状态——提议补，逐份列出来；老板给了值的才补标准字段，正文一个字不动", () => {
  const root = copy("自定义");
  const rel = "30-项目实验室/课程项目/2026-10-08-线下大课/项目总览.md";
  write(root, rel, read(root, rel).replace("status: on_ice\n", ""));
  write(root, "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md", "# 没有开头\n\n正文。\n");
  const draft = scan(root);
  let p = finalize(draft);
  const item = p.items.find((i) => i.id === "补状态-项目");
  assert.match(item.say, /开头补齐标准字段（5 份/);
  assert.equal(cls(p, "项目").fills.filter((f) => !f.value).length, 2);
  // 老板只说了其中一份
  cls(draft, "项目").fills = [{ rel, value: "waiting" }];
  p = finalize(draft);
  const before = read(root, rel);
  apply(p, { accept: new Set(["补状态-项目"]), map: false, backupRoot: backupRoot() });
  assert.equal(bodyOf(read(root, rel)), bodyOf(before));
  assert.match(read(root, rel), /\nstatus: waiting\n/);
  for (const key of ["类型", "名称", "确认", "sensitivity"]) assert.ok(read(root, rel).includes(`${key}:`), key);
  assert.doesNotMatch(read(root, rel), /^来源:/m, '没有原件，不补来源');
  assert.equal(read(root, "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md"), "# 没有开头\n\n正文。\n", "没给值的不动");
  cls(draft, "项目").fills = [{ rel: "30-项目实验室/课程项目/2026-11-01-没有开头/项目总览.md", value: "乱写" }];
  assert.throws(() => apply(finalize(draft), { accept: new Set(["补状态-项目"]), map: false, backupRoot: backupRoot() }), /不认识/);
});

test("升级检查：同一类散在几处——同样的认法合并登记，不搬文件", () => {
  const root = copy("自定义");
  write(root, "50-老项目/甲/项目总览.md", "---\nstatus: completed\n---\n");
  write(root, "50-老项目/乙/项目总览.md", "---\nstatus: completed\n---\n");
  const before = hashes(root);
  const p = plan(root);
  const c = cls(p, "项目");
  assert.equal(c.folder, ".");
  assert.equal(c.count, 6);
  assert.deepEqual(c.others, []);
  assert.deepEqual(c.patterns, ["30-项目实验室/*/*/项目总览.md", "50-老项目/*/项目总览.md"]);
  assert.match(report(p), /项目 6 件/);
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
  assert.deepEqual(r.todo.map((t) => t.path), ["AGENTS.md"], "没点名的补和建都不做");
  const after = hashes(root);
  for (const [f, h] of Object.entries(before)) if (f !== "AGENTS.md") assert.equal(after[f], h, `${f} 被动了`);
  assert.deepEqual(Object.keys(after).filter((f) => !(f in before)), []);
  const now = read(root, "AGENTS.md");
  assert.ok(now.startsWith(agents), "原有内容一字不动，只在末尾加");
  assert.ok(now.includes("`30-项目实验室`") && now.includes("active 算进行中") && now.includes("waiting、completed 算已结束") && now.includes("往来记录记在哪"));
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
  assert.deepEqual(listObjects(root, c).map((o) => `${o.name}:${o.status}`), ["茶礼小程序:进行中", "门店巡检表:已结束", "写作营第三期:已结束", "线下大课:未归类"]);
});

test("升级检查：同意哪项做哪项——只同意建报告，就不补总目录；点了清单里没有的项会拒绝", () => {
  const root = copy("自定义");
  apply(plan(root), { accept: new Set(["建-报告"]), backupRoot: backupRoot() });
  assert.ok(existsSync(join(root, "90-日志与报告")));
  assert.ok(!existsSync(join(root, "index.md")));
  const m = readMapping(root);
  assert.equal(m.positions.报告.from, "登记");
  assert.throws(() => apply(plan(root), { accept: new Set(["删掉旧文件"]), backupRoot: backupRoot() }), /不在清单里/);
  const other = copy("自定义");
  apply(plan(other), { backupRoot: backupRoot() });
  assert.equal(readMapping(other).positions.报告.from, "默认", "没建的不登记");
});

test("升级检查：助理和“你是谁这一页”不归知识库管——没有就不问、不建、不提；已经有的才登记", () => {
  const root = copy("自定义");
  const p = plan(root);
  assert.ok(!p.items.some((i) => i.id.includes("助理") || i.id.includes("你是谁")));
  assert.doesNotMatch(report(p, { full: true }), /助理|我的助理/);
  apply(p, { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.ok(!existsSync(join(root, "10-自我说明书/助理")), "全都同意也不建助理文件夹");
  assert.equal(readMapping(root).positions.助理.from, "默认");
  assert.doesNotMatch(read(root, "AGENTS.md"), /助理/);
  assert.throws(() => apply(plan(root), { accept: new Set(["建-助理"]), backupRoot: backupRoot() }), /不在清单里/);
  assert.doesNotMatch(checkKnowledgeBase(root).warnings.join("\n"), /助理/);
  // 已经有助理文件夹的（新结构假数据）：照登记
  const has = copy("新结构");
  apply(plan(has), { backupRoot: backupRoot() });
  assert.deepEqual(readMapping(has).positions.助理, { path: "01-关于我/助理", from: "登记" });
});

test("升级检查：给老板看的清单先说结论，再列要他定的事，明细放最后", () => {
  const text = report(plan(FIX("自定义")), { full: true });
  const at = (x) => { const i = text.indexOf(x); assert.ok(i >= 0, x); return i; };
  assert.ok(text.startsWith("结论：共认出 4 件事：4 个项目；另有 3 家客户。不用搬、不用改名，原地登记，确认后补齐对象开头的标准字段，再接工作台。项目 4 件、客户 3 家我都认出来了"), "第一句先给合计（外测 A1）");
  const order = [at("结论："), at("要你定的："), at("on_ice”还没归到标准阶段"), at("把我认的（见下面“我是这样认的”）写成登记"), at("我收到你的回答才动手"), at("我是这样认的："), at("—— 下面是明细，想核对再看 ——"), at("有，叫法不一样（原地登记，确认后补开头字段）"), at("要写进 AGENTS.md 的登记"), at("要加进 AGENTS.md 的全文：")];
  assert.deepEqual(order, [...order].sort((x, y) => x - y));
  assert.ok(at("没认出这几块") > at("下面是明细"), "可以不答的小事不放在要定的事里");
  assert.match(text, /^结论：.*关于我、原件、收件箱、项目、客户只是放的地方或叫法和默认的不一样；报告现在没有，我按你库的习惯新建。/, "结论里点名，不说“6 样”“1 样”");
  assert.ok(at("把我认的（见下面“我是这样认的”）写成登记") < at("末尾加一段"), "写登记、动 AGENTS.md 放在同一问里分开列");
  assert.doesNotMatch(text, /你是谁这一页/, "这是助理那边的说法：不登记、不提");
  const own = copy("自定义");
  apply(plan(own), { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.equal(readMapping(own).positions.你是谁这一页.from, "默认");
  // 老板自己登记过这一行的，再检查不会把它删掉
  editRegistration(own, registered(own).replace("| 关于我 | 10-自我说明书 |", "| 关于我 | 10-自我说明书 |\n| 你是谁这一页 | 10-自我说明书/USER.md |"));
  apply(plan(own), { backupRoot: backupRoot() });
  assert.equal(readMapping(own).positions.你是谁这一页.from, "登记");
  const done = report(plan(upgraded("新结构")));
  assert.match(done, /^结论：(共认出 \d+ 件事[^。]*。)?已经整理好，没有要补的。/);
});

test("升级检查：老板不同意改 AGENTS.md（--no-map）就暂缓整次写入", () => {
  const root = copy("自定义");
  const agents = read(root, "AGENTS.md");
  const r = cli(root, "--write", "--no-map");
  assert.equal(r.status, 0, r.stdout);
  assert.equal(read(root, "AGENTS.md"), agents);
  assert.ok(!existsSync(join(root, "知识库档案.md")));
  assert.match(r.stdout, /已暂缓/);
});

test("升级检查：旧结构写入——登记写进原来的建库档案，别的小节不动；AGENTS.md 只在末尾加；再跑一次什么都不改", () => {
  const root = copy("旧结构");
  const profile = read(root, "01-AI协作/建库档案.md");
  const agents = read(root, "AGENTS.md");
  apply(plan(root), { accept: new Set(["all"]), backupRoot: backupRoot() });
  const now = registered(root);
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
  editRegistration(root, registered(root).replace("| 项目 | 30-项目实验室 | 待确认 |", "| 项目 | 30-项目实验室 | 已确认 |").replace("completed=已结束", "completed=已结束；on_ice=已结束"));
  const p = plan(root);
  assert.equal(cls(p, "项目").confirm, "已确认");
  assert.equal(cls(p, "项目").state, "已登记");
  assert.deepEqual(cls(p, "项目").by, { 进行中: 1, 已结束: 3 });
  const profile = registered(root);
  assert.deepEqual(apply(p, { backupRoot: backupRoot() }).todo.map((t) => t.path), ["AGENTS.md"], "登记不动；AGENTS.md 里的摘要跟着老板改的走");
  assert.equal(registered(root), profile);
  assert.match(read(root, "AGENTS.md"), /waiting、completed、on_ice 算已结束/);
  assert.deepEqual(apply(plan(root), { backupRoot: backupRoot() }).todo, []);
});

test("升级检查：AI 按老板的话改草案（--plan）——补一条状态对照、标可写，写出来的登记跟着变", () => {
  const root = copy("自定义");
  const draft = JSON.parse(cli(root, "--json").stdout);
  const c = draft.classes.find((x) => x.type === "项目");
  c.statusMap.on_ice = "进行中";
  c.names.writable = true;
  const file = join(mkdtempSync(join(tmpdir(), "boss-kb-plan-")), "草案.json");
  writeFileSync(file, JSON.stringify(draft));
  const preview = cli(root, "--plan", file);
  assert.match(preview.stdout, /on_ice=进行中/);
  assert.ok(!existsSync(join(root, "知识库档案.md")), "不带 --write 还是只读");
  assert.equal(cli(root, "--plan", file, "--write").status, 0);
  const m = readMapping(root);
  const got = m.classes.find((x) => x.type === "项目");
  assert.equal(got.statusMap.on_ice, "进行中");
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

test("升级检查：往档案里写小节——没有的加在末尾；已有的只换里面那张表，表外面的字和别的小节原样", () => {
  const text = "# 档案\n\n## 类型画像\n卖茶。\n\n## 位置\n\n我自己加的一句说明。\n\n| 是什么 | 在哪 |\n|---|---|\n| 关于我 | 旧的 |\n\n表后面的话。\n\n# 附录\n很重要的附录\n\n## 已完成\n- 搭好骨架\n";
  const out = upsertSections(text, { 位置: "| 是什么 | 在哪 |\n|---|---|\n| 关于我 | 新的 |", "叫法：项目": "| 标准 | 我的叫法 |" });
  assert.equal(out, "# 档案\n\n## 类型画像\n卖茶。\n\n## 位置\n\n我自己加的一句说明。\n\n| 是什么 | 在哪 |\n|---|---|\n| 关于我 | 新的 |\n\n表后面的话。\n\n# 附录\n很重要的附录\n\n## 已完成\n- 搭好骨架\n\n## 叫法：项目\n\n| 标准 | 我的叫法 |\n");
  assert.deepEqual(sectionTable(out, "位置").rows, [["关于我", "新的"]]);
  assert.equal(upsertSections("## 位置\n\n## 别的\n", { 位置: "| 是什么 | 在哪 |" }), "## 位置\n\n| 是什么 | 在哪 |\n\n## 别的\n", "空的小节直接填");
});

test("升级检查：老板自己本来就有一节叫“位置”（不是登记的那张表）——不盖掉，停下来说清楚", () => {
  assert.throws(() => upsertSections("## 位置\n\n我家在杭州，常去西湖。\n", { 位置: "| 是什么 | 在哪 |" }), /不是登记的那张表.*这次不改/);
  assert.throws(() => upsertSections("## 位置\n\n| 城市 | 地址 |\n|---|---|\n| 杭州 | 西湖 |\n", { 位置: "| 是什么 | 在哪 |" }), /表头是“城市 \| 地址”/);
  const root = copy("新结构");
  const profile = `${registered(root)}\n## 位置\n\n我家在杭州。\n`;
  editRegistration(root, profile);
  const before = hashes(root);
  assert.throws(() => apply(plan(root), { backupRoot: backupRoot() }), /这次不改/);
  assert.deepEqual(hashes(root), before, "一个文件都没动");
});

test("升级检查：档案开头有 BOM、用 \\r\\n 换行的，写完照原样，登记读得回来", () => {
  const out = upsertSections("\uFEFF## 位置\r\n\r\n| 是什么 | 在哪 |\r\n|---|---|\r\n| 关于我 | 旧的 |\r\n", { 位置: "| 是什么 | 在哪 |\n|---|---|\n| 关于我 | 新的 |" });
  assert.ok(out.startsWith("\uFEFF## 位置\r\n"));
  assert.doesNotMatch(out, /[^\r]\n/);
  assert.equal(out.split("## 位置").length, 2, "没有多出一节");
  assert.deepEqual(sectionTable(out, "位置").rows, [["关于我", "新的"]]);
});

test("升级检查：补状态的几种开头——没有开头、有开头、空开头、状态那一行是空的；认不出的不硬改", () => {
  assert.equal(insertStatus("# 正文\n", "状态", "进行中"), "---\n状态: 进行中\n---\n\n# 正文\n");
  assert.equal(insertStatus("---\na: 1\n---\n正文\n---\n别的\n", "status", "active"), "---\na: 1\nstatus: active\n---\n正文\n---\n别的\n");
  assert.equal(insertStatus("---\n---\n正文\n\n---\n分隔线后面\n", "状态", "搁着"), "---\n状态: 搁着\n---\n正文\n\n---\n分隔线后面\n", "空开头：写在两行 --- 之间，不跑到正文里");
  assert.equal(insertStatus("---\n状态:\na: 1\n---\n", "状态", "搁着"), "---\n状态: 搁着\na: 1\n---\n", "已经有一行空的：填上，不重复加");
  assert.equal(insertStatus("\uFEFF---\r\na: 1\r\n---\r\n正文\r\n", "状态", "搁着"), "\uFEFF---\r\na: 1\r\n状态: 搁着\r\n---\r\n正文\r\n");
  assert.throws(() => insertStatus("---\n状态:\n  - 进行中\n---\n", "状态", "搁着"), /不重复加/);
  assert.throws(() => insertStatus("---\na: 1\n正文没有结束的那一行\n", "状态", "搁着"), /不敢动/);
});

test("升级检查：不是 UTF-8 的文件（GBK）补不了状态——报出来，不把它写坏", () => {
  const root = copy("自定义");
  const rel = "30-项目实验室/课程项目/2026-11-02-老文件/项目总览.md";
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  const gbk = Buffer.from([0x23, 0x20, 0xc4, 0xe3, 0xba, 0xc3, 0x0a]); // “# 你好”的 GBK 字节
  writeFileSync(join(root, rel), gbk);
  const draft = scan(root);
  finalize(draft);
  cls(draft, "项目").fills = [{ rel, value: "active" }];
  assert.throws(() => apply(finalize(draft), { accept: new Set(["补状态-项目"]), backupRoot: backupRoot() }), /补不了状态.*UTF-8/);
  assert.ok(readFileSync(join(root, rel)).equals(gbk));
});

test("升级检查：带回来的草案里路径指到知识库外面、名字乱写的，一律不做", () => {
  const root = copy("自定义");
  const outside = join(dirname(root), "外面");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "项目总览.md"), "# 外面的文件\n");
  const base = () => scan(root);
  const tries = [
    (d) => { pos(d, "收件箱").path = "../外面"; },
    (d) => { pos(d, "收件箱").path = outside; },
    (d) => { pos(d, "报告").path = ".obsidian/x"; },
    (d) => { cls(d, "项目").folder = "../外面"; },
    (d) => { cls(d, "项目").folder = ""; },
    (d) => { cls(d, "项目").patterns = ["../*.md"]; },
    (d) => { cls(d, "项目").statusField = "status\n删除: 是"; },
    (d) => { cls(d, "项目").statusMap = { "a\nb": "进行中" }; },
    (d) => { cls(d, "项目").names.sections.现在 = "当前|状态"; },
    (d) => { d.positions = d.positions.filter((p) => p.key !== "收件箱"); },
    (d) => { d.classes.push({ ...cls(d, "项目") }); },
  ];
  for (const [i, change] of tries.entries()) { const d = base(); change(d); assert.throws(() => finalize(d), /这次不做/, `第 ${i + 1} 种`); }
  // 草案自称登记写在别处、自称是旧结构：不信，按磁盘上的来
  const d = base();
  d.profile = "../外面/档案.md";
  d.kind = "旧结构";
  const p = finalize(d);
  assert.equal(p.profileTarget, "AGENTS.md");
  assert.equal(p.kind, "自己的结构");
  // 没在清单里的文件，草案里硬塞进 fills 也不会被改
  const d2 = base();
  cls(d2, "项目").fills = [{ rel: "../外面/项目总览.md", value: "active" }, { rel: "10-自我说明书/USER.md", value: "active" }];
  apply(finalize(d2), { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.equal(readFileSync(join(outside, "项目总览.md"), "utf8"), "# 外面的文件\n");
  assert.equal(read(root, "10-自我说明书/USER.md"), read(FIX("自定义"), "10-自我说明书/USER.md"));
});

test("升级检查：AGENTS.md 是指到知识库外面的链接——不顺着它改外面的文件", { skip: process.platform === "win32" }, () => {
  const root = copy("自定义");
  const outside = join(dirname(root), "外面的规则.md");
  writeFileSync(outside, "# 全局规则\n");
  rmSync(join(root, "AGENTS.md"));
  symlinkSync(outside, join(root, "AGENTS.md"));
  assert.throws(() => apply(plan(root), { backupRoot: backupRoot() }), /不在知识库里面|链接/);
  assert.equal(readFileSync(outside, "utf8"), "# 全局规则\n");
  assert.ok(!existsSync(join(root, "知识库档案.md")), "查出问题就一样都不写");
  rmSync(join(root, "AGENTS.md"));
  // 链到外面的文件夹不当成知识库里的一类
  mkdirSync(join(dirname(root), "外面的项目", "甲"), { recursive: true });
  writeFileSync(join(dirname(root), "外面的项目", "甲", "项目总览.md"), "---\nstatus: active\n---\n");
  symlinkSync(join(dirname(root), "外面的项目"), join(root, "60-老项目"));
  assert.deepEqual(cls(plan(root), "项目").others, []);
});

test("升级检查：改之前先把原文件全备份好；--json 的草案里带着没写状态的每一份文件", () => {
  const root = copy("自定义");
  for (let i = 0; i < 10; i += 1) write(root, `30-项目实验室/杂项/2026-11-0${i}-没标${i}/项目总览.md`, "# 没标\n");
  const draft = JSON.parse(cli(root, "--json").stdout);
  assert.equal(draft.classes.find((c) => c.type === "项目").fills.length, 14);
  const bak = backupRoot();
  const agents = read(root, "AGENTS.md");
  const r = apply(plan(root), { backupRoot: bak });
  assert.equal(readFileSync(join(r.backupDir, "AGENTS.md"), "utf8"), agents);
  assert.match(readFileSync(join(r.backupDir, "说明.txt"), "utf8"), /- AGENTS\.md/);
  assert.equal(readdirSync(bak).length, 1);
});

test("升级检查：做完给老板一段话拿去搭工作台，写明知识库在哪、登记了哪几类", () => {
  const root = copy("自定义");
  const r = cli(root, "--write");
  assert.match(r.stdout, /^结论：登记好了/, "先说结论");
  assert.match(r.stdout, /下一步：\n- 要搭工作台的话，把下面这段话发给 AI/);
  assert.doesNotMatch(r.stdout, /我的知识库-提示词版|让别的项目|my-kb|全局规则/);
  assert.ok(r.stdout.indexOf("下一步：") < r.stdout.indexOf("下面是明细"), "下一步在明细前面");
  const words = nextWords(plan(root));
  assert.ok(words.includes(root) && words.includes("AGENTS.md") && words.includes("项目（在 30-项目实验室，4 个）") && words.includes("客户（在 20-商业资产库/7-商机与项目推进库，3 个）"));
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

// ---------- 本 Skill 自己认对照表：找库、写前检查、体检、安装 ----------
import { findKb, checkWrite } from "../find_kb.mjs";
import { detectKb, findKbUp } from "../access-lib.mjs";
import { checkKnowledgeBase } from "../check.mjs";
import { checkKb as installCheckKb, Refusal } from "../install.mjs";

/** 做完升级检查的自定义结构 */
const upgraded = (name = "自定义", opts = {}) => { const root = copy(name); apply(plan(root), { backupRoot: backupRoot(), ...opts }); return root; };
const NO_ENV = { CODEX_HOME: join(tmpdir(), "boss-kb-没有这个-codex"), CLAUDE_CONFIG_DIR: join(tmpdir(), "boss-kb-没有这个-claude") };
const find = (root, cwd = tmpdir()) => findKb({ kb: root, cwd }, NO_ENV);
const can = (root, rel) => checkWrite(find(root), join(root, rel));

test("认对照表：自定义文件夹仍需登记才能跨库使用，体检引导升级检查", () => {
  const root = FIX("自定义");
  assert.equal(detectKb(root).kind, "agents");
  const r = find(root);
  assert.equal(r.mapping, undefined);
  assert.match(r.format, /不是老板知识库格式/);
  assert.equal(checkWrite(r, join(root, "00-临时方案草稿/a.md")).ok, false);
  const c = checkKnowledgeBase(root);
  assert.equal(c.format, null);
  assert.deepEqual(c.errors, []);
  assert.equal(c.registered, false);
  assert.equal(c.structure, "自有结构");
  assert.match(c.next, /检查一下我的知识库/);
});

test("认对照表：登记过以后认成“按登记读的知识库”，从子文件夹往上也找得到，安装时不用再说“就用这个文件夹”", () => {
  const root = upgraded();
  assert.deepEqual(detectKb(root), { kind: "mapped", entry: "AGENTS.md" });
  assert.equal(findKbUp(join(root, "30-项目实验室", "客户项目")), root);
  assert.throws(() => installCheckKb(FIX("自定义"), false), Refusal, "没登记的还是要老板说一句");
  assert.ok(installCheckKb(root, false).notes[0].includes("按登记读的知识库"));
  assert.deepEqual(detectKb(FIX("新结构")), { kind: "mapped", entry: "AGENTS.md" }, "约定的新结构也是一种登记");
  assert.equal(detectKb(FIX("旧结构")).kind, "v2", "本 Skill 建的照旧");
});

test("认对照表：找库时按登记说出七个位置和每一类在哪、各多少个", () => {
  const root = upgraded("自定义");
  mkdirSync(join(root, "10-自我说明书/助理"));
  const r = find(root);
  assert.equal(r.found, true);
  assert.equal(r.mapping.profile, "AGENTS.md");
  assert.deepEqual(Object.keys(r.mapping.positions), POSITION_KEYS);
  assert.deepEqual(r.mapping.positions.关于我, { path: "10-自我说明书", exists: true, from: "登记" });
  assert.equal(r.mapping.positions.助理.exists, false, "助理没登记：按默认位置看，不在");
  assert.equal(r.mapping.positions.报告.exists, false);
  assert.deepEqual(r.mapping.classes.map((c) => [c.type, c.folder, c.count, c.writable]), [["项目", "30-项目实验室", 4, false], ["客户", "20-商业资产库/7-商机与项目推进库", 3, false]]);
  assert.equal(r.inbox, join(root, "00-临时方案草稿"));
  const text = spawnSync(process.execPath, [join(SCRIPTS, "find_kb.mjs"), "--kb", root, "--cwd", tmpdir()], { encoding: "utf8", env: { ...process.env, ...NO_ENV } }).stdout;
  for (const s of ["登记在：AGENTS.md", "- 关于我 → 10-自我说明书", "- 收件箱 → 00-临时方案草稿", "- 项目 → 30-项目实验室：4 个，原有文件只读", "- 报告 → 90-日志与报告（现在没有）"]) assert.ok(text.includes(s), s);
});

test("认对照表：库外写——收件箱按登记的位置；登记的原有文件默认只读，往来写到登记的往来记录文件夹", () => {
  const root = upgraded();
  assert.equal(can(root, "00-临时方案草稿/2026-11-26-云杉-交接.md").ok, true);
  assert.equal(can(root, "00-临时方案草稿/子文件夹/a.md").ok, false);
  assert.equal(can(root, "00-临时方案草稿/2026-11-20-一个想法.md").ok, false, "同名不覆盖");
  const own = can(root, "20-商业资产库/7-商机与项目推进库/客户-云杉物流.md");
  assert.equal(own.ok, false);
  assert.ok(own.why.includes("只读") && own.why.includes("90-日志与报告/往来记录/客户-云杉物流.md"));
  assert.ok(can(root, "30-项目实验室/客户项目/2026-03-10-茶礼小程序/项目总览.md").why.includes("往来记录/项目-茶礼小程序.md"), "名称去掉了日期前缀");
  const log = can(root, "90-日志与报告/往来记录/客户-云杉物流.md");
  assert.equal(log.ok, true);
  assert.match(log.why, /可以新建/);
  write(root, "90-日志与报告/往来记录/客户-云杉物流.md", "---\n类型: 往来记录\n---\n");
  assert.match(can(root, "90-日志与报告/往来记录/客户-云杉物流.md").why, /可以追加/);
  assert.equal(can(root, "90-日志与报告/往来记录/随便起的名字.md").ok, false);
  for (const f of ["知识库档案.md", "AGENTS.md", "10-自我说明书/USER.md", "20-商业资产库/7-商机与项目推进库/商机总表.md", "工作台/x.md", "../外面.md"]) assert.equal(can(root, f).ok, false, f);
  assert.equal(listObjects(root, readMapping(root).classes[1], { logDir: "90-日志与报告/往来记录" }).length, 3, "往来记录文件不会被当成新客户");
});

test("认对照表：老板标了可写、四个小节都对上的那一类，才往对象自己的文件里记；带日期小标题的加一个小标题", () => {
  const root = upgraded();
  const prof = registered(root);
  editRegistration(root, prof.replace("| 名称去掉日期前缀 | 是 |", "| 名称去掉日期前缀 | 是 |\n| 可写 | 是 |"));
  const p = can(root, "30-项目实验室/客户项目/2026-03-10-茶礼小程序/项目总览.md");
  assert.equal(p.ok, true);
  assert.ok(p.why.includes("只在“关键进展 / 过程日志”这一节最后一行后面加一行"));
  assert.equal(can(root, "20-商业资产库/7-商机与项目推进库/客户-云杉物流.md").ok, false, "客户没标可写");
  // 客户标了可写，但“现在”“来源”两个小节没对上：还是不能写
  editRegistration(root, registered(root).replace("| 往来记录 | 带日期的小标题 |", "| 往来记录 | 带日期的小标题 |\n| 可写 | 是 |"));
  assert.equal(can(root, "20-商业资产库/7-商机与项目推进库/客户-云杉物流.md").ok, false);
  editRegistration(root, registered(root).replace("| 下一步 | 下一步动作 |", "| 现在 | 概况 |\n| 来源 | 出处 |\n| 下一步 | 下一步动作 |"));
  const c = can(root, "20-商业资产库/7-商机与项目推进库/客户-云杉物流.md");
  assert.equal(c.ok, true);
  assert.match(c.why, /加一个带今天日期的小标题/);
});

test("认对照表：本 Skill 建的旧结构做完升级检查，库外写的规矩不变（往来记录还是记在客户、项目自己的文件里）", () => {
  const root = upgraded("旧结构", { accept: new Set(["all"]) });
  const r = find(root);
  assert.equal(r.format, "新版老板知识库");
  assert.equal(r.mapping.profile, "AGENTS.md");
  assert.equal(r.layers.length, 9);
  const c = checkWrite(r, join(root, "04-客户/企业客户/云杉物流.md"));
  assert.equal(c.ok, true);
  assert.match(c.why, /只在“往来记录”这一节最后一行后面加一行/);
  assert.equal(checkWrite(r, join(root, "00-收件箱/2026-11-26-交接.md")).ok, true);
  assert.equal(checkWrite(r, join(root, "01-AI协作/建库档案.md")).ok, false);
});

test("认对照表：体检——按登记读进来的原有文件不提示写法要改，只说登记对不对得上", () => {
  const root = upgraded("自定义", { accept: new Set(["all", "建-报告"]) });
  const c = checkKnowledgeBase(root);
  assert.equal(c.format, "按登记读");
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.warnings, ["项目有 1 个的状态对不上（on_ice），工作台上归在“未归类”：在登记的状态对照里补上它算哪个阶段（未开始、进行中、已结束）"]);
  assert.deepEqual(c.stats.types, { 项目: 4, 客户: 3 });
  assert.doesNotMatch(JSON.stringify(c), /缺少字段|缺少文件开头|缺少固定层/);
  // 登记的文件夹没了、表头被改了：算错误
  editRegistration(root, registered(root).replace("| 客户 | 20-商业资产库/7-商机与项目推进库 |", "| 客户 | 20-商业资产库/搬走了 |").replace("| 收件箱 | 00-临时方案草稿 |", "| 收件箱 | 00-没有这个 |"));
  const bad = checkKnowledgeBase(root);
  assert.ok(bad.errors.some((e) => e.includes("客户登记的文件夹 20-商业资产库/搬走了 现在没有")));
  assert.ok(bad.errors.some((e) => e.includes("登记的收件箱（00-没有这个）现在没有")));
});

test("认对照表：体检——用默认写法的那几类才查文件开头（约定第 3 节的必填项、状态、确认、隐私）", () => {
  const root = copy("新结构");
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
  write(root, "02-项目/缺东西.md", "---\n类型: 项目\n名称: 缺东西\n状态: 冲刺中\n确认: 好\n---\n");
  write(root, "02-项目/没有开头.md", "正文。\n");
  const w = checkKnowledgeBase(root).warnings;
  assert.ok(w.includes("开头缺 更新、隐私、来源：02-项目/缺东西.md"));
  assert.ok(w.some((x) => x.startsWith("状态“冲刺中”还不知道算哪个阶段")));
  assert.ok(w.some((x) => x.startsWith("确认只能是")));
  assert.ok(!w.some((x) => x.includes("没有开头.md") && !x.includes("没写状态")), "开头没写“类型”的是老板原有的文件，不提示写法要改");
  assert.ok(w.some((x) => x.includes("AGENTS.md 里还没有“我的资料在哪”那一段")));
});

test("认对照表：库外读写的说明里写了有登记时怎么找、怎么写", () => {
  const text = readFileSync(join(SCRIPTS, "..", "references", "库外读写.md"), "utf8");
  for (const s of ["知识库档案.md", "位置", "我关注的", "往来记录（写不进原文件时放这）", "可写"]) assert.ok(text.includes(s), s);
});

// ---------- 第二轮审查找到的 ----------
const PROFILE = (rows, pos = "", extra = "") => `## 位置\n\n| 是什么 | 在哪 |\n|---|---|\n${pos}\n## 我关注的\n\n| 类型 | 文件夹 | 确认 | 文件怎么认 | 名称取自 | 状态字段 | 状态对照 |\n|---|---|---|---|---|---|---|\n${rows}\n${extra}`;
const NAMES_OK = (type) => `\n## 叫法：${type}\n\n| 标准 | 我的叫法 |\n|---|---|\n| 现在 | 现在 |\n| 下一步 | 下一步 |\n| 往来记录 | 往来记录 |\n| 来源 | 来源 |\n| 可写 | 是 |\n`;
function kb(files) {
  const root = join(mkdtempSync(join(tmpdir(), "boss-kb-m-")), "库");
  for (const [p, t] of Object.entries({ "AGENTS.md": "# 规矩\n", ...files })) write(root, p, t);
  return root;
}

test("认对照表：档案里只有一个叫“位置”的小节、或表是空的，不算登记过——照原来的当普通文件夹", () => {
  const a = kb({ "知识库档案.md": "## 位置\n\n我家的位置在北京。\n" });
  assert.equal(readMapping(a).listed, false);
  assert.equal(detectKb(a).kind, "agents");
  assert.throws(() => installCheckKb(a, false), Refusal);
  const b = kb({ "知识库档案.md": "## 我关注的\n\n| 类型 | 文件夹 | 确认 |\n|---|---|---|\n" });
  assert.equal(detectKb(b).kind, "agents");
});

test("认对照表：老板知识库里面套着一个登记过的子文件夹——找库以外面那个为准，安装时提醒给的是子文件夹", () => {
  const root = copy("旧结构");
  write(root, "99-原始材料/老库/知识库档案.md", PROFILE("| 项目 | 项目 | 已确认 |  |  |  |  |"));
  write(root, "99-原始材料/老库/项目/a.md", "# a\n");
  assert.equal(detectKb(join(root, "99-原始材料/老库")).kind, "mapped");
  assert.equal(findKbUp(join(root, "99-原始材料/老库/项目")), root);
  assert.throws(() => installCheckKb(join(root, "99-原始材料/老库"), false), /知识库里面的一个文件夹/);
});

test("认对照表：旧版（知识库说明.md）加了登记，认库和体检说法一致，都当旧版", () => {
  const root = kb({ "知识库说明.md": "格式: 老板知识库/1\n", "知识库档案.md": PROFILE("| 项目 | 项目 | 已确认 |  |  |  |  |"), "项目/a.md": "# a\n" });
  assert.equal(detectKb(root).kind, "v1");
  assert.match(checkKnowledgeBase(root).errors[0], /旧格式/);
});

test("认对照表：往来记录文件夹和某一类的文件夹、收件箱叠在一起——登记报问题，库外一律先不写", () => {
  const root = kb({ "知识库档案.md": PROFILE("| 项目 | 项目 | 已确认 |  |  |  |  |", "| 收件箱 | 收 |\n| 往来记录（写不进原文件时放这） | 项目 |\n"), "项目/项目-官网改版.md": "# 老板的原件\n", "收/.keep": "" });
  assert.ok(readMapping(root).problems.some((p) => p.includes("叠在一起")));
  assert.ok(checkKnowledgeBase(root).errors.some((e) => e.includes("叠在一起")));
  for (const f of ["项目/项目-官网改版.md", "项目/项目-新的.md", "收/a.md"]) assert.equal(can(root, f).ok, false, f);
  const nested = kb({ "知识库档案.md": PROFILE("| 项目 | 项目 | 已确认 |  |  |  |  |", "| 往来记录（写不进原文件时放这） | 项目/往来 |\n") });
  assert.ok(readMapping(nested).overlaps.length);
});

test("认对照表：一份文件被两类认到时，只要有一类只读就不能写；README、索引、子文件夹里的 AGENTS.md、别的类型的文件都不算可写的对象", () => {
  const root = kb({
    "知识库档案.md": PROFILE("| 项目 | 工作 | 已确认 | *.md；*/*.md |  |  |  |\n| 客户 | 工作/客户 | 已确认 |  |  |  |  |", "| 收件箱 | 收 |\n", NAMES_OK("项目")),
    "工作/官网改版.md": "---\n类型: 项目\n状态: 进行中\n---\n\n## 往来记录\n",
    "工作/客户/张三.md": "---\n状态: 在谈\n---\n",
    "工作/README.md": "# 说明\n", "工作/index.md": "# 索引\n", "工作/sub/AGENTS.md": "# 规矩\n", "工作/sub/CLAUDE.md": "@AGENTS.md\n",
    "工作/近期要事.md": "---\n类型: 待办\n---\n", "收/.keep": "",
  });
  assert.equal(can(root, "工作/官网改版.md").ok, true, "登记了可写的项目");
  assert.deepEqual(classesOf(root, readMapping(root), "工作/客户/张三.md").map((c) => c.type).sort(), ["客户", "项目"]);
  assert.equal(classOf(root, readMapping(root), "工作/客户/张三.md").type, "客户", "取文件夹更深的那一类");
  const c = can(root, "工作/客户/张三.md");
  assert.equal(c.ok, false);
  assert.match(c.why, /老板原有的客户文件/);
  for (const f of ["工作/README.md", "工作/index.md", "工作/sub/AGENTS.md", "工作/sub/CLAUDE.md", "工作/近期要事.md"]) assert.equal(can(root, f).ok, false, f);
});

test("认对照表：往来记录里的链接指到老板的原件——不顺着链接写；已有的往来记录要开头写着“类型: 往来记录”才追加", { skip: process.platform === "win32" }, () => {
  const root = kb({ "知识库档案.md": PROFILE("| 客户 | 客户 | 已确认 |  |  |  |  |", "| 收件箱 | 收 |\n| 往来记录（写不进原文件时放这） | 往来 |\n"), "客户/张三.md": "---\n状态: 在谈\n---\n", "往来/客户-李四.md": "随手放的，不是往来记录\n", "收/.keep": "" });
  symlinkSync(join(root, "客户/张三.md"), join(root, "往来/客户-张三.md"));
  const linked = can(root, "往来/客户-张三.md");
  assert.equal(linked.ok, false);
  assert.match(linked.why, /链接/);
  assert.equal(can(root, "往来/客户-李四.md").ok, false);
  assert.equal(can(root, "往来/客户-王五.md").ok, true);
  const root2 = kb({ "知识库档案.md": PROFILE("| 客户 | 客户 | 已确认 |  |  |  |  |", "| 往来记录（写不进原文件时放这） | 往来 |\n"), "客户/张三.md": "---\n状态: 在谈\n---\n" });
  symlinkSync(join(root2, "客户"), join(root2, "往来"));
  assert.equal(can(root2, "往来/张三.md").ok, false, "整个往来文件夹链到客户文件夹");
});

test("认对照表：体检——登记过的知识库照样查疑似密码和对外发布前不该出现的词；--brief 给一行结论", () => {
  const root = copy("新结构");
  assert.ok(checkKnowledgeBase(root, { forbid: ["春季训练营"] }).errors.some((e) => e.startsWith("出现了不该出现的词“春季训练营”")));
  write(root, "05-方法与资料/账号.md", "后台密码：Abc12345xyz\n");
  assert.ok(checkKnowledgeBase(root).errors.some((e) => e.startsWith("疑似密码或密钥：05-方法与资料/账号.md")));
  const r = spawnSync(process.execPath, [join(SCRIPTS, "check.mjs"), FIX("新结构"), "--stage", "quick", "--brief"], { encoding: "utf8" });
  assert.match(r.stdout, /^体检结论：/);
  assert.equal(r.stdout.trim().split("\n").length, 1);
});

test("认对照表：老板原有的文件刚好放在默认位置（开头只有状态），做完升级检查体检不报写法要改、也不报错", () => {
  const root = kb({ "10-客户/张三.md": "---\n状态: 在谈\n---\n", "02-项目/甲.md": "# 甲\n" });
  apply(plan(root), { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.equal(readMapping(root).positions.你是谁这一页.from, "默认", "还没有的“你是谁”那一页不登记");
  const c = checkKnowledgeBase(root);
  assert.deepEqual(c.errors, []);
  assert.doesNotMatch(c.warnings.join("\n"), /开头缺|没有那几行/);
});

// ---------- 新建的库：建库时就写好登记 ----------
import { runInit as initHistoricalLibrary } from "../init.mjs";
// Reproduce historical sidecar libraries for the compatibility checks below.
const runInit = (root, options) => initHistoricalLibrary(root, { embedRegistration: false, ...options });

test("建库：新建的库顺手把登记写进建库档案——不做升级检查，找库和体检就按登记认；助理、你是谁这一页不写", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-init-"));
  runInit(root, { date: "2026-11-26" });
  const m = readMapping(root);
  assert.equal(m.listed, true);
  assert.deepEqual(m.problems, []);
  assert.deepEqual(Object.entries(m.positions).filter(([, p]) => p.from === "登记").map(([k, p]) => [k, p.path]), [["关于我", "02-关于我"], ["报告", "90-持续生长"], ["原件", "99-原始材料"], ["收件箱", "00-收件箱"], [LOG_KEY, "90-持续生长/往来记录"]]);
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, c.confirm, c.statusField, c.derived]), [["项目", "06-项目", "已确认", "状态", false], ["客户", "04-客户", "已确认", "阶段", false]]);
  assert.doesNotMatch(read(root, "01-AI协作/建库档案.md"), /助理|你是谁这一页/);
  const text = report(plan(root));
  assert.match(text, /并进 AGENTS.md/);
  assert.doesNotMatch(text, /同意我把登记写下来吗/, "已经登记好的不再问");
  // 再跑一次建库脚本不重复写；升级检查写一遍也不改档案
  const before = read(root, "01-AI协作/建库档案.md");
  runInit(root, { date: "2026-11-27" });
  assert.equal(read(root, "01-AI协作/建库档案.md"), before);
  apply(plan(root), { map: false, backupRoot: backupRoot() });
  assert.equal(resolveRegistration(root).path, "AGENTS.md");
  assert.deepEqual(apply(plan(root), { map: false, backupRoot: backupRoot() }).todo, []);
});

test("建库：就地建图的不在建库时写登记（老板原有的文件各有各的写法，等升级检查再登记）", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-init-"));
  write(root, "客户资料/张总.md", "# 张总\n");
  runInit(root, { date: "2026-11-26", map: { "04-客户": "客户资料" } });
  assert.doesNotMatch(read(root, "01-AI协作/建库档案.md"), /## 我关注的|## 位置/);
  assert.equal(readMapping(root).classes.find((c) => c.type === "客户").folder, "客户资料", "照旧按目录对应推出来");
});

// ---------- 新结构：新建的库默认用它；状态三个阶段，叫法随老板 ----------
import { runInitNew, NEW_LAYERS } from "../init-new.mjs";
const initNumbered = (root, opts) => runInitNew(root, { ...opts, numbered: true });
const initCli = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "init.mjs"), ...args], { encoding: "utf8" });
const checkCli = (...args) => spawnSync(process.execPath, [join(SCRIPTS, "check.mjs"), ...args], { encoding: "utf8" });
const OBJ = (type, name, status, extra = "") => `---\n类型: ${type}\n名称: ${name}\n状态: ${status}\n更新: 2026-11-26\n确认: 待确认\n隐私: 内部\n来源: "[[99-原始材料/采访记录/2026-11-26-建库采访]]"\n---\n\n## 现在\n在等对方回话。\n\n## 下一步\n- [ ] 发报价 · 2026-11-30 · 我\n\n## 往来记录\n- 2026-11-26｜电话｜聊了预算；答应：无；来源：对话\n\n## 来源\n- 采访\n${extra}`;

test("兼容编号版：空文件夹显式 --numbered 建原骨架——八层加地图、总目录、档案；不带 v2 标记，不设协作层，不建助理", () => {
  const root = join(mkdtempSync(join(tmpdir(), "boss-kb-new-")), "林总的知识库");
  const dry = initCli(root, "--numbered", "--name", "林总", "--dry-run");
  assert.equal(dry.status, 0, dry.stderr);
  assert.ok(!existsSync(root), "预演什么都不建");
  const r = initCli(root, "--numbered", "--name", "林总", "--shop", "山野茶铺", "--date", "2026-11-26");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(root).sort(), ["00-收件箱", "01-关于我", "02-项目", "03-生意", "05-方法与资料", "10-客户", "90-日志与报告", "99-原始材料", "助理", "AGENTS.md", "CLAUDE.md", "README.md", "index.md"].sort());
  assert.deepEqual(NEW_LAYERS.map((l) => l.id), ["00-收件箱", "01-关于我", "02-项目", "03-生意", "05-方法与资料", "10-客户", "90-日志与报告", "99-原始材料"]);
  for (const l of NEW_LAYERS) assert.ok(existsSync(join(root, l.id, "README.md")), l.id);
  assert.ok(existsSync(join(root, "03-生意/产品与服务")), "生意这一层不拆，产品留在里面");
  const agents = read(root, "AGENTS.md");
  assert.doesNotMatch(agents, /老板知识库 v2/);
  assert.doesNotMatch(`${agents}${registered(root)}${read(root, "index.md")}`, /01-AI协作|01-关于我\/助理|你是谁这一页/, "不建助理；写入规矩里提到“记进助理的记忆”是约定 11.4");
  assert.ok(!existsSync(join(root, "01-关于我", "助理")));
  assert.ok(agents.includes(MAP_START) && agents.includes("林总") && agents.includes("山野茶铺"));
  assert.equal(detectKb(root).kind, "mapped");
});

test("新结构：建库时就登记好——项目、客户、产品（产品指到生意层里），工作台和升级检查都不用再问", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26" });
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, c.confirm, c.custom]), [["项目", "02-项目", "已确认", false], ["客户", "10-客户", "已确认", false], ["产品", "03-生意/产品与服务", "已确认", false]]);
  assert.deepEqual(Object.entries(m.positions).filter(([, p]) => p.from === "登记").map(([k, p]) => `${k}=${p.path}`), ["关于我=01-关于我", "助理=助理", "报告=90-日志与报告", "原件=99-原始材料", "收件箱=00-收件箱", `${LOG_KEY}=90-日志与报告/往来记录`]);
  const text = report(plan(root));
  assert.match(text, /^结论：(共认出 \d+ 件事[^。]*。)?已经整理好，没有要补的。/);
  assert.deepEqual(apply(plan(root), { backupRoot: backupRoot() }).todo, []);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
  assert.deepEqual(checkKnowledgeBase(root).warnings, [], "刚建好的空库不提醒“一个也没找到”");
});

test("新结构：只补缺的，不覆盖；已经是九层骨架的库照旧走旧的那一套；带 --v2 也建九层", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26" });
  const custom = "我改过的地图\n" + read(root, "AGENTS.md");
  write(root, "AGENTS.md", custom);
  rmSync(join(root, "10-客户"), { recursive: true });
  const again = runInitNew(root, { date: "2026-11-27" });
  assert.equal(read(root, "AGENTS.md"), custom);
  assert.deepEqual(again.created, ["10-客户", "10-客户/README.md"], "采访记录已经有了，不再多建一份空的");
  const old = mkdtempSync(join(tmpdir(), "boss-kb-old-"));
  assert.equal(initCli(old, "--v2", "--date", "2026-11-26").status, 0);
  assert.ok(resolveRegistration(old).path === "AGENTS.md" && existsSync(join(old, "04-客户")));
  assert.equal(initCli(old, "--date", "2026-11-26").status, 0, "再跑是给旧骨架补缺");
  assert.ok(!existsSync(join(old, "10-客户")) && !existsSync(join(old, "知识库档案.md")));
  assert.throws(() => initNumbered(old), /已经是按以前的九层骨架建的知识库/);
});

test("新结构：文件夹里原来就有资料——不动它们，提醒走梳理或升级检查", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  write(root, "客户资料/张总.md", "# 张总\n");
  const before = read(root, "客户资料/张总.md");
  const r = initNumbered(root, { date: "2026-11-26" });
  assert.equal(read(root, "客户资料/张总.md"), before);
  assert.ok(r.notes.some((n) => n.includes("客户资料") && n.includes("检查一下我的知识库")));
});

test("状态三个阶段：老板用自己的叫法，登记了阶段就认；没登记的归未归类并提醒；想加状态加一行就行", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26" });
  write(root, "10-客户/云杉物流.md", OBJ("客户", "云杉物流", "合作中"));
  write(root, "10-客户/松果设计.md", OBJ("客户", "松果设计", "报价中"));
  write(root, "10-客户/远山茶业.md", OBJ("客户", "远山茶业", "已流失"));
  let c = readMapping(root).classes.find((x) => x.type === "客户");
  assert.deepEqual(listObjects(root, c).map((o) => `${o.name}:${o.raw}:${o.status}`), ["云杉物流:合作中:进行中", "松果设计:报价中:未归类", "远山茶业:已流失:未归类"]);
  assert.ok(checkKnowledgeBase(root).warnings.some((w) => w.includes("状态“报价中”还不知道算哪个阶段")));
  // 升级检查会照常见叫法提一个阶段，请老板确认
  const p = plan(root);
  assert.deepEqual(cls(p, "客户").statusMap, {}, "已经登记的类不自己改登记");
  // 老板说了：报价中算未开始，已流失算已结束 → 在登记里加一行对照
  editRegistration(root, registered(root).replace("| 客户 | 10-客户 | 已确认 |  |  |  |  |", "| 客户 | 10-客户 | 已确认 |  |  |  | 报价中=未开始；已流失=已结束 |"));
  c = readMapping(root).classes.find((x) => x.type === "客户");
  assert.deepEqual(listObjects(root, c).map((o) => o.status), ["进行中", "未开始", "已结束"], "默认叫法（合作中）照样认");
  assert.deepEqual(readMapping(root).problems, []);
  editRegistration(root, registered(root).replace("报价中=未开始", "报价中=快成了"));
  assert.ok(readMapping(root).problems.some((x) => x.includes("右边要写三个阶段之一")));
});

test("状态三个阶段：常见叫法怎么归——潜在的算未开始；在谈算进行中；搁着、暂停算已结束；取消、流失、做成了算已结束", () => {
  const root = kb({});
  // 升级检查每类只抽 12 份看叫法，这里正好 12 种
  const names = { 潜在: "未开始", 意向: "未开始", 报价中: "未开始", 待签约: "未开始", 进行中: null, 交付中: "进行中", 沉默: "进行中", 暂停: "已结束", waiting: "已结束", 已完成: "已结束", 取消: "已结束", 已流失: "已结束" };
  Object.keys(names).forEach((v, i) => write(root, `项目库/甲${i}/项目总览.md`, `---\nstatus: ${v}\n---\n`));
  const got = cls(plan(root), "项目").statusMap;
  for (const [v, phase] of Object.entries(names)) if (phase) assert.equal(got[v], phase, v);
  assert.equal(got.进行中, undefined, "默认叫法本来就认得，不用写对照");
  const neg = kb({});
  ["未完成", "未成交", "不合作"].forEach((v, i) => write(neg, `项目库/乙${i}/项目总览.md`, `---\nstatus: ${v}\n---\n`));
  assert.deepEqual(cls(plan(neg), "项目").unmapped.sort(), ["不合作", "未完成", "未成交"].sort(), "带“未、不”的否定说法不猜，问老板");
});

test("新结构：建库收尾的体检结论——还没到、工作台能跑、标准版三档", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26", name: "林总", how: "采访" });
  const line = () => checkCli(root, "--stage", "quick", "--brief").stdout.trim();
  assert.match(line(), /^体检结论：还没到“工作台能跑”，差：.*关于我.*类型画像.*老板最关心.*还没有一个项目、客户或产品/);
  write(root, "01-关于我/基本情况.md", "---\n类型: 关于我\n---\n卖茶的。\n");
  write(root, "10-客户/云杉物流.md", OBJ("客户", "云杉物流", "合作中"));
  editRegistration(root, registered(root).replace("（第 2 题后填：主类型 + 叠加）", "电商品牌：卖茶。").replace("1. （第 10 题后填）", "1. 今天该回访谁。"));
  assert.match(line(), /^体检结论：工作台能跑，标准版还差：至少 1 个产品；至少 1 份方法或判断；梳理或采访记录里还没有你的原话。$/);
  write(root, "03-生意/产品与服务/团购礼盒.md", OBJ("产品", "团购礼盒", "在卖"));
  write(root, "05-方法与资料/报价/判断样本.md", "---\n类型: 判断样本\n---\n低于两万不接。\n");
  write(root, "99-原始材料/采访记录/2026-11-26-建库采访.md", `${read(root, "99-原始材料/采访记录/2026-11-26-建库采访.md")}\n问：你卖什么？\n答：卖茶，主要是企业团购。\n`);
  write(root, "AGENTS.md", read(root, "AGENTS.md").replace(/<[^<>\n!-][^<>\n]{0,30}>/g, "已填"));
  assert.equal(line(), "体检结论：标准版建好了。");
});

test("新结构：库外写——客户、项目的往来记在各自文件里；发现加在“待确认的发现”；别的照旧不能动", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26" });
  write(root, "10-客户/云杉物流.md", OBJ("客户", "云杉物流", "合作中"));
  write(root, "10-客户/老文件.md", "# 以前随手记的，没有开头\n");
  const r = find(root);
  assert.match(r.format, /^老板知识库/);
  const own = can(root, "10-客户/云杉物流.md");
  assert.equal(own.ok, true);
  assert.match(own.why, /只在“往来记录”这一节最后一行后面加一行/);
  assert.equal(can(root, "10-客户/老文件.md").ok, false, "开头没写类型的是老板原有的文件，不往里写");
  assert.equal(can(root, "00-收件箱/2026-11-26-交接.md").ok, true);
  assert.equal(can(root, "90-日志与报告/待确认的发现.md").ok, false, "还没有这份文件，库外不新建");
  write(root, "90-日志与报告/待确认的发现.md", "---\n类型: 发现清单\n---\n");
  assert.equal(can(root, "90-日志与报告/待确认的发现.md").ok, true);
  for (const f of ["知识库档案.md", "AGENTS.md", "index.md", "10-客户/README.md", "01-关于我/基本情况.md", "10-客户/新客户.md"]) assert.equal(can(root, f).ok, false, f);
});

test("新结构：说明文件里写了骨架、旧名字对到哪、状态三个阶段；核心规矩和写前检查用同一个判断", () => {
  const doc = readFileSync(join(SCRIPTS, "..", "references", "新结构.md"), "utf8");
  for (const s of ["工作/<领域>/<事项>/", "客户/<名称>/", "规范", "data/原始资料", "--numbered", "知识库档案.md", "未开始、进行中、已结束", "01-AI协作/建库档案.md", "04-客户/<分组>/<名称>.md", "--stage quick"]) assert.ok(doc.includes(s), s);
  const skill = readFileSync(join(SCRIPTS, "..", "SKILL.md"), "utf8");
  assert.ok(skill.includes("references/新结构.md"));
  for (const t of [skill, doc]) assert.ok(t.includes("帮我建一个空的知识库") && t.includes("不采访"), "只要空库的那句话要认，而且不走采访");
  const rules = readFileSync(join(SCRIPTS, "mine-skill.mjs"), "utf8");
  assert.ok(rules.includes("开头写着“格式: 老板知识库/3”的知识库") && rules.includes("这一类写着“可写”的"), "和库外写前检查同一个判断：只有新骨架建的库才直接往对象文件里记");
});

// ---------- 第三轮审查找到的 ----------
test("以前写的登记（状态对照右边是“在谈、搁着、合作中”这些状态名）照样认：换算成阶段，升级检查提议改写，不报错", () => {
  const root = kb({ "知识库档案.md": PROFILE("| 项目 | 项目库 | 已确认 | */项目总览.md | 上一级文件夹名 | status | active=进行中；waiting=搁着；completed=已结束 |\n| 客户 | 客户 | 已确认 |  |  | stage | 成交交付=合作中；洽谈=在谈；流失=沉默 |"), "项目库/甲/项目总览.md": "---\nstatus: waiting\n---\n", "客户/张三.md": "---\nstage: 洽谈\n---\n" });
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.classes[0].statusMap, { active: "进行中", waiting: "已结束", completed: "已结束" });
  assert.deepEqual(m.classes[1].statusMap, { 成交交付: "进行中", 洽谈: "进行中", 流失: "进行中" }, "按现在的默认叫法换算（沉默算进行中）");
  assert.deepEqual(listObjects(root, m.classes[1]).map((o) => o.status), ["进行中"]);
  const p = plan(root);
  assert.ok(report(p).includes("把我认的（见下面“我是这样认的”）写成登记"), "登记里还是旧写法：提议改写成阶段");
  apply(p, { map: false, backupRoot: backupRoot() });
  assert.match(registered(root), /waiting=已结束/);
  assert.ok(checkKnowledgeBase(root).errors.length === 0);
});

test("建库分流：九层骨架的库缺了建库档案也不叠建新骨架；新骨架的库带以前的参数直接报错，不叠建九层", () => {
  const old = mkdtempSync(join(tmpdir(), "boss-kb-old-"));
  assert.equal(initCli(old, "--v2", "--date", "2026-11-26").status, 0);
  const entry = read(old, "AGENTS.md");
  const section = registrationSection(entry);
  write(old, "AGENTS.md", entry.slice(0, section.start) + entry.slice(section.end));
  assert.equal(initCli(old, "--date", "2026-11-26").status, 0);
  assert.equal(resolveRegistration(old).path, "AGENTS.md", "在原有九层地图内补回登记");
  assert.ok(!existsSync(join(old, "10-客户")) && !existsSync(join(old, "知识库档案.md")));
  const fresh = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(fresh, { date: "2026-11-26" });
  const before = readdirSync(fresh).sort();
  for (const flag of ["--update-agents", "--obsidian", "--v2", "--plain"]) {
    const r = initCli(fresh, flag, "--dry-run");
    assert.equal(r.status, 1, flag);
    assert.match(r.stderr, /新结构的知识库/);
  }
  assert.deepEqual(readdirSync(fresh).sort(), before);
  const theirs = kb({ "知识库档案.md": "# 我自己写的档案\n" });
  assert.throws(() => initNumbered(theirs), /不是新骨架写的/);
});

test("库外写：开头写着“类型: 客户”的老板原件，只有新骨架建的库才放行往里记；老板自己的结构照旧只读", () => {
  const root = kb({ "知识库档案.md": "## 我关注的\n\n| 类型 | 文件夹 | 确认 |\n|---|---|---|\n| 客户 | 客户 | 已确认 |\n", "客户/张三.md": "---\n类型: 客户\n状态: 在谈\n---\n\n## 往来记录\n" });
  const c = can(root, "客户/张三.md");
  assert.equal(c.ok, false);
  assert.match(c.why, /只读/);
  assert.doesNotMatch(find(root).how, /记在各自文件/);
});

test("体检结论只给新骨架、只在 --stage quick；采访记录带 BOM、\\r\\n 换行的不误判成有原话", () => {
  const theirs = kb({ "知识库档案.md": "## 我关注的\n\n| 类型 | 文件夹 | 确认 |\n|---|---|---|\n| 客户 | 客户 | 已确认 |\n", "客户/张三.md": "# 张三\n" });
  assert.equal(checkKnowledgeBase(theirs, { stage: "quick" }).conclusion, undefined);
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26", how: "采访" });
  assert.equal(checkKnowledgeBase(root, { stage: "connect" }).conclusion, undefined);
  const f = "99-原始材料/采访记录/2026-11-26-建库采访.md";
  write(root, f, `﻿${read(root, f).replace(/\n/g, "\r\n")}`);
  assert.doesNotMatch(checkKnowledgeBase(root, { stage: "quick" }).conclusion, /标准版建好了/);
  assert.match(checkKnowledgeBase(root, { stage: "quick" }).conclusion, /还没到/);
});

test("建库：要建的位置上是同名文件、链接到库外的文件夹——整体不做，不留建了一半的骨架；重跑不多出空的采访记录", { skip: process.platform === "win32" }, () => {
  const a = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  writeFileSync(join(a, "02-项目"), "我的一个文件\n");
  assert.throws(() => initNumbered(a), /不是文件夹/);
  assert.deepEqual(readdirSync(a), ["02-项目"]);
  const b = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  const outside = mkdtempSync(join(tmpdir(), "boss-kb-外面-"));
  symlinkSync(outside, join(b, "00-收件箱"));
  assert.throws(() => initNumbered(b), /外面|链接/);
  assert.deepEqual(readdirSync(outside), []);
  const c = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(c, { date: "2026-11-26", how: "采访" });
  initNumbered(c, { date: "2026-11-30", how: "采访" });
  assert.deepEqual(readdirSync(join(c, "99-原始材料/采访记录")), ["2026-11-26-建库采访.md"]);
});

test("猜阶段：否定的、带“成功”的不猜；关闭、终止算已结束；跟进算未开始；开发、上线、won 算进行中；constructor 这类不出怪值", () => {
  const root = kb({});
  const want = { 待完成: null, 暂不合作: null, 无意向: null, 签约成功: null, 已关闭: "已结束", 终止: "已结束", 跟进中: "未开始", 开发中: "进行中", 已上线: "进行中", won: "进行中", 待开始: "未开始", 废弃: "已结束" };
  Object.keys(want).forEach((v, i) => write(root, `项目库/丙${i}/项目总览.md`, `---\nstatus: ${v}\n---\n`));
  const c = cls(plan(root), "项目");
  for (const [v, phase] of Object.entries(want)) assert.equal(c.statusMap[v] ?? null, phase, v);
  for (const v of ["constructor", "toString", "__proto__"]) assert.deepEqual(objectStatus({ 状态: v }, { type: "客户", statusField: "状态", statusMap: {} }), { raw: v, status: UNSORTED }, v);
});

test("升级检查：别人模板建的“六类资产库”——老板说明书认成关于我，正在做的事认成项目，客户需求库认成客户", () => {
  const root = kb({ "1-老板说明书/我是谁.md": "# 我是谁\n", "2-产品库/茶礼盒.md": "# 茶礼盒\n", "3-客户需求库/张总.md": "# 张总\n", "3-客户需求库/李总.md": "# 李总\n", "7-正在做的事/官网改版.md": "# 官网改版\n", "8-杂/a.md": "随手记\n" });
  rmSync(join(root, "AGENTS.md"));
  const p = plan(root);
  assert.equal(pos(p, "关于我").path, "1-老板说明书");
  assert.deepEqual([cls(p, "项目").folder, cls(p, "项目").count], ["7-正在做的事", 1]);
  assert.deepEqual([cls(p, "客户").folder, cls(p, "客户").count], ["3-客户需求库", 2]);
  assert.deepEqual([cls(p, "产品").folder, cls(p, "产品").count], ["2-产品库", 1]);
  assert.match(report(p), /新建一份 AGENTS\.md，说明各样东西在哪/);
});

// ---------- 虚构示例：花艺工作室（六类资产库） ----------
test("实测：客户在子文件夹里一家一份、顶层是原话集和成交反馈；产品库里有价格表——汇总不算对象，列出来问", () => {
  const root = kb({
    "3-客户需求库/企业客户/云杉物流.md": "# 云杉物流\n\n## 当前状态\n有点悬\n", "3-客户需求库/企业客户/松果设计.md": "# 松果设计\n\n## 当前状态\n去年合作过今年没续\n",
    "3-客户需求库/客户原话集.md": "# 原话集\n", "3-客户需求库/成交反馈.md": "# 反馈\n",
    "2-产品库/春季花束.md": "# 春季花束\n", "2-产品库/节日花礼.md": "# 节日花礼\n", "2-产品库/价格表.md": "| 产品 | 价格 |\n",
    "7-正在做的事/仓库续租.md": "# 续租\n状态：已完成\n", "7-正在做的事/季度款.md": "# 季度款\n状态：暂停\n", "7-正在做的事/年末企业礼盒.md": "# 礼盒\n- 状态：报了价没回\n", "7-正在做的事/新店选址.md": "# 选址\n",
  });
  const p = plan(root);
  assert.equal(cls(p, "客户").count, 2);
  assert.equal(cls(p, "产品").count, 2);
  const text = report(p);
  assert.match(text, /这几份我当成资料，没算成一个个对象：客户原话集、成交反馈、价格表/);
  assert.match(text, /^登记好以后，工作台上能用的：“我关注的”（项目、客户、产品）、报告页、驾驶舱里“要你确认的资料”。/m, "说清补了有什么用：默认新建的报告、收件箱也算上");
  assert.match(text, /报告放在 90-日志与报告——[^\n]*；收件箱放在 00-收件箱——[^\n]*。放这里是因为你最外层的文件夹带编号，跟着编号放在最外层。/, "带编号的库跟着编号，理由只说一次");
  const fills = Object.fromEntries(cls(p, "项目").fills.map((f) => [f.rel.split("/").pop(), f.value]));
  assert.deepEqual(fills, { "季度款.md": "暂停", "年末企业礼盒.md": "报了价没回", "仓库续租.md": "已完成", "新店选址.md": "" });
  assert.deepEqual([cls(p, "项目").statusMap.暂停, cls(p, "项目").statusMap.已完成, cls(p, "项目").statusMap.报了价没回], ["已结束", "已结束", "未开始"]);
  assert.match(text, /拿不准算哪个阶段：[\s\S]*云杉物流（[^\n]*原文“有点悬”）；松果设计（[^\n]*原文“去年合作过今年没续”）/);
  assert.match(text, /可以直接回一句：“都按你说的办，云杉物流算进行中，松果设计算已结束。”（云杉物流还没说结束，松果设计原文说已经没续了；照你的实际情况改。）/, "拿不准的按原文各给一个倾向，说明依据");
  assert.equal(cls(p, "客户").fills.find((f) => f.rel.endsWith("云杉物流.md")).value, "", "一句话的判断不替老板填");
  assert.doesNotMatch(text, /相对日期|负责人|期限/);
  // 照着正文补上状态以后，工作台按阶段分得出来
  apply(p, { accept: new Set(["补状态-项目"]), map: false, backupRoot: backupRoot() });
  const m = readMapping(root);
  assert.deepEqual(listObjects(root, m.classes.find((c) => c.type === "项目")).map((o) => `${o.name}:${o.status}`).sort(), ["仓库续租:已结束", "季度款:已结束", "年末企业礼盒:未开始", "新店选址:没标"]);
  assert.equal(listObjects(root, m.classes.find((c) => c.type === "客户")).length, 2);
});

test("实测：升级检查的说明写明——一定先跑脚本、第一屏原样给、不加无关建议、数错了不悄悄纠正、只看当前文件夹", () => {
  const doc = readFileSync(join(SCRIPTS, "..", "references", "升级检查.md"), "utf8");
  for (const t of ["一定先跑脚本", "第一屏原样给老板", "另外还有 N 处和这次无关的小问题，想听再说", "不悄悄纠正", "不去翻别的对话", "原话集", "报了价没回"]) assert.ok(doc.includes(t), t);
});

// ---------- 虚构示例：晴川花艺（按一次实测的问题改写，人物和客户都是虚构的） ----------
import { statusFromText } from "../upgrade.mjs";
const QINGCHUAN = {
  "1-老板说明书/老板故事.md": "# 我的故事\n", "2-产品库/主营产品-办公室鲜花月订.md": "# 办公室鲜花月订\n每周一束。\n", "2-产品库/主营产品-活动花艺.md": "# 活动花艺\n", "2-产品库/引流产品-插花体验课.md": "# 体验课\n", "2-产品库/价格表.md": "| 产品 | 价格 |\n",
  "3-客户需求库/企业客户/远帆设计.md": "# 远帆设计\n在合作。\n每周送一次花。\n", "3-客户需求库/企业客户/明澈口腔.md": "# 明澈口腔\n在合作。\n", "3-客户需求库/企业客户/拾页书店.md": "# 拾页书店\n有点悬，店长说年底可能不续了\n",
  "3-客户需求库/企业客户/汇川联合办公.md": "# 汇川\n没谈成。报了价没回。\n", "3-客户需求库/企业客户/南巷咖啡.md": "# 南巷咖啡\n去年合作过 4 个月，今年 3 月没续。\n",
  "3-客户需求库/客户原话集.md": "# 原话\n", "3-客户需求库/成交反馈.md": "# 反馈\n", "3-客户需求库/未成交记录.md": "# 未成交\n", "3-客户需求库/评论区痛点.md": "# 痛点\n",
  "4-素材案例库/客户案例.md": "# 案例\n", "4-素材案例库/失败经验.md": "# 失败\n",
  "7-正在做的事/体验课交给小舟.md": "# 体验课交给小舟\n小舟来带。\n进行中。\n", "7-正在做的事/季度款要不要出.md": "# 季度款\n先放着，等过完年再说。暂停。\n",
  "7-正在做的事/年末企业礼盒.md": "# 年末企业礼盒\n要在 12 月 20 号前做完\n接下来：周三回、周五给方案\n", "7-正在做的事/仓库续租.md": "# 续租\n已经弄完了。\n",
};

test("实测：状态从正文的口语里读——资料里有的不再问，只问真拿不准的", () => {
  const cases = [["项目", "进行中。", "进行中"], ["项目", "先放着，等过完年再说。暂停。", "已结束"], ["项目", "已经弄完了。", "已结束"], ["项目", "要在 12 月 20 号前做完\n接下来：定花材", "进行中"],
    ["客户", "在合作。", "进行中"], ["客户", "没谈成。报了价没回。", "未开始"], ["客户", "去年合作过 4 个月，今年 3 月没续。", null], ["客户", "有点悬，店长说年底可能不续了", null], ["产品", "价格 3000 起", undefined]];
  for (const [type, text, phase] of cases) {
    const r = statusFromText(type, `# 标题\n${text}\n`);
    if (phase === undefined) assert.equal(r, null, text);
    else if (phase === null) assert.equal(r.unsure, true, text);
    else assert.equal(r.phase, phase, text);
  }
});

test("虚构示例：晴川花艺——客户只认企业客户/ 里的 5 家，汇总和资料不算；第一屏把建空文件夹单独列问，带一句推荐回答", () => {
  const root = kb(QINGCHUAN);
  rmSync(join(root, "AGENTS.md"));
  const p = plan(root);
  assert.deepEqual([cls(p, "项目").count, cls(p, "客户").count, cls(p, "产品").count], [4, 5, 3]);
  assert.deepEqual(cls(p, "客户").patterns, ["企业客户/*.md"]);
  assert.equal(cls(p, "案例"), undefined, "素材案例库不登记成案例");
  const text = report(p, { full: true });
  const first = text.slice(0, text.indexOf("—— 下面是明细"));
  assert.match(first, /这几份我当成资料，没算成一个个对象：客户原话集、成交反馈、未成交记录、评论区痛点、价格表/);
  assert.match(first, /体验课交给小舟：“进行中” → 进行中[\s\S]*季度款要不要出：“暂停” → 已结束/);
  assert.match(first, /仓库续租：“弄完了” → 已结束/);
  assert.match(first, /汇川联合办公：“报了价没回” → 未开始/);
  assert.match(first, /没写，先按“在卖”/, "产品没写的默认在卖，不逐个问");
  const qs = first.slice(first.indexOf("要你定的：")).split("\n").filter((l) => /^\d+\. /.test(l));
  assert.equal(qs.length, 4, qs.join("\n"));
  assert.match(qs[0], /拿不准算哪个阶段：南巷咖啡（[^\n]*原文“去年合作过 4 个月，今年 3 月没续”）；拾页书店（[^\n]*原文“有点悬，店长说年底可能不续了”）/);
  assert.match(first, /可以直接回一句：“都按你说的办，南巷咖啡算已结束，拾页书店算进行中。”/);
  assert.doesNotMatch(first, /\[|草案|脚本|相对日期|负责人/);
});

test("实测：老板回“都按你说的办，拾页书店、南巷咖啡算进行中”——--set 带进去，只补对象文件开头标准字段；汇总资料和草案里过期的 fills 都不碰", () => {
  const root = kb(QINGCHUAN);
  rmSync(join(root, "AGENTS.md"));
  const before = Object.fromEntries(["3-客户需求库/未成交记录.md", "3-客户需求库/评论区痛点.md", "2-产品库/价格表.md"].map((f) => [f, read(root, f)]));
  // AI 改草案时留着的旧 fills（指到汇总资料上的）也不会被写
  const draft = JSON.parse(cli(root, "--json").stdout);
  cls(draft, "客户").fills = [{ rel: "3-客户需求库/未成交记录.md", value: "在合作" }];
  const file = join(mkdtempSync(join(tmpdir(), "boss-kb-plan-")), "草案.json");
  writeFileSync(file, JSON.stringify(draft));
  const r = cli(root, "--plan", file, "--write", "--accept", "all", "--set", "拾页书店=进行中,南巷咖啡=进行中");
  assert.equal(r.status, 0, r.stdout);
  for (const [f, t] of Object.entries(before)) assert.equal(read(root, f), t, f);
  assert.match(read(root, "3-客户需求库/企业客户/拾页书店.md"), /^---\n[\s\S]*?\n状态: 进行中\n[\s\S]*?\n---\n/);
  assert.match(read(root, "7-正在做的事/季度款要不要出.md"), /^---\n[\s\S]*?\n状态: 暂停\n[\s\S]*?\n---\n/);
  assert.match(read(root, "2-产品库/引流产品-插花体验课.md"), /^---\n[\s\S]*?\n状态: 在卖\n[\s\S]*?\n---\n/);
  const m = readMapping(root);
  assert.deepEqual(listObjects(root, m.classes.find((c) => c.type === "客户")).map((o) => `${o.name}:${o.status}`).sort(), ["南巷咖啡:进行中", "拾页书店:进行中", "明澈口腔:进行中", "汇川联合办公:未开始", "远帆设计:进行中"]);
  const agents = read(root, "AGENTS.md");
  assert.match(agents, /除了升级检查时我同意补的开头字段，AI 只读不改/);
  assert.match(agents, /成果放在对象自己的成果文件夹/);
  assert.doesNotMatch(guide(root), /先列给我看，我确认再写/);
  assert.doesNotMatch(guide(root), /原件/, "原件用到时再建，那段里不提（约定 11.1）");
  assert.match(agents, /报了价没回算未开始/, "状态写的是老板自己的说法");
  assert.doesNotMatch(agents, /沉默|筹备|搁着/, "不列我们的默认叫法");
  assert.doesNotMatch(agents, /产品的新往来记在各自文件/, "老板自己的文件，写法和默认一样也只读");
});

// ---------- 约定 v0.9 第 11 节 ----------
test("约定 11.1：升级检查不问、不建原件文件夹；登记默认位置，用到时再建", () => {
  const root = kb({ "客户/张总.md": "# 张总\n在合作。\n" });
  const p = plan(root);
  assert.equal(pos(p, "原件").state, "用到时再建");
  assert.ok(!p.items.some((i) => i.id === "建-原件"));
  const first = report(p).slice(0, report(p).indexOf("—— 下面是明细"));
  assert.match(first, /来源：没有原件，不补/);
  assert.doesNotMatch(first, /建原件|建.*99-原始材料|原件现在没有/);
  apply(plan(root), { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.ok(!existsSync(join(root, "99-原始材料")));
  assert.equal(readMapping(root).positions.原件.path, "原始材料", "不带编号的库，预留原件位置也不带编号");
  assert.doesNotMatch(guide(root), /原件/);
  assert.deepEqual(checkKnowledgeBase(root).errors, []);
});

test("约定 11.2：升级检查和新建空库建出来的空文件夹各放一份三行以内的说明；说明不会被认成对象", () => {
  const root = kb({ "客户/张总.md": "# 张总\n" });
  apply(plan(root), { accept: new Set(["all", "建-收件箱", "建-报告"]), backupRoot: backupRoot() });
  for (const d of ["收件箱", "日志与报告"]) {
    const t = read(root, `${d}/README.md`);
    assert.ok(t.trim().split("\n").length <= 3, d);
    assert.match(t, /工作台/);
  }
  assert.match(read(root, "收件箱/README.md"), /要你确认的资料/);
  const fresh = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(fresh, { date: "2026-11-26" });
  for (const l of NEW_LAYERS) assert.ok(read(fresh, `${l.id}/README.md`).trim().split("\n").length <= 3, l.id);
  assert.match(read(fresh, "10-客户/README.md"), /对应工作台“我关注的”里的客户/);
  const m = readMapping(fresh);
  for (const c of m.classes) assert.equal(listObjects(fresh, c).length, 0, `${c.type} 的说明不算对象`);
  write(fresh, "02-项目/甲/README.md", "---\n类型: 项目\n名称: 甲\n状态: 进行中\n---\n");
  assert.deepEqual(listObjects(fresh, m.classes[0]).map((o) => o.name), ["甲"], "文件夹里的 README 是这个对象本身，照认");
});

test("约定 11.3：草稿直接存，记偏好、改记录仍要确认——地图、核心规矩、新库的 AGENTS.md 都这么写", () => {
  const fresh = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(fresh, { date: "2026-11-26" });
  const rules = readFileSync(join(SCRIPTS, "mine-skill.mjs"), "utf8");
  assert.match(read(fresh, "AGENTS.md"), /成果文件夹 \| output/);
  for (const t of [rules]) {
    assert.match(t, /稿子、报价这类草稿|方案、报价、稿子/);
    assert.match(t, /不用问/);
    assert.match(t, /说“确认”(再|才)写/);
  }
});

test("预览就是都同意时要写下的全文；补进去的叫法写进状态对照；备份位置写在最前面", () => {
  const root = kb(QINGCHUAN);
  rmSync(join(root, "AGENTS.md"));
  const preview = cli(root).stdout;
  const block = preview.slice(preview.indexOf(MAP_START), preview.indexOf(MAP_END) + MAP_END.length);
  const r = cli(root, "--write", "--accept", "all", "--set", "拾页书店=进行中,南巷咖啡=已结束");
  assert.equal(r.status, 0, r.stdout);
  assert.equal(guide(root), block.trim(), "写进去的和预览一字不差");
  assert.match(registered(root), /\| 产品 \| 2-产品库 \| 待确认 \|  \|  \|  \| 在卖=进行中 \|/);
  assert.match(r.stdout.split("\n")[1], /^改之前的原文件都备份了，在：.+（要恢复哪份/, "第二行就说备份在哪");
});

// ---------- 约定 11.4 ----------
test("约定 11.4：“帮我记住……”确认后直接记进助理的记忆或协作偏好；草稿存进客户或项目旁边；收件箱只放两种", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26" });
  write(root, "10-客户/远帆设计.md", OBJ("客户", "远帆设计", "合作中"));
  write(root, "02-项目/春季团购/README.md", OBJ("项目", "春季团购", "进行中"));
  // 没有助理：偏好记进 01-关于我/协作偏好.md（没有就新建）
  assert.match(can(root, "01-关于我/协作偏好.md").why, /可以新建：协作偏好/);
  write(root, "01-关于我/协作偏好.md", "---\n类型: 协作偏好\n---\n");
  assert.match(can(root, "01-关于我/协作偏好.md").why, /末尾加一行/);
  assert.equal(can(root, "01-关于我/基本情况.md").ok, false, "“关于我”里别的文件照旧不在库外改");
  // 有助理：登记了助理位置、助理有 MEMORY.md 的，记进去
  editRegistration(root, registered(root).replace("| 助理 | 助理 |", "| 助理 | 01-关于我/助理 |"));
  write(root, "01-关于我/助理/总助-小茶/MEMORY.md", "# 记忆\n");
  assert.match(can(root, "01-关于我/助理/总助-小茶/MEMORY.md").why, /- <今天的日期>｜<要记住的规矩>；<为什么>/);
  assert.equal(can(root, "01-关于我/助理/总助-小茶/SOUL.md").ok, false);
  assert.equal(can(root, "01-关于我/助理/分身-老林/MEMORY.md").ok, false, "还没有的助理不在这里建");
  // 草稿：客户旁边的 草稿/，或一个对象一个文件夹的放它自己的文件夹里
  assert.match(can(root, "10-客户/草稿/远帆设计-2026-11-26-报价.md").why, /可以新建：客户的草稿/);
  assert.match(can(root, "02-项目/春季团购/春季团购-2026-11-26-方案.md").why, /可以新建：项目的草稿/);
  assert.equal(can(root, "10-客户/远帆设计-报价.md").ok, false, "不直接放在客户那一层，免得被当成一个客户");
  write(root, "10-客户/草稿/远帆设计-2026-11-26-报价.md", "---\n类型: 草稿\n关于: \"[[10-客户/远帆设计]]\"\n确认: 待确认\n---\n");
  assert.equal(listObjects(root, readMapping(root).classes.find((c) => c.type === "客户")).length, 1, "草稿不算客户");
  // 旧的九层骨架也一样
  const old = mkdtempSync(join(tmpdir(), "boss-kb-old-"));
  assert.equal(initCli(old, "--v2", "--date", "2026-11-26").status, 0);
  assert.match(can(old, "01-AI协作/协作偏好.md").why, /协作偏好/);
  assert.match(can(old, "04-客户/草稿/云杉物流-2026-11-26-方案.md").why, /草稿/);
});

test("约定 11.4：核心规矩、全局规则那段、我的知识库、库外读写都写着同一套——不进收件箱、收件箱只放两种、草稿直接存、不提内部名字", async () => {
  const { buildBlock } = await import("../access-lib.mjs");
  const { CORE_RULES, buildMineFiles } = await import("../mine-skill.mjs");
  const block = buildBlock("/Users/lin/知识库");
  for (const t of [block, CORE_RULES, buildMineFiles("/Users/lin/知识库")["SKILL.md"], readFileSync(join(SCRIPTS, "..", "references", "库外读写.md"), "utf8")]) {
    assert.match(t, /不放收件箱/);
    assert.match(t, /方案、报价、稿子/);
  }
  assert.match(block, /不提工具和流程的名字/);
  assert.match(CORE_RULES, /不提工具和流程的名字（比如“boss-kb”“库外写入流程”）/);
  assert.doesNotMatch(block, /要不要记到知识库/);
});

// ───────────── 先梳理再搭（2026-11-26 A梦 定）：架子按老板实际在管的几类搭，类型库里没有的可以自己登记一类 ─────────────
import { parseFocus as parseInputFocus } from "../init-new.mjs";
const parseFocus = raw => parseInputFocus(raw, true);

test("先梳理再搭：--focus 只建老板在管的几类——学员是自己的一类（11-学员，状态对照照登），不管客户就不建 10-客户；登记读得通，体检按这几类下结论", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  const r = initNumbered(root, { date: "2026-11-26", name: "周老师", focus: "学员|11-学员|报名=未开始；在读=进行中；结业=已结束,作品" });
  assert.equal(r.how, "梳理");
  assert.ok(existsSync(join(root, "11-学员/README.md")) && existsSync(join(root, "12-作品/README.md")));
  assert.ok(!existsSync(join(root, "10-客户")) && !existsSync(join(root, "03-生意/产品与服务")), "没说管客户、产品，就不建");
  assert.ok(!existsSync(join(root, "99-原始材料/采访记录")), "梳理建库不先放空的采访记录");
  const m = readMapping(root);
  assert.deepEqual(m.problems, []);
  assert.deepEqual(m.classes.map((c) => [c.type, c.folder, Boolean(c.customType)]), [["项目", "02-项目", false], ["学员", "11-学员", true], ["作品", "12-作品", false]]);
  const profile = registered(root);
  assert.match(profile, /\n建库方式: 梳理进行中\n/);
  assert.match(profile, /\| 学员 \| 11-学员 \| 已确认 \|  \|  \|  \| 报名=未开始；在读=进行中；结业=已结束 \|/);
  assert.match(profile, /## 信息渠道\n\n\| 渠道 \| 怎么接 \| 范围 \| 上次取到 \| 多久取一次 \| 不取什么 \|/);
  assert.match(profile, /## 报告\n\n\| 报告 \| 开关 \| 什么时候出 \|\n\|---\|---\|---\|\n\| 日报 \| 关 \|[^\n]*\n\| 周报 \| 开 \|/);
  const agents = read(root, "AGENTS.md");
  assert.match(agents, /\| 学员 \| 11-学员 \|/);
  assert.ok(agents.includes("学员：在 `11-学员`") && agents.includes("报名算未开始；在读算进行中；结业算已结束"));
  assert.doesNotMatch(agents, /10-客户/);
  assert.match(read(root, "index.md"), /## 学员\n/);
  write(root, "11-学员/小米.md", OBJ("学员", "小米", "在读"));
  write(root, "11-学员/阿青.md", OBJ("学员", "阿青", "休学"));
  const cls = readMapping(root).classes.find((c) => c.type === "学员");
  assert.deepEqual(listObjects(root, cls).map((o) => `${o.name}:${o.status}`), ["小米:进行中", "阿青:未归类"]);
  const w = checkKnowledgeBase(root).warnings;
  assert.ok(w.some((x) => x.startsWith("学员有 1 个的状态对不上（休学）")), w.join("\n"));
  const c = checkKnowledgeBase(root, { stage: "quick" }).conclusion;
  assert.doesNotMatch(c, /还没有一个/, "有一个学员就算有了对象");
  assert.doesNotMatch(c, /产品/, "不管产品的不要求产品");
  assert.ok(report(plan(root)).startsWith("结论：共认出 2 件事：2 个学员。已经整理好，没有要补的。"), report(plan(root)));
});

test("先梳理再搭：--focus 写错的都说清楚——自己的一类没写状态对照、状态对到没有的阶段、项目换文件夹、占了固定层、重名、保留的名字", () => {
  assert.throws(() => parseFocus("学员"), /自己的一类.*要写它有哪几种状态/);
  assert.throws(() => parseFocus("学员|11-学员|在读=学习中"), /右边要写三个阶段之一/);
  assert.throws(() => parseFocus("项目|06-项目"), /项目固定放在 02-项目/);
  assert.throws(() => parseFocus("作品|05-方法与资料"), /不能用/);
  assert.throws(() => parseFocus("作品,作品"), /写了两次/);
  assert.throws(() => parseFocus("收件箱|11-收件箱|有=进行中"), /保留的名字/);
  assert.throws(() => parseFocus("达人|达人库|合作=进行中"), /从 11- 起编号/);
  assert.throws(() => parseFocus("供应商|11-供应商|在合作=进行中"), /在类型库里算“伙伴”：登记成伙伴/);
  assert.equal(parseFocus("伙伴|11-供应商").at(-1).folder, "11-供应商", "老板叫供应商的，登记成伙伴，文件夹用他的叫法");
  assert.deepEqual(parseFocus("客户|10-客户|报价中=未开始；成交=进行中").map((c) => [c.type, c.folder, c.statusMap]), [["项目", "02-项目", {}], ["客户", "10-客户", { 报价中: "未开始", 成交: "进行中" }]]);
  assert.equal(parseFocus(undefined), null, "不写就是默认的项目、客户、产品");
});

test("只搭空架子（--how 空）：不放采访记录，档案写“空库”，下一步说先问资料在哪", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26", how: "空" });
  assert.ok(!existsSync(join(root, "99-原始材料/采访记录")));
  const profile = registered(root);
  assert.match(profile, /\n建库方式: 空库\n/);
  assert.match(profile, /## 下次补访\n想把生意、客户讲给 AI 听，说“继续建库”：先问资料都在哪/);
  assert.throws(() => initNumbered(mkdtempSync(join(tmpdir(), "boss-kb-new-")), { how: "快速" }), /--how 只能写 梳理、采访、空/);
});

test("升级检查：老板在管、类型库里没有的一类（学员），AI 在草案里加上——状态照登记归三个阶段，登记和 AGENTS 那段都写进去", () => {
  const root = copy("自定义");
  write(root, "学员库/小米.md", "---\n名称: 小米\n阶段: 在读\n---\n");
  const draft = scan(root);
  draft.classes.push({ type: "学员", folder: "学员库", confirm: "已确认", patterns: [], nameFrom: "", statusField: "阶段", statusMap: { 在读: "进行中", 结业: "已结束" }, names: { sections: {}, fields: {}, stripDate: false, writable: false } });
  const p = finalize(draft);
  assert.ok(report(p).includes("学员：在 学员库，1 个（进行中 1）"), report(p));
  apply(p, { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.match(registered(root), /\| 学员 \| 学员库 \| 已确认 \|  \|  \| 阶段 \| 在读=进行中；结业=已结束 \|/);
  assert.ok(read(root, "AGENTS.md").includes("学员：在 `学员库`") && read(root, "AGENTS.md").includes("在读算进行中"));
  assert.deepEqual(readMapping(root).problems, []);
  const bad = scan(root);
  bad.classes.push({ ...draft.classes.at(-1), type: "收件箱", folder: "学员库2" });
  assert.throws(() => finalize(bad), /保留的名字/);
});

// ───────────── 第四轮审查（2026-11-26）：写了状态对照的类不算老板自己的写法；Obsidian 兼容（约定 11.9） ─────────────
import { yamlScalar } from "../upgrade.mjs";

test("新建库里写了状态对照的类（自己的一类、用自己叫法的客户）照样能往对象文件里记往来，体检照样查开头", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-26", focus: "客户|10-客户|报价中=未开始；成交=进行中,学员|11-学员|报名=未开始；在读=进行中；结业=已结束" });
  write(root, "11-学员/小米.md", `${OBJ("学员", "小米", "在读")}\n## 往来记录\n- 2026-11-20｜微信｜报名；答应：无；来源：对话\n`);
  write(root, "10-客户/云杉.md", "---\n类型: 客户\n名称: 云杉\n状态: 成交\n更新: 2026-11-26\n确认: 待确认\n隐私: 内部\n---\n");
  const m = readMapping(root);
  assert.ok(m.classes.every((c) => !c.custom), "状态对照不让一类变成“老板自己的写法”");
  assert.equal(can(root, "11-学员/小米.md").ok, true, JSON.stringify(can(root, "11-学员/小米.md")));
  assert.equal(can(root, "10-客户/云杉.md").ok, true, "写了自己叫法的客户也一样");
  const w = checkKnowledgeBase(root).warnings;
  assert.ok(w.some((x) => x.includes("开头缺 来源") && x.includes("10-客户/云杉.md")), w.join("\n"));
  assert.ok(!w.some((x) => x.includes("一个也没找到")), "刚建好的库不提醒放法变了");
});

test("Obsidian 兼容：状态写成只有一个值的列表也认；补状态只加一行，别的属性、注释、顺序都不动，带冒号的值加引号；总目录用双链", () => {
  const c0 = { type: "客户", statusField: "状态", statusMap: {} };
  assert.equal(objectStatus({ 状态: ["合作中"] }, c0).status, "进行中");
  assert.equal(objectStatus({ 状态: ["合作中", "沉默"] }, c0).status, "没标", "几个值的不猜");
  const before = "---\ntags:\n  - 客户\naliases: [云杉]\n# 我自己的备注\ncssclasses: wide\n---\n> [!note] 提示块\n![[图.png]]\n";
  const after = insertStatus(before, "状态", "合作中");
  assert.equal(after, "---\ntags:\n  - 客户\naliases: [云杉]\n# 我自己的备注\ncssclasses: wide\n状态: 合作中\n---\n> [!note] 提示块\n![[图.png]]\n");
  assert.match(insertStatus("---\n名称: a\n---\n", "状态", "A: 报价"), /\n状态: "A: 报价"\n/);
  assert.equal(yamlScalar("在读"), "在读");
  // 开头已经写了 status 的：升级检查认它当状态字段，不再加一个“状态”
  const root = kb({ "客户/张三.md": "---\ntags: [客户]\nstatus: 合作中\n---\n", "客户/李四.md": "---\nstatus: 在谈\n---\n" });
  const p = plan(root);
  assert.equal(cls(p, "客户").statusField, "status");
  apply(p, { accept: new Set(["all"]), backupRoot: backupRoot() });
  assert.doesNotMatch(read(root, "客户/张三.md"), /\n状态:/);
  assert.match(read(root, "index.md"), /\[\[客户\/张三\\\|张三\]\]/, read(root, "index.md"));
  assert.doesNotMatch(read(root, "index.md"), /\]\(</);
});

test("约定 11.13：“关于你”那一页（USER.md）助理直接更新——有这一页的可以写、说清怎么写；没有的不新建；协作偏好、基本情况照旧", () => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-new-"));
  initNumbered(root, { date: "2026-11-27" });
  const none = can(root, "01-关于我/USER.md");
  assert.equal(none.ok, false);
  assert.match(none.why, /由 boss-team（老板助理团）建/);
  write(root, "01-关于我/USER.md", "---\n类型: 关于我\n---\n## 我观察到的\n\n## 更新记录\n");
  const yes = can(root, "01-关于我/USER.md");
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.match(yes.why, /直接更新/);
  assert.match(yes.why, /更新记录/);
  const agents = read(root, "AGENTS.md");
  assert.doesNotMatch(agents, /改“关于我”里的基本情况、协作偏好这些：先列要写什么/, "具体写入规则仅在工具中维护");
  assert.doesNotMatch(agents, /改价格、规则、“关于我”、已确认的内容/, "不再有压过例外的旧说法");
  assert.ok(readMapping(root).classes.every((c) => c.folder !== "01-关于我"), "USER.md 不是对象");
});

test("项目先有总助再建知识库，同一份花名册和日报由新档案继续登记", (t) => {
  const root = mkdtempSync(join(tmpdir(), "boss-kb-team-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, "助理/花名册.md", "# 花名册\n");
  write(root, "报告/日报/2026-11-29.md", "原有日报\n");
  const positions = scan(root).positions;
  assert.equal(positions.find(p => p.key === "报告").path, "报告");
  assert.equal(positions.find(p => p.key === "助理").path, "助理");
  initNumbered(root, { how: "梳理" });
  initNumbered(root, { how: "梳理" });
  const map = readMapping(root);
  assert.equal(map.positions.助理.path, "助理");
  assert.equal(map.positions.报告.path, "报告");
  assert.equal(map.positions[LOG_KEY].path, "报告/往来记录");
  assert.equal(existsSync(join(root, "90-日志与报告")), false);
  assert.equal(readFileSync(join(root, "报告/日报/2026-11-29.md"), "utf8"), "原有日报\n");
  const profile = join(root, "AGENTS.md");
  writeFileSync(profile, readFileSync(profile, "utf8").replace("| 报告 | 报告 |", "| 报告 | 店长报告 |"));
  rmSync(join(root, "报告/README.md"));
  initNumbered(root, { how: "梳理" });
  assert.equal(existsSync(join(root, "店长报告/README.md")), true);
  assert.equal(existsSync(join(root, "报告/README.md")), false);

});

test("升级后无原件的老板原文件不报缺来源，AI 整理稿仍按原要求检查（默认写法和旧九层）", () => {
  for (const old of [false, true]) {
    const root = mkdtempSync(join(tmpdir(), "boss-kb-no-source-"));
    if (old) runInit(root, { date: "2026-11-26" });
    else initNumbered(root, { date: "2026-11-26" });
    apply(plan(root), { backupRoot: backupRoot() });
    const folder = old ? "06-项目" : "02-项目";
    const rel = `${folder}/老板原文件.md`;
    const before = "# 老板原文件\n\n## 现在\n状态：进行中\n正在核对材料。\n\n## 下一步\n- [ ] 我 2026-12-10 核对材料。\n\n## 往来记录\n- 2026-11-26｜面谈｜核对材料；答应：无；来源：本人\n";
    const original = old ? before.replace("## 现在", "## 当前状态") : before;
    write(root, rel, original);
    const preview = plan(root);
    assert.match(report(preview), /老板原文件[^\n]*来源：没有原件，不补/);
    apply(preview, { accept: new Set(['补状态-项目']), backupRoot: backupRoot() });
    assert.equal(bodyOf(read(root, rel)), original);
    for (const key of ["类型", "名称", "状态", "更新", "确认", "隐私"]) assert.match(read(root, rel), new RegExp(`^${key}:`, "m"));
    assert.doesNotMatch(read(root, rel), /^来源:/m);
    assert.ok(readMapping(root).upgradedOriginals.includes(rel));
    const checked = checkKnowledgeBase(root);
    assert.ok(![...checked.errors, ...checked.warnings].some((s) => s.includes(rel) && /缺.*来源/.test(s)), JSON.stringify(checked));
    if (!old) { assert.deepEqual(checked.errors, []); assert.deepEqual(checked.warnings, []); }
    const again = plan(root);
    assert.ok(!again.items.some((i) => i.id === '补状态-项目'));
    apply(again, { backupRoot: backupRoot() });
    assert.ok(readMapping(root).upgradedOriginals.includes(rel), '重复升级保留逐文件记录');
    const ai = `${folder}/AI整理稿.md`;
    write(root, ai, read(root, rel).replace('名称: 老板原文件', '名称: AI整理稿'));
    // 模拟 AI 新建文件少写来源，再跑升级也不能把它登记成老板原文件。
    apply(plan(root), { backupRoot: backupRoot() });
    assert.ok(!readMapping(root).upgradedOriginals.includes(ai));
    const result = checkKnowledgeBase(root);
    assert.ok([...result.errors, ...result.warnings].some((s) => s.includes(ai) && /缺.*来源/.test(s)), JSON.stringify(result));
  }
});

test("只预览、未接受补字段和状态拿不准的文件，不登记成升级过的原文件", () => {
  const root = kb({ '项目/未定.md': '# 未定\n## 现在\n还没商量。\n', '项目/确定.md': '# 确定\n## 现在\n状态：进行中\n' });
  const p = plan(root);
  assert.deepEqual(readMapping(root).upgradedOriginals, []);
  apply(p, { backupRoot: backupRoot() });
  assert.deepEqual(readMapping(root).upgradedOriginals, []);
  apply(plan(root), { accept: new Set(['补状态-项目']), backupRoot: backupRoot() });
  assert.deepEqual(readMapping(root).upgradedOriginals, ['项目/确定.md']);
});

// ---------- --json-out：草案由脚本自己用 UTF-8 写文件（Windows PowerShell 5.1 用 > 会存成 UTF-16） ----------

test("--json-out：草案写进文件，UTF-8 无 BOM，内容和 --json 一致，--plan 能读回去；--json 行为不变", () => {
  const root = copy("旧结构");
  const out = join(mkdtempSync(join(tmpdir(), "boss-kb-jo-")), "新文件夹", "草案.json");
  const before = hashes(root);
  const viaJson = cli(root, "--json");
  assert.equal(viaJson.status, 0);
  const draftFromStdout = JSON.parse(viaJson.stdout);
  const r = cli(root, "--json-out", out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /草案已写到/);
  assert.doesNotMatch(r.stdout, /"classes"/, "只给 --json-out 时屏幕上不再打印整份草案");
  const bytes = readFileSync(out);
  assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "不能带 BOM");
  assert.ok(bytes[0] === 0x7b, "第一个字节是 {，不是 UTF-16 的 BOM 或空字节");
  assert.deepEqual(JSON.parse(bytes.toString("utf8")), draftFromStdout);
  const back = cli(root, "--plan", out);
  assert.equal(back.status, 0, back.stdout + back.stderr);
  assert.deepEqual(hashes(root), before, "只读，没动知识库");
});

test("--json-out：和 --json 一起给时两样都有；缺文件路径时用中文说明", () => {
  const root = copy("旧结构");
  const out = join(mkdtempSync(join(tmpdir(), "boss-kb-jo-")), "草案.json");
  const both = cli(root, "--json", "--json-out", out);
  assert.equal(both.status, 0);
  assert.ok(existsSync(out));
  assert.match(both.stdout, /"classes"/);
  const bad = cli(root, "--json-out");
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /--json-out 后面要跟一个文件路径/);
  assert.match(cli("--help").stdout, /--json-out/);
});

test("Windows 命令写法：文档里不再有空的 --query、行尾反斜杠续行、upgrade.mjs 的 > 重定向和相对路径的 node scripts/", () => {
  const refs = join(HERE, "..", "..", "references");
  const bad = [];
  for (const name of ["单个资料源怎么接.md", "梳理已有资料.md", "梳理范例.md", "新结构.md", "升级检查.md"]) {
    const lines = readFileSync(join(refs, name), "utf8").split("\n");
    lines.forEach((line, i) => {
      if (/--query\s+(""|'')/.test(line)) bad.push(`${name}:${i + 1} 空的 --query`);
      if (/^\s*(node|lark-cli)\b.*\\$/.test(line)) bad.push(`${name}:${i + 1} 行尾反斜杠续行`);
    });
  }
  for (const name of ["新结构.md", "升级检查.md"]) {
    readFileSync(join(refs, name), "utf8").split("\n").forEach((line, i) => {
      if (/node scripts\//.test(line)) bad.push(`${name}:${i + 1} 相对路径 node scripts/`);
      if (/upgrade\.mjs.*--json\s*>/.test(line)) bad.push(`${name}:${i + 1} 用 > 存草案`);
    });
  }
  assert.deepEqual(bad, []);
});
