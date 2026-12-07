// 运行：node --test scripts/tests/tidy.test.mjs
// 2026-12-08：库乱时的整理建议和整理流程、类型库补全（十种，含联系人）、大类与字段、创作资料登记。
// 乱库示例在 fixtures/升级-乱库：一份笔记写了 4 个客户、一份年度计划写了 4 件事、纪要草稿和项目混放、团队 README 里有一张对接人名录。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, cpSync, readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scan, finalize, report, apply } from "../upgrade.mjs";
import { analyzeTidy, tidyAdvice, TIDY, objectSections } from "../upgrade-tidy.mjs";
import { buildTidyPlan, applyTidy, tidyReport, markAsMaterial } from "../tidy.mjs";
import { creationCandidates } from "../upgrade-creation.mjs";
import { readCreation, categoryOf, fieldsFor, looksLikeContactNumber, TYPE_LIBRARY, CREATION_HEAD } from "../mapping.mjs";
import { resolveRegistration } from "../registration.mjs";
import { checkMapped } from "../check-mapped.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..");
const FIX = (name) => join(HERE, "fixtures", `升级-${name}`);
const copy = (name) => { const d = join(mkdtempSync(join(tmpdir(), "boss-kb-tidy-")), name); cpSync(FIX(name), d, { recursive: true }); return d; };
const read = (root, p) => readFileSync(join(root, p), "utf8");
const write = (root, p, text) => { mkdirSync(dirname(join(root, p)), { recursive: true }); writeFileSync(join(root, p), text); };
const plan = (root) => finalize(scan(root));
const bak = () => mkdtempSync(join(tmpdir(), "boss-kb-tidy-bak-"));
const run = (script, args) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: "utf8" });
const allFiles = (root, rel = "") => readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(root, rel ? `${rel}/${e.name}` : e.name) : [rel ? `${rel}/${e.name}` : e.name]));

// ---------- 整理建议 ----------

test("整理建议：乱库触发——一份写了好几个对象、一类大半没状态；第一屏结论后面跟着三块建议和下一句话", () => {
  const p = plan(FIX("乱库"));
  assert.equal(p.tidy.triggered, true);
  assert.ok(p.tidy.triggers.some((t) => t.includes("一份里写了 3 个以上对象")), p.tidy.triggers.join("；"));
  assert.ok(p.tidy.triggers.some((t) => /项目认出 \d+ 个，\d+ 个没有状态/.test(t)));
  const multi = Object.fromEntries(p.tidy.multi.map((m) => [m.rel, m.objects.map((o) => o.name)]));
  assert.deepEqual(multi["项目/年度计划.md"], ["春茶预售", "新包装打样", "年底团购", "直播带货试水"]);
  assert.deepEqual(multi["客户/客户情况笔记.md"], ["云杉物流", "松果设计", "远山茶业", "南巷咖啡"]);
  const text = report(p);
  const lines = text.split("\n");
  assert.match(lines[0], /库有点乱，建议先整理，见下面的“整理建议”/);
  const at = text.indexOf("整理建议（");
  assert.ok(at > 0 && at < text.indexOf("要你定的："), "整理建议在第一屏结论后面、要你定的前面");
  for (const part of ["① 你的库现在什么样", "② 建议怎么聚合", "③ 哪些文件要拆"]) assert.ok(text.includes(part), part);
  assert.match(text, /项目\/年度计划\.md（现在被算成 1 个项目） → 拆成 4 个/);
  assert.match(text, /云杉物流 已有 客户\/云杉物流\.md，把“在谈”补到它开头/, "已有同名对象的只补状态");
  assert.match(text, /想先整理，就说：“帮我出一份整理方案”/);
  assert.match(text, /默认在你原来的文件夹里整理、写前备份，也可以复制一份出来整理/);
});

test("整理建议：已经整理好的几份示例库都不触发，第一屏不提整理", () => {
  for (const name of ["旧结构", "新结构", "自定义", "大库对标"]) {
    const p = plan(FIX(name));
    assert.equal(p.tidy.triggered, false, `${name}：${p.tidy.triggers.join("；")}`);
    assert.ok(!report(p).includes("整理建议"), name);
  }
});

test("整理建议：门槛是常量；按小标题分节，每节要有自己的状态行才算一个对象", () => {
  assert.deepEqual(Object.keys(TIDY).sort(), ["FILE_LIMIT", "MULTI_MIN", "NO_STATUS_FLOOR", "NO_STATUS_RATIO", "UNSURE_MIN", "UNSURE_RATIO", "UNSURE_RATIO_FLOOR"].sort());
  const secs = objectSections("# 笔记\n\n## 甲\n状态：在谈\n\n## 乙\n- 阶段：沉默\n\n## 丙\n随便写写\n");
  assert.deepEqual(secs.map((s) => [s.name, s.status]), [["甲", "在谈"], ["乙", "沉默"]]);
  assert.equal(tidyAdvice({ triggered: false }).length, 0);
});

// ---------- 整理流程 ----------

test("整理方案：只读，按类分组逐类点头；all 不含改成文件夹；没状态的单列，不写“待补”", () => {
  const root = copy("乱库");
  const before = allFiles(root).map((f) => [f, read(root, f)]);
  const tp = buildTidyPlan(root);
  const ids = [...new Set(tp.actions.map((x) => x.id))];
  for (const id of ["拆-客户", "拆-项目", "拆-联系人", "归资料-项目", "成文件夹-项目"]) assert.ok(ids.includes(id), id);
  const text = tidyReport(tp);
  assert.match(text, /^结论：整理方案一共 \d+ 处改动，分 5 类，你逐类点头我才动/);
  assert.match(text, /默认在你原来的文件夹里整理/);
  assert.match(text, /复制一份出来整理，原文件夹一个字不动/);
  assert.match(text, /all 不含 成文件夹-\*/);
  assert.ok(!text.includes("待补："), "不写待补");
  assert.deepEqual(allFiles(root).map((f) => [f, read(root, f)]), before, "出方案不改任何文件");
});

test("整理执行：拆出的每份写来源、正文照搬；原文件保留、加指向、标成资料；写前备份；前后对比变好", () => {
  const root = copy("乱库");
  const backupRoot = bak();
  const tp = buildTidyPlan(root);
  const r = applyTidy(tp, { accept: new Set(["all", "成文件夹-项目"]), sets: { 春季训练营: "进行中" }, backupRoot });
  // 拆出来的
  const spring = read(root, "项目/春茶预售/README.md");
  assert.match(spring, /^---\n类型: 项目\n名称: 春茶预售\n状态: 进行中\n/);
  assert.match(spring, /来源:\n  - "\[\[项目\/年度计划\]\]"/);
  assert.match(spring, /下一步：定价格/, "正文照搬那一节");
  assert.ok(!/待补/.test(spring));
  // 已有同名对象：只补状态
  assert.match(read(root, "客户/云杉物流.md"), /^---\n状态: 在谈\n---\n/, "已有同名对象：只补状态，按这一类登记的状态字段");
  // 原文件保留、加指向、标资料
  const source = read(root, "项目/年度计划.md");
  assert.match(source, /类型: 资料/);
  assert.match(source, /> 已拆出（\d{4}-\d{2}-\d{2}）：\[\[项目\/春茶预售\/README\|春茶预售\]\]/);
  assert.match(source, /## 一、春茶预售/, "原文还在");
  // 搬到资料、改成文件夹（顺口说的状态一起补上）
  assert.ok(existsSync(join(root, "项目/资料/1105-周会纪要.md")) && !existsSync(join(root, "项目/1105-周会纪要.md")));
  assert.match(read(root, "项目/春季训练营/README.md"), /状态: 进行中/);
  // 备份
  assert.ok(r.backupDir && existsSync(join(r.backupDir, "项目/年度计划.md")) && existsSync(join(r.backupDir, "说明.txt")));
  assert.equal(read(r.backupDir, "项目/年度计划.md"), read(FIX("乱库"), "项目/年度计划.md"));
  // 前后对比
  assert.ok(r.after.recognized > tp.before.recognized, "认出的多了");
  assert.ok(r.after.withStatus > tp.before.withStatus, "有状态的多了");
  assert.ok(r.after.uncertain < tp.before.uncertain, "拿不准的少了");
  // 拆完的原文件不再算对象，也不再触发“一份写了好几个”
  const after = plan(root);
  assert.ok(!after.classes.some((c) => (c.names_list || []).includes("客户情况笔记")));
  assert.ok(!after.tidy.multi.length);
});

test("整理执行：名录里的人一人一份，只写表里有的几项；联系方式写了号码的不写进去", () => {
  const root = copy("乱库");
  applyTidy(buildTidyPlan(root), { accept: new Set(["拆-联系人"]), backupRoot: bak() });
  const zhou = read(root, "团队/周总.md");
  assert.match(zhou, /类型: 联系人\n名称: 周总\n分组: 客户对接人\n所在: 云杉物流\n管什么: 拍板\n联系方式: 微信，备注云杉周总\n/);
  const fang = read(root, "团队/芳芳.md");
  assert.ok(!/联系方式|138/.test(fang), "号码不写");
  assert.ok(!/状态|待补|角色/.test(fang), "不加名录里没有的字段");
  assert.match(read(root, "团队/README.md"), /已拆出.*\[\[团队\/周总\|周总\]\]/);
  assert.ok(!/类型: 资料/.test(read(root, "团队/README.md")), "名录页照旧是目录页");
});

test("整理执行：没点名的类不动；有别的文件链到它的，先不搬", () => {
  const root = copy("乱库");
  write(root, "研究/行业观察.md", `${read(root, "研究/行业观察.md")}\n见 [[项目/竞品研究稿]]\n`);
  const tp = buildTidyPlan(root);
  const blocked = tp.actions.find((x) => x.from === "项目/竞品研究稿.md");
  assert.match(blocked.blocked, /链到它/);
  applyTidy(tp, { accept: new Set(["归资料-项目"]), backupRoot: bak() });
  assert.ok(existsSync(join(root, "项目/竞品研究稿.md")), "有链接的不搬");
  assert.ok(existsSync(join(root, "项目/资料/选题草稿.md")));
  assert.ok(!existsSync(join(root, "项目/春茶预售/README.md")), "没点名拆-项目");
  assert.ok(existsSync(join(root, "项目/企业内训.md")), "all 以外的成文件夹没点名不动");
});

test("整理执行：复制一份再整理——原文件夹一个字不动，新文件夹必须是空的", () => {
  const root = copy("乱库");
  const before = allFiles(root).map((f) => [f, read(root, f)]);
  const dest = join(mkdtempSync(join(tmpdir(), "boss-kb-tidy-copy-")), "整理后");
  const r = applyTidy(buildTidyPlan(root), { accept: new Set(["all"]), dest });
  assert.equal(r.root, dest);
  assert.equal(r.backupDir, null);
  assert.ok(existsSync(join(dest, "项目/春茶预售/README.md")));
  assert.deepEqual(allFiles(root).map((f) => [f, read(root, f)]), before);
  assert.throws(() => applyTidy(buildTidyPlan(root), { accept: new Set(["all"]), dest }), /不是空文件夹/);
});

test("整理命令行：没点名哪类不写；点了方案里没有的类报出来；写完给前后对比和下一句话", () => {
  const root = copy("乱库");
  assert.match(run("tidy.mjs", [root]).stdout, /要你定的/);
  assert.match(run("tidy.mjs", [root, "--write"]).stdout, /没点名同意哪几类/);
  assert.match(run("tidy.mjs", [root, "--write", "--accept", "拆-门店"]).stdout, /这几类不在方案里：拆-门店/);
  const out = run("tidy.mjs", [root, "--write", "--accept", "拆-客户", "--backup-root", bak()]).stdout;
  assert.match(out, /前后对比：认出 \d+ → \d+ 个；有状态 \d+\/\d+ → \d+\/\d+；拿不准 \d+ → \d+ 处/);
  assert.match(out, /改之前的原文件都备份了，在：/);
  assert.match(out, /下一步你说：“检查一下我的知识库”/);
});

test("markAsMaterial：有类型的换成资料，没有开头的补一个开头，正文不动", () => {
  assert.equal(markAsMaterial("---\n类型: 客户\n名称: 甲\n---\n正文\n"), "---\n类型: 资料\n名称: 甲\n---\n正文\n");
  assert.equal(markAsMaterial("# 笔记\n正文\n"), "---\n类型: 资料\n---\n\n# 笔记\n正文\n");
});

// ---------- 类型库 ----------

test("类型库：十种都认——渠道、门店、伙伴、主题、联系人各自成一类；联系人不分阶段", () => {
  for (const t of ["项目", "客户", "产品", "案例", "作品", "渠道", "门店", "伙伴", "主题", "联系人"]) assert.ok(Object.hasOwn(TYPE_LIBRARY, t), t);
  assert.deepEqual(TYPE_LIBRARY.联系人, {});
  const root = mkdtempSync(join(tmpdir(), "boss-kb-ten-"));
  const obj = (rel, type, status) => write(root, rel, `---\n类型: ${type}\n名称: ${rel.split("/").pop().replace(/\.md$/, "")}\n${status ? `状态: ${status}\n` : ""}---\n# x\n`);
  obj("渠道/小红书店铺.md", "渠道", "进行中"); obj("渠道/抖音小店.md", "渠道", "未开始");
  obj("门店/静安店.md", "门店", "营业中"); obj("门店/徐汇店.md", "门店", "装修中");
  obj("合作伙伴/茶园老周.md", "伙伴", "合作中"); obj("合作伙伴/包装厂.md", "伙伴", "在谈");
  obj("主题/春茶.md", "主题", "进行中"); obj("主题/茶礼.md", "主题", "未开始");
  obj("人脉/王老师.md", "联系人"); obj("人脉/李姐.md", "联系人");
  const p = plan(root);
  const types = Object.fromEntries(p.classes.filter((c) => c.count).map((c) => [c.type, c.folder]));
  assert.deepEqual(types, { 渠道: "渠道", 门店: "门店", 伙伴: "合作伙伴", 主题: "主题", 联系人: "人脉" });
  const text = report(p);
  assert.match(text, /另有[^。]*2 位联系人/);
  assert.match(text, /联系人不分阶段，不用补状态|联系人.*不分阶段/);
});

test("联系人：团队文件夹里一人一份认成联系人；README 名录里的人说清是写在别的页面里", () => {
  const p = plan(FIX("乱库"));
  const c = p.classes.find((x) => x.type === "联系人");
  assert.equal(c.folder, "团队");
  assert.equal(c.count, 2);
  assert.deepEqual(c.roster.map((r) => [r.name, r.group, r.where]), [["周总", "客户对接人", "云杉物流"], ["芳芳", "客户对接人", "远山茶业"]]);
  assert.match(report(p), /团队\/README\.md 的名录里另有 2 位（周总·云杉物流、芳芳·远山茶业），写在别的页面里，没有单独的档案/);
});

test("大类与字段：认得的多、必填的为空；登记的“属于”优先，不登记就不按名字猜（显示和件数按登记）", () => {
  assert.equal(categoryOf("客户"), "人");
  assert.equal(categoryOf("项目"), "事");
  assert.equal(categoryOf("作品"), "物");
  assert.equal(categoryOf("门店"), "场");
  assert.ok(!categoryOf("学员"), "自己的一类不登记就不猜");
  assert.equal(categoryOf("学员", "", true), "人", "要字段建议时才按名字猜");
  assert.equal(categoryOf("学员", "物"), "物", "登记的属于优先");
  const f = fieldsFor("联系人");
  assert.deepEqual(f.required, []);
  for (const k of ["分组", "角色", "所在", "管什么", "联系方式"]) assert.ok(f.known.includes(k), k);
  assert.deepEqual(fieldsFor("项目").required, []);
});

test("联系方式只写在哪：号码、邮箱认得出来，写“在哪”的不误报；体检提醒但不算错，联系人缺状态不提醒", () => {
  for (const v of ["13800138000", "138 0013 8000", "+86 138-0013-8000", "010-12345678", "zhou@example.com"]) assert.ok(looksLikeContactNumber(v), v);
  for (const v of ["微信，备注云杉周总", "企业微信群：云杉项目群", "2026-12-08 见过", "", undefined]) assert.ok(!looksLikeContactNumber(v), String(v));
  const root = copy("乱库");
  apply(plan(root), { accept: new Set(["all"]), backupRoot: bak() });
  write(root, "团队/小林.md", `---\n类型: 联系人\n名称: 小林\n联系方式: 13800138000\n更新: 2026-12-08\n确认: 待确认\n隐私: 私密\n来源:\n  - "[[团队/README]]"\n---\n${read(root, "团队/小林.md")}`);
  const r = checkMapped(root, read(root, "AGENTS.md"));
  assert.deepEqual(r.errors, []);
  assert.ok(r.warnings.some((w) => w.includes("联系方式只写在哪能找到他") && w.includes("团队/小林.md")), r.warnings.join("\n"));
  assert.ok(!r.warnings.some((w) => /联系人有 \d+ 个没写状态/.test(w)));
  assert.ok(!r.warnings.some((w) => /开头缺.*状态.*团队\//.test(w)));
});

// ---------- 创作资料 ----------

test("创作资料：升级检查找候选——账号文件夹、说话方式、边界、写稿用的做法、改稿记录、作品；报价那类做法不算", () => {
  const p = plan(FIX("乱库"));
  const got = p.creation.map((r) => [r.use, r.path, r.for]);
  assert.deepEqual(got, [
    ["人设与定位", "关于我/小红书账号", "小红书"],
    ["风格与口吻", "关于我/说话方式.md", ""],
    ["写法", "方法/内容改稿记录.md", ""],
    ["写法", "方法/小红书写法.md", "小红书"],
    ["样本", "作品", ""],
    ["不能碰的", "关于我/边界.md", ""],
  ]);
  assert.ok(!p.creation.some((r) => r.path === "方法/报价.md"));
  assert.ok(p.items.some((i) => i.id === "登记-创作资料"));
  assert.match(report(p), /工作台写稿时会参考的“创作资料”，我在库里找到这几份：人设与定位：关于我\/小红书账号（小红书）/);
});

test("创作资料：库里没有写稿专用的（只有产品），不问；“都按你说的办”写进登记，表头一字不改，再查不再问", () => {
  const plain = mkdtempSync(join(tmpdir(), "boss-kb-plain-"));
  write(plain, "产品/春茶礼盒.md", "---\n类型: 产品\n名称: 春茶礼盒\n状态: 在卖\n---\n");
  assert.deepEqual(creationCandidates(plain, { classes: plan(plain).classes }), []);
  const root = copy("乱库");
  apply(plan(root), { accept: new Set(["all"]), backupRoot: bak() });
  const read1 = readCreation(resolveRegistration(root).text);
  assert.equal(read1.listed, true);
  assert.deepEqual(read1.problems, []);
  assert.equal(read1.rows.length, 6);
  assert.ok(read1.rows.every((r) => r.confirm === "待确认"));
  assert.ok(resolveRegistration(root).text.includes(`| ${CREATION_HEAD.join(" | ")} |`));
  const again = plan(root);
  assert.deepEqual(again.creation, []);
  assert.ok(!report(again).includes("创作资料”，我在库里找到"));
});

test("创作资料：老板说“这份是我小红书的写法，以后写稿都用上”——先预览，点头才写；不在库里的请他先放进来；能去掉", () => {
  const root = copy("乱库");
  apply(plan(root), { accept: new Set(["all", "不登记-创作资料"]), backupRoot: bak() });
  assert.equal(readCreation(resolveRegistration(root).text).listed, false, "老板说不登记就不写这一节");
  const preview = run("creation.mjs", [root, "--add", "方法/小红书写法.md", "--use", "写法", "--for", "小红书"]).stdout;
  assert.match(preview, /^预览：登记创作资料：写法：方法\/小红书写法\.md（小红书）/);
  assert.equal(readCreation(resolveRegistration(root).text).rows.length, 0, "预览不写");
  const done = run("creation.mjs", [root, "--add", join(root, "方法/小红书写法.md"), "--use", "写法", "--for", "小红书", "--write", "--backup-root", bak()]).stdout;
  assert.match(done, /下次在工作台写稿，“参考了”那一行会列出这份/);
  assert.match(done, /备份在：/);
  assert.deepEqual(readCreation(resolveRegistration(root).text).rows, [{ use: "写法", path: "方法/小红书写法.md", for: "小红书", confirm: "已确认" }]);
  assert.match(run("creation.mjs", [root, "--add", "方法/小红书写法.md", "--use", "写法", "--for", "小红书"]).stdout, /已经登记过了/);
  const outside = run("creation.mjs", [root, "--add", join(tmpdir(), "不在库里.md"), "--use", "写法"]);
  assert.equal(outside.status, 1);
  assert.match(outside.stdout, /不在知识库里.*先把它放进库里/);
  run("creation.mjs", [root, "--remove", "方法/小红书写法.md", "--write", "--backup-root", bak()]);
  assert.deepEqual(readCreation(resolveRegistration(root).text).rows, []);
  assert.ok(existsSync(join(root, "方法/小红书写法.md")), "去掉登记不动文件");
});

test("创作资料：还没登记过的库，不在这里新建登记，先引导做升级检查", () => {
  const root = copy("乱库");
  const r = run("creation.mjs", [root, "--add", "方法/小红书写法.md", "--use", "写法"]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /还没有登记.*检查一下我的知识库/);
});

test("创作资料：登记表头不对的，读的时候报出来，不硬读", () => {
  const r = readCreation("## 创作资料\n\n| 用途 | 位置 |\n|---|---|\n| 写法 | 方法/a.md |\n");
  assert.equal(r.rows.length, 0);
  assert.match(r.problems[0], /表头要一字不改/);
  const ok = readCreation("## 创作资料\n\n| 用途 | 文件或文件夹 | 用于 | 确认 |\n|---|---|---|---|\n| 写法 | 方法/a.md |  |  |\n| 样本 | /etc |  |  |\n");
  assert.deepEqual(ok.rows, [{ use: "写法", path: "方法/a.md", for: "", confirm: "待确认" }]);
  assert.match(ok.problems[0], /要写知识库里面的文件或文件夹/);
});
