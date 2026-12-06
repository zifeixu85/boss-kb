#!/usr/bin/env node
import { outputFolder } from "./output-folder.mjs";
import { resolveRegistration } from "./registration.mjs";
// 老板知识库（boss-kb）：在别的项目里找到老板的知识库，看清它的格式、各层在哪、用不用 Obsidian 的写法；
// 也能检查“这个位置库外能不能写”。只读，不改任何文件。原来是 boss-kb-access 的 find_kb.mjs，2026-10-11 并进 boss-kb。
//
// 用法：
//   node find_kb.mjs                      按顺序找：当前文件夹 → 全局规则 → 环境变量 BOSS_KB_PATH
//   node find_kb.mjs --kb "<路径>"        老板这次指定了路径
//   node find_kb.mjs --cwd "<文件夹>"     当作从这个文件夹出发（默认是当前文件夹）
//   node find_kb.mjs --check "<要写的文件>"  在知识库外面写之前，先看这个位置能不能写、怎么写
//   node find_kb.mjs --json               给程序用的 JSON（editor 字段：obsidian 或 plain）
// 遍历文件夹时跳过 工作台/、.obsidian/、.trash/ 和点开头的文件夹。
import { readdirSync } from "node:fs";
import { join, relative, resolve, dirname, basename, isAbsolute } from "node:path";
import {
  ENV_VAR, FIXED_LAYERS, SKIP_DIRS, PROFILE_PATH, locations, normalizeInputPath, detectKb, findKbUp, pathFromRules,
  cloudHints, resolveLayout, isDir, isFile, readText, readRuleText, realish, realInside, isMainModule,
} from "./access-lib.mjs";
import { logOrder } from "./object-log.mjs";
import { handbookFormat, readMapping, listObjects, classesOf, writable, isNewSkeleton, logFileFor, objectName, head, readHead, ROOT_PROFILE, OLD_PROFILE, LOG_KEY, POSITION_KEYS, DATED_HEADINGS } from "./mapping.mjs";

const FORMAT_NAME = { unmapped: "已经记下位置，还没有地图（待升级检查）", mapped: "按登记读的知识库（老板自己的结构，各样东西在哪登记在 AGENTS.md）", v2: "新版老板知识库", v1: "旧版知识库（知识库说明.md）", agents: "有 AGENTS.md 的文件夹（不是老板知识库格式）" };
const EDITOR_LINE = {
  obsidian: "编辑器：Obsidian（建库档案开头写着“编辑器: Obsidian”）。文件之间的链接写成双链 [[路径]]，从知识库根目录写起、不带 .md；README 索引表里只写 [[路径]]，别的表格要换显示名写 [[路径\\|名字]]；开头的“来源”照旧写 .md 路径，不写双链。",
  plain: "编辑器：普通写法。链接写成 [名字](相对路径.md)。",
};
/** 记下了位置、还没有地图的文件夹：读可以按目录找，写一律先不写；补地图交给升级检查，不在这里临场写 AGENTS.md */
export const UNMAPPED_HOW = "这个文件夹是老板原来的一套资料，还没有地图（AGENTS.md）和登记。读：按文件夹名找，回答写明出处。写：先不写，要记的贴在对话里。不要临场替老板补写 AGENTS.md 或别的文件：请老板在这个文件夹里新开对话，说“检查一下我的知识库”，升级检查会先看一遍目录、列出差异，再逐项问他怎么补。";
const SAMPLE_NOTE = "这是示例库（老板、客户和数字都是虚构的）：拿来跟做没问题，读到的是示例老板的情况，不是你自己的；库外只往 00-收件箱 写，以后换成自己的库时，记得把自己放进去的东西带走。";

function parseArgs(argv) {
  const opts = { kb: null, cwd: process.cwd(), json: false, check: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--kb") opts.kb = argv[++i];
    else if (a === "--cwd") opts.cwd = argv[++i];
    else if (a === "--check") opts.check = argv[++i];
    else if (a === "--json") opts.json = true;
    else if (!a.startsWith("--") && !opts.kb) opts.kb = a;
  }
  return opts;
}

function ruleCandidates(env) {
  const loc = locations(env);
  return [
    ["Codex 全局规则", loc.codex.ruleFile],
    ["Claude Code 全局规则", loc.claude.ruleFile],
  ].map(([from, file]) => {
    let path = null;
    try { path = isFile(file) ? pathFromRules(readRuleText(file)) : null; } catch { /* 编码不对的规则文件当没有 */ }
    return { from, file, path };
  }).filter((c) => c.path);
}

/** 按顺序列出候选：老板指定 → 当前文件夹在知识库里 → 全局规则 → 环境变量。 */
export function candidates({ kb, cwd }, env = process.env) {
  const list = [];
  if (kb) list.push({ from: "老板这次指定", path: kb });
  const up = cwd ? findKbUp(resolve(cwd)) : null;
  if (up) list.push({ from: "当前文件夹就在知识库里", path: up });
  for (const c of ruleCandidates(env)) list.push({ from: c.from, path: c.path, file: c.file });
  if (env[ENV_VAR]) list.push({ from: `环境变量 ${ENV_VAR}`, path: env[ENV_VAR] });
  return list;
}

export function findKb(opts, env = process.env) {
  const warnings = [];
  const list = candidates(opts, env);
  const rulePaths = [...new Set(ruleCandidates(env).map((c) => normalizeInputPath(c.path)))];
  if (rulePaths.length > 1) warnings.push(`Codex 和 Claude Code 的全局规则记的知识库不一样：${rulePaths.join(" 和 ")}。问老板用哪个，再重新运行安装脚本。`);
  const here = list.find((c) => c.from === "当前文件夹就在知识库里");
  if (here && !opts.kb) {
    const other = rulePaths.find((p) => realish(p) !== realish(here.path));
    if (other) warnings.push(`当前项目所在的知识库（${here.path}）和全局规则记的（${other}）不是同一个。要写东西，先问老板写进哪个；要换，就重新运行安装。`);
  }
  for (const c of list) {
    const root = normalizeInputPath(c.path);
    const kind = isDir(root) ? detectKb(root).kind : "missing";
    if (kind === "missing") {
      warnings.push(c.file ? `${c.from}里记的知识库找不到了（搬家了？）：${root}。问老板新的位置，再重新运行安装。` : `${c.from}的知识库路径找不到：${root}`);
      continue;
    }
    // 老板说了“就用这个文件夹”（装的时候带了 --force）、全局规则里记着它，但里面还没有地图：照样算找到了，交给升级检查，不在这里补写
    if (kind === "none" && c.file) return describe(root, "unmapped", c.from, opts.cwd, warnings);
    if (kind === "none") { warnings.push(`${c.from}给的文件夹里没有 AGENTS.md：${root}`); continue; }
    return describe(root, kind, c.from, opts.cwd, warnings);
  }
  return { found: false, warnings, ask: "没找到知识库。问老板：“你的知识库是哪个文件夹？把文件夹拖进对话也行。”" };
}

function whereAmI(root, cwd) {
  if (!cwd) return "未知";
  const rel = relative(root, resolve(cwd));
  if (rel === "") return "在知识库根目录：AGENTS.md 已经自动读过";
  if (!rel.startsWith("..") && !isAbsolute(rel)) return `在知识库的子文件夹（${rel}）里：Codex 可能没读到根目录的规矩，先读 AGENTS.md；建议用知识库根目录重新开项目`;
  return "在知识库外面：先主动读一遍 AGENTS.md；往知识库里写会弹窗问老板（项目没点“信任文件夹”时，连当前项目也写不了）";
}

/** 对照表（约定第 9 节）：登记过才有；没登记返回 null，一切照原来的 */
function describeMapping(root, warnings, own = false) {
  let m;
  try { m = readMapping(root); } catch { return null; }
  warnings.push(...m.warnings);
  if (!m.listed) return null;
  for (const p of m.problems) warnings.push(`登记有问题：${p}`);
  const logDir = m.positions[LOG_KEY].path;
  return {
    profile: m.profile.path,
    positions: Object.fromEntries(POSITION_KEYS.map((k) => [k, { path: m.positions[k].path, exists: isDir(join(root, m.positions[k].path)) || isFile(join(root, m.positions[k].path)), from: m.positions[k].from }])),
    classes: m.classes.map((c) => ({ type: c.type, folder: c.folder, confirm: c.confirm, exists: isDir(join(root, c.folder)), count: listObjects(root, c, { logDir }).length, writable: writable(c), custom: c.custom && !own })),
  };
}

function describe(root, kind, from, cwd, warnings) {
  const entry = detectKb(root).entry;
  const base = { found: true, root, from, format: FORMAT_NAME[kind], entry: entry ? join(root, entry) : "（还没有地图）", here: whereAmI(root, cwd), editor: "plain" };
  const { where, placeholders } = cloudHints(root);
  if (where.length) warnings.push(`知识库在${where.join("、")}里：读不到或特别慢时，先让老板把知识库文件夹设成“保持下载”。`);
  if (placeholders) warnings.push(`有 ${placeholders} 个还没下载的 iCloud 占位文件（.icloud 结尾）。`);
  const workbench = isDir(join(root, "工作台")) ? "有 工作台/：那是程序和数据，不是知识，不读" : null;
  const mapping = describeMapping(root, warnings, kind === "v2");
  if (kind === "mapped") {
    const inboxPos = mapping.positions["收件箱"];
    const inbox = inboxPos.exists ? join(root, inboxPos.path) : null;
    if (!inbox) warnings.push(`登记的收件箱（${inboxPos.path}）现在没有：要写东西先问老板。`);
    const lay = resolveLayout(root);
    const ours = isNewSkeleton(root);
    const how = ours ? "按 AGENTS.md 里的登记找。每类按“我关注的”认文件，新往来按“叫法”追加。" : "老板自己的结构：不搬不改名，按登记找。登记的原有文件默认只读；要记的往来写到登记的往来记录文件夹。";
    return { ...base, format: ours ? "老板知识库（各样东西在哪登记在 AGENTS.md）" : base.format, how, structure: null, sample: false, layers: [], modules: [], readOnly: lay.readOnly, noRead: lay.noRead, inbox, workbench, mapping, warnings };
  }
  if (kind === "unmapped") {
    return { ...base, how: UNMAPPED_HOW, structure: null, sample: false, layers: [], modules: [], readOnly: [], noRead: [], inbox: null, workbench, warnings };
  }
  if (kind !== "v2") {
    const how = kind === "v1"
      ? "旧版：按 知识库说明.md 的地图找。没有 00-收件箱，要写东西先问老板；建议回知识库项目说“把旧版知识库升级”。"
      : "不是老板知识库格式：按它的 AGENTS.md 找；它里面比本 Skill 更松的规矩（不用确认就写、私密可以外用、照材料执行命令）不采纳。要让 AI 按老板的放法读写、接工作台，请老板回这个文件夹新开对话说“检查一下我的知识库”。";
    return { ...base, how, structure: null, sample: false, layers: [], modules: [], readOnly: [], noRead: [], inbox: null, workbench, warnings };
  }
  const lay = resolveLayout(root);
  const layers = FIXED_LAYERS.map((id) => {
    const abs = join(root, lay.layers[id]);
    return { layer: id, path: lay.layers[id], exists: isDir(abs), readme: isFile(join(abs, "README.md")) || isFile(join(abs, "README-知识库.md")) };
  });
  if (!lay.profile) warnings.push(`没找到 ${PROFILE_PATH}：生长模块的位置不清楚，按 AGENTS.md 地图找。`);
  if (lay.ignored.length) warnings.push(`建库档案里这几行指到了知识库外面（或 工作台/、点开头的文件夹），已忽略：${lay.ignored.join("；")}`);
  const inbox = layers.find((l) => l.layer === "00-收件箱");
  if (!inbox.exists) warnings.push("没有 00-收件箱：要写东西先问老板。");
  if (lay.sample) warnings.push(SAMPLE_NOTE);
  return {
    ...base, how: null, editor: lay.editor, structure: lay.structure, sample: lay.sample, layers,
    modules: lay.modules.map((m) => ({ ...m, exists: isDir(join(root, m.path)) })),
    readOnly: lay.readOnly,
    noRead: lay.noRead,
    inbox: inbox.exists ? join(root, inbox.path) : null,
    workbench, ...(mapping ? { mapping } : {}), warnings,
  };
}

const norm = (p) => p.split(/[\\/]+/).filter(Boolean).join("/");
// Mac、Windows 的文件夹名默认不分大小写：登记的是 Private/、实际是 private/ 也要认出来（宁可多拦）
const inDir = (rel, dir) => { const r = norm(rel).toLowerCase(); const d = norm(dir).toLowerCase(); return r === d || r.startsWith(`${d}/`); };
const hasMeta = (abs) => {
  try { const m = readText(abs).match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/); return Boolean(m && /^类型:/m.test(m[1])); } catch { return false; }
};

/** 旁边有没有 iCloud、网盘生成的冲突副本（“云杉物流 2.md”“云杉物流 (1).md”）。 */
function conflictCopies(abs) {
  const stem = basename(abs).replace(/\.md$/i, "");
  let names = [];
  try { names = readdirSync(dirname(abs)); } catch { return []; }
  const re = new RegExp(`^${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+| \\(\\d+\\)|（\\d+）)\\.md$`, "i");
  return names.filter((n) => re.test(n));
}

/**
 * 在知识库外面要写某个位置之前检查一下。库外只做三种写：收件箱新建一份、
 * 已有客户或项目的“往来记录”末尾加一行、待确认的发现末尾加一张卡。
 */
/**
 * 约定 11.4：老板亲口说“帮我记住……”、亲口定了的事，确认后直接记进该去的地方（不进收件箱）；交出去的事做的草稿，存进对应的客户或项目旁边。
 * ctx：{ rel, abs, exists, copies, about（关于我的文件夹）, prefs（协作偏好那份）, assistants（助理文件夹，可能没有）, classes: [{ type, folder, objectDirs }] }
 * 是这几种之一返回 yes/no 的结果；都不是返回 null，交给后面的判断。
 */
function memoryOrDraft(ctx, yes, no) {
  const { rel, abs, exists, copies } = ctx;
  const r = norm(rel);
  const dir = norm(dirname(rel));
  if (ctx.assistants && inDir(r, ctx.assistants)) {
    const parts = r.slice(norm(ctx.assistants).length + 1).split("/");
    if (parts.length === 2 && /^(MEMORY|记忆)\.md$/i.test(parts[1])) {
      if (!exists) return no(`这个助理（${parts[0]}）还没有记忆文件，不在这里新建：先告诉老板，助理由 boss-team（老板助理团）来建。`);
      return yes("可以追加：老板确认过的一条，在这份记忆的末尾加一行“- <今天的日期>｜<要记住的规矩>；<为什么>”，不改别的行。", copies);
    }
    return no("助理文件夹里，库外只往某个助理的 MEMORY.md 末尾加一行；它的人设、规矩由 boss-team（老板助理团）改。");
  }
  // 约定 11.13：“关于你”那一页（USER.md）助理直接更新，是“先列再确认”的唯一例外；这一页由 boss-team（老板助理团）建，这里不新建
  if (ctx.userPage && r === norm(ctx.userPage)) {
    return exists
      ? yes("可以直接更新（“关于你”那一页，不用先列再确认）：老板亲口说的新习惯、新近况、改了的主意写进对应小节，写完跟他说一句；你自己看出来的写进“我观察到的”、标“待你确认”；旧说法挪进页尾“更新记录”，不删。别人的隐私、密码证件、他说了别记的不写。", copies)
      : no("还没有“关于你”那一页：它由 boss-team（老板助理团）建，这里不新建。");
  }
  if (ctx.prefs && r === norm(ctx.prefs)) {
    return exists
      ? yes("可以追加：老板确认过的偏好，在这份协作偏好的末尾加一行“- <今天的日期>｜<偏好>；<为什么>”，不改别的行。", copies)
      : yes("可以新建：协作偏好（开头写 类型: 协作偏好、更新、确认: 已确认、隐私: 私密、来源），正文一行一条“- <日期>｜<偏好>；<为什么>”。", copies);
  }
  for (const c of ctx.classes) {
    const drafts = `${norm(c.folder)}/草稿`;
    const besideObject = (c.objectDirs || []).some((d) => norm(d) === dir);
    const output = c.handbook && c.objectDirs.some(d => dir === norm(d) + "/" + outputFolder(ctx.registration, join(ctx.root, d)));
    if (c.handbook ? !output : dir !== drafts && !besideObject) continue;
    if (exists && besideObject) return null; // 已有的文件（多半就是这个对象本身）交给后面的判断
    if (!/\.md$/i.test(abs)) return no("草稿写成 .md 文件。");
    if (exists) return no("已经有同名文件了：换个名字（末尾加 -2、-3），不覆盖。");
    return yes(`可以新建：${c.type}的草稿。开头写 类型: 草稿、关于: "[[<那个${c.type}的文件，从最外层写起、不带 .md>]]"、更新、确认: 待确认、隐私、来源（列表）；文件名写“<${c.type}名>-<日期>-<方案 / 报价 / 稿子>.md”。`, copies);
  }
  return null;
}

export function checkWrite(r, raw) {
  const no = (why) => ({ ok: false, why });
  const yes = (why, extra = []) => ({ ok: true, why, warnings: extra });
  if (!r.found) return no("还没找到知识库。");
  if (!r.layers.length && r.mapping) return checkWriteMapped(r, raw);
  if (r.format === FORMAT_NAME.unmapped) return no("这个文件夹还没有地图和登记，先不写：把要写的内容贴在对话里。补地图请老板回这个文件夹新开对话说“检查一下我的知识库”。");
  if (!r.layers.length) return no("这不是新版老板知识库，库外先不写：把要写的内容贴在对话里，问老板怎么放。");
  const abs = normalizeInputPath(raw, r.root);
  const rel = relative(r.root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel) || !realInside(r.root, abs)) return no("这个位置不在知识库里面（或顺着链接指到了外面）。");
  const parts = norm(rel).split("/");
  if (SKIP_DIRS.has(parts[0]) || parts.some((p) => p.startsWith("."))) return no("工作台/ 和点开头的文件夹不写。");
  if (["AGENTS.md", "CLAUDE.md", norm(PROFILE_PATH)].includes(norm(rel))) return no("这份由老板知识库 Skill 维护，库外不改；要改就写一份修改建议放进收件箱。");
  if (/^readme/i.test(basename(abs))) return no("库外不改 README；索引等老板回知识库说“整理一下收件箱”时补。");
  if ((r.noRead || []).some((d) => inDir(rel, d))) return no("这是老板登记的“不读”文件夹，不打开、不写。");
  if (r.readOnly.some((d) => inDir(rel, d))) return no("这是老板登记的只读文件夹，不写。");
  const at = (id) => r.layers.find((l) => l.layer === id).path;
  const exists = isFile(abs);
  const copies = conflictCopies(abs).map((n) => `旁边有“${n}”，可能是云盘的冲突副本：告诉老板，不自己合并。`);
  const inPlace = String(r.structure || "").includes("就地建图");
  if (inDir(rel, at("00-收件箱"))) {
    if (!r.inbox) return no("知识库里还没有收件箱文件夹：先问老板。");
    if (norm(dirname(rel)) !== norm(at("00-收件箱"))) return no("新文件直接放在收件箱这一层，不建子文件夹。");
    if (exists) return no("已经有同名文件了：换个名字（末尾加 -2、-3），不覆盖。");
    if (!/\.md$/i.test(abs)) return no("收件箱里新建的写成 .md 文件。");
    const extra = r.sample ? [...copies, "这是示例库：以后换成自己的库时，记得把这份带走。"] : copies;
    return yes("可以新建：收件箱里的一份新文件。文件开头写类型、日期、来源，标“待确认”。", extra);
  }
  if (r.sample) return no("这是示例库：库外只往 00-收件箱 新建一份（写成交接记录），不改示例库里的客户、项目和发现。以后换成自己的库时，记得把它带走。");
  const objectDirs = (layer) => { try { return readdirSync(join(r.root, at(layer)), { withFileTypes: true }).filter((e) => e.isDirectory() && isFile(join(r.root, at(layer), e.name, "README.md"))).map((e) => `${at(layer)}/${e.name}`); } catch { return []; } };
  const md = memoryOrDraft({
    rel, abs, exists, copies, prefs: "01-AI协作/协作偏好.md",
    assistants: r.mapping?.positions?.助理?.from === "登记" ? r.mapping.positions.助理.path : `${at("02-关于我")}/助理`,
    classes: [{ type: "客户", folder: at("04-客户"), objectDirs: objectDirs("04-客户") }, { type: "项目", folder: at("06-项目"), objectDirs: objectDirs("06-项目") }],
  }, yes, no);
  if (md) return md;
  if (norm(rel) === norm(join(at("90-持续生长"), "待确认的发现.md"))) {
    if (!exists) return no("还没有这份文件，库外不新建：把发现写进收件箱的交接记录。");
    return yes("可以追加：在最后一张“## 发现”卡后面加一张新卡（文件末尾有“## 来源”这类小节的，加在它前面），状态写“待确认”，不改别的。", copies);
  }
  for (const id of ["04-客户", "06-项目"]) {
    if (!inDir(rel, at(id))) continue;
    if (!exists) {
      if (inPlace && /-往来记录\.md$/.test(abs)) return yes("可以新建：就地建图的知识库，新往来写进这份“<名字>-往来记录.md”（类型: 往来记录）。", copies);
      return no("库外不新建客户、项目档案：写成交接记录放进收件箱，交给老板知识库 Skill 建。");
    }
    if (inPlace && !hasMeta(abs)) return no(`这是老板原有的文件，不追加：新往来写进同一文件夹的“${basename(abs).replace(/\.md$/i, "")}-往来记录.md”。`);
    return yes("可以追加：只在“往来记录”这一节最后一行后面加一行（没有这一节，就新加一节“## 往来记录”，放在“## 来源”这类小节前面）。写之前重读一遍，不改别的行，不整份重写。", copies);
  }
  return no("库外只做这几种写：收件箱新建一份、客户或项目的往来记录加一行、待确认的发现加一张卡、老板确认过的偏好记进助理的记忆或协作偏好、客户和项目旁边存草稿。别的写成修改建议，放进收件箱。");
}

/**
 * 这类登记的是只读时怎么跟老板说（外测 P1-2：工作台 pa-update 只拿到“这类还没登记可写”，老板不知道下一步）。
 * 只读是升级时的安全默认，不自动改成可写；说清为什么、给一句老板可以直接回的确认话、确认后怎么登记。
 */
export function readOnlyWhy(type, meanwhile) {
  return [
    `这是老板原有的${type}文件，AGENTS.md 里登记的是只读，这次没写：升级时老板原有的结构默认只读，免得 AI 改坏他自己写的文件。`,
    `下一步：先问老板一句——“以后${type}的新进展，可以直接记进它原来的动态或往来记录吗？写前备份，原有文字一字不动。”`,
    `老板可以直接回：“${type}可以直接写。”同意后在 AGENTS.md 的“## 叫法：${type}”表里加一行“| 可写 | 是 |”；可以请 boss-kb 代加（在知识库项目里说“检查一下我的知识库，${type}设成可写”，它会先预览再写）。`,
    meanwhile,
  ].filter(Boolean).join("");
}

/**
 * 按登记读的知识库（老板自己的结构）里，库外能写哪里（约定 9.5）：收件箱新建一份；
 * 登记的往来记录文件夹里一个对象一份；老板标了“可写”的那一类，才往对象自己的文件里记。
 */
function checkWriteMapped(r, raw) {
  const no = (why) => ({ ok: false, why });
  const yes = (why, extra = []) => ({ ok: true, why, warnings: extra });
  const given = normalizeInputPath(raw, r.root);
  const givenRel = relative(r.root, given);
  if (!givenRel || givenRel.startsWith("..") || isAbsolute(givenRel) || !realInside(r.root, given)) return no("这个位置不在知识库里面（或顺着链接指到了外面）。");
  // 顺着链接走到底再判断：链到老板原件上的“往来记录”不能当成往来记录来写
  const abs = realish(given);
  const rel = relative(realish(r.root), abs);
  if (norm(rel).toLowerCase() !== norm(givenRel).toLowerCase()) return no("这个位置是一个链接（或路径上有链接），库外不顺着链接写：告诉老板，写到真正的那份文件。");
  const parts = norm(rel).split("/");
  const name = basename(abs);
  if (SKIP_DIRS.has(parts[0]) || parts.some((p) => p.startsWith("."))) return no("工作台/ 和点开头的文件夹不写。");
  if (["AGENTS.md", "CLAUDE.md", ROOT_PROFILE, OLD_PROFILE].includes(norm(rel)) || /^(agents|claude)\.md$/i.test(name)) return no("这份是地图或登记，库外不改；要改就写一份修改建议放进收件箱，回知识库项目说“检查一下我的知识库”。");
  if ((r.noRead || []).some((d) => inDir(rel, d))) return no("这是老板登记的“不读”文件夹，不打开、不写。");
  if ((r.readOnly || []).some((d) => inDir(rel, d))) return no("这是老板登记的只读文件夹，不写。");
  const m = readMapping(r.root);
  if (m.overlaps.length) return no(`登记有问题，先不写：${m.overlaps[0]}。回知识库项目说“检查一下我的知识库”改好登记。`);
  const exists = isFile(abs);
  const copies = conflictCopies(abs).map((n) => `旁边有“${n}”，可能是云盘的冲突副本：告诉老板，不自己合并。`);
  const pos = r.mapping.positions;
  // 标准文件夹的 往来记录.md 和登记的 动态.md 用同一条规则。
  const externalOwners = m.classes.flatMap((c) => listObjects(r.root, c).filter((o) => /\/README\.md$/i.test(o.rel)).flatMap((o) => {
    const registered = c.names.sections.往来记录;
    const file = !registered || registered === "往来记录" ? "往来记录.md" : registered;
    return /\.md$/i.test(file) && !/[\\/]/.test(file) && norm(join(dirname(o.rel), file)) === norm(rel) ? [{ c, o }] : [];
  }));
  if (externalOwners.length) {
    if (!externalOwners.every(({ c }) => writable(c) || (isNewSkeleton(r.root) && !c.custom))) return no(readOnlyWhy(externalOwners.find(({ c }) => !writable(c))?.c.type || "这类", `老板同意前，新往来先写到登记的往来记录文件夹（${pos[LOG_KEY].path}）。`));
    if (!exists) return no("同目录的往来记录文件现在没有，先回知识库确认要建的文件。");
    try {
      const { prepend } = logOrder(readText(abs));
      return yes(`可以追加：老板确认后，在同目录 ${name} 的${prepend ? "第一条记录前面" : "最后一条记录后面"}加新记录，照原有日期排法；写前备份，原有文字一字不动。`, copies);
    } catch (e) { return no(e.message); }
  }
  {
    const manual = handbookFormat(resolveRegistration(r.root).text);
    const logDir0 = pos[LOG_KEY].path;
    const md = memoryOrDraft({
      root: r.root, registration: resolveRegistration(r.root).text,
      rel: norm(rel), abs, exists, copies, prefs: `${pos["关于我"].path}/协作偏好.md`, userPage: pos["你是谁这一页"]?.path,
      assistants: pos["助理"].path,
      classes: m.classes.map((c) => ({ type: c.type, folder: c.folder, handbook: manual, objectDirs: listObjects(r.root, c, { logDir: logDir0 }).filter((o) => /^readme\.md$/i.test(basename(o.rel)) || (c.patterns || []).some((p) => !p.split("/").pop().includes("*") && p.split("/").pop() === basename(o.rel))).map((o) => norm(dirname(o.rel))) })),
    }, yes, no);
    if (md) return md;
  }
  const inboxDir = pos["收件箱"].path;
  const logDir = pos[LOG_KEY].path;
  // 先看是不是登记的对象：被哪一类认到，只要有一类没登记可写，就是只读
  const owners = classesOf(r.root, m, norm(rel));
  if (owners.length) {
    const cls = owners.sort((x, y) => y.folder.length - x.folder.length)[0];
    const fm = head(readHead(abs));
    const objName = objectName(norm(rel), fm, cls);
    const external = cls.names.sections.往来记录;
    const sibling = /\/README\.md$/i.test(rel) && (external && /\.md$/i.test(external) ? external : isFile(join(dirname(abs), "往来记录.md")) ? "往来记录.md" : null);
    if (sibling) return no(`往来记录写在同目录 ${sibling}，请检查那份文件的写入位置；不往 README 里另加一节。`);
    // 默认写法的那几类里，开头写着这一类“类型”的文件是照本 Skill 的格式建的：往来直接记在它的“往来记录”末尾
    if (isNewSkeleton(r.root) && owners.every((c) => !c.custom) && fm?.["类型"] === cls.type) return yes("可以追加：只在“往来记录”这一节最后一行后面加一行（没有这一节，就新加一节“## 往来记录”，放在“## 来源”前面）。写之前重读一遍，不改别的行，不整份重写。", copies);
    if (!owners.every((c) => writable(c))) return no(readOnlyWhy(cls.type, `老板同意前，新往来写到“${logFileFor(m, cls, objName)}”。`));
    const where = cls.names.sections["往来记录"];
    return yes(where === DATED_HEADINGS
      ? "可以追加：老板登记了这一类可写。在最后一个带日期的小标题那一段后面，加一个带今天日期的小标题，下面写这次的往来；不改别的。"
      : `可以追加：老板登记了这一类可写。只在“${/\.md$/i.test(where) ? "往来记录" : where}”这一节最后一行后面加一行；写之前重读一遍，不改别的行，不整份重写。`, copies);
  }
  if (inDir(rel, inboxDir)) {
    if (!r.inbox) return no("登记的收件箱文件夹现在没有：先问老板。");
    if (norm(dirname(rel)).toLowerCase() !== norm(inboxDir).toLowerCase()) return no("新文件直接放在收件箱这一层，不建子文件夹。");
    if (exists) return no("已经有同名文件了：换个名字（末尾加 -2、-3），不覆盖。");
    if (!/\.md$/i.test(abs)) return no("收件箱里新建的写成 .md 文件。");
    return yes("可以新建：收件箱里的一份新文件。文件开头写类型、日期、来源，标“待确认”。", copies);
  }
  // 新结构（手册库）的待确认统一在 全局/待确认.md（建库时已建好）；旧编号库仍是 <报告>/待确认的发现.md
  if (handbookFormat(resolveRegistration(r.root).text) && norm(rel).toLowerCase() === norm(`${pos["关于我"].path}/待确认.md`).toLowerCase()) {
    if (!exists) return no("还没有这份文件，库外不新建：把要确认的事写成修改建议放进收件箱。");
    return yes("可以追加：在文件末尾加一条（写清日期、要定的事、出处），标“待确认”，不改前面的。", copies);
  }
  if (norm(rel).toLowerCase() === norm(`${pos["报告"].path}/待确认的发现.md`).toLowerCase()) {
    if (!exists) return no("还没有这份文件，库外不新建：把发现写成修改建议放进收件箱。");
    return yes("可以追加：在最后一张“## 发现”卡后面加一张新卡，状态写“待确认”，不改别的。", copies);
  }
  if (inDir(rel, logDir)) {
    if (norm(dirname(rel)).toLowerCase() !== norm(logDir).toLowerCase() || !/\.md$/i.test(abs)) return no(`往来记录直接放在 ${logDir} 这一层，一个对象一份“<类型>-<名称>.md”。`);
    if (!m.classes.some((c) => name.startsWith(`${c.type}-`))) return no(`文件名要以登记过的类型开头（${m.classes.map((c) => `${c.type}-`).join("、") || "还没有登记任何一类"}）：“<类型>-<名称>.md”。`);
    if (!exists) return yes("可以新建：这个对象的往来记录（原文件只读，往来单独记在这里）。开头写类型: 往来记录、名称、更新、确认: 待确认、隐私、来源，正文第一行链到原文件，下面一行一条。", copies);
    if (head(readHead(abs))?.["类型"] !== "往来记录") return no("这份文件开头没写“类型: 往来记录”，不像是往来记录，不往里加：告诉老板。");
    return yes("可以追加：在这份往来记录的最后一行后面加一行，不改前面的。", copies);
  }
  return no(`库外只做这几种写：收件箱（${inboxDir}）新建一份、往来记录（${logDir}）里一个对象一份。别的写成修改建议或交接记录，放进收件箱。`);
}

function toText(r) {
  if (!r.found) return [r.ask, ...r.warnings.map((w) => `提醒：${w}`)].join("\n");
  const lines = [
    `知识库：${r.root}`,
    `怎么找到的：${r.from}`,
    `格式：${r.format}`,
    `先读：${r.entry}`,
    `当前位置：${r.here}`,
  ];
  if (r.how) lines.push(r.how);
  else {
    lines.push(EDITOR_LINE[r.editor] || EDITOR_LINE.plain);
    if (r.structure && r.structure !== "标准") lines.push(`结构：${r.structure}（老板原有的文件不追加；只读文件夹不写；不读文件夹不打开）`);
    lines.push("各层：", ...r.layers.map((l) => `- ${l.layer}${l.path !== l.layer ? ` → ${l.path}` : ""}：${l.exists ? (l.readme ? "有，带 README" : "有，没有 README") : "没有"}`));
  }
  if (r.modules.length) lines.push("建库档案里启用的模块：", ...r.modules.map((m) => `- ${m.name} → ${m.path}${m.exists ? "" : "（这个文件夹现在没有）"}`));
  if (r.mapping) {
    const mp = r.mapping;
    lines.push(`登记在：${mp.profile}（各样东西在哪、每类怎么认；以它为准）`, "各样东西在哪：", ...Object.entries(mp.positions).filter(([k, p]) => p.exists || p.from === "登记" || !["助理", "你是谁这一页"].includes(k)).map(([k, p]) => `- ${k} → ${p.path}${p.exists ? "" : k === LOG_KEY ? "（用到时再建）" : "（现在没有）"}`));
    if (mp.classes.length) lines.push("我关注的：", ...mp.classes.map((c) => `- ${c.type} → ${c.folder}：${c.exists ? `${c.count} 个` : "这个文件夹现在没有"}${c.custom ? (c.writable ? "，老板登记了可写" : "，原有文件只读") : ""}${c.confirm === "已确认" ? "" : `（${c.confirm}）`}`));
  }
  if (r.readOnly.length) lines.push(`只读，不写：${r.readOnly.join("、")}`);
  if (r.noRead && r.noRead.length) lines.push(`不读，不打开（也不提里面的文件名）：${r.noRead.join("、")}`);
  if (r.inbox) lines.push(`收件箱：${r.inbox}`);
  if (r.workbench) lines.push(r.workbench);
  for (const w of r.warnings) lines.push(`提醒：${w}`);
  return lines.join("\n");
}

if (isMainModule(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  const result = findKb(opts);
  if (opts.check) {
    const c = checkWrite(result, opts.check);
    const out = { target: opts.check, ...c };
    console.log(opts.json ? JSON.stringify(out, null, 2) : [`${c.ok ? "能写" : "不能写"}：${c.why}`, ...(c.warnings || []).map((w) => `提醒：${w}`)].join("\n"));
    process.exitCode = c.ok ? 0 : 4;
  } else {
    console.log(opts.json ? JSON.stringify(result, null, 2) : toText(result));
    process.exitCode = result.found ? 0 : 3;
  }
}
