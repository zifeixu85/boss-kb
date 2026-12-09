// 对照表（约定“骨架与对象格式”第 9 节）：老板已有的知识库不搬、不改名；升级时确认后补齐开头字段，档案里登记
// 各样东西在哪（“位置”表）、每类对象怎么认（“我关注的”表）、每类自己的叫法（“叫法：<类>”小节）。
// 这里是本 Skill 读对照表的唯一一处：升级检查（upgrade.mjs）、找库（find_kb.mjs）、体检（check.mjs）都用它。只读。
// 表头和列名以约定文件为准，工作台按同一份读；要改先改约定。只用 Node 自带模块。
import { existsSync, readFileSync, readdirSync, statSync, lstatSync, openSync, readSync, closeSync } from "node:fs";
import { ROOT_PROFILE, OLD_PROFILE, resolveRegistration } from "./registration.mjs";
import { join, dirname } from "node:path";

// 纯状态规则单独同步给工作台核心和个人助理模块，公开导出保持兼容。
import { TYPE_LIBRARY_VERSION, PHASES, TYPE_LIBRARY, toPhase, parseStatusMap, formatStatusMap, normalizeStatusMap, statusMapLocation, CATEGORIES, TYPE_CATEGORY, categoryOf, CATEGORY_FIELDS, TYPE_OWN_FIELDS, fieldsFor, looksLikeContactNumber } from "./status-rules.mjs";
export { TYPE_LIBRARY_VERSION, PHASES, TYPE_LIBRARY, toPhase, parseStatusMap, formatStatusMap, normalizeStatusMap, statusMapLocation, CATEGORIES, TYPE_CATEGORY, categoryOf, CATEGORY_FIELDS, TYPE_OWN_FIELDS, fieldsFor, looksLikeContactNumber };

/** 新骨架（init-new.mjs）建的库：最外层 知识库档案.md 开头写着“格式: 老板知识库/3”。只有这种库，AI 才往老板的对象文件里直接记往来 */
export const NEW_FORMAT_MARK = "老板知识库/3";
export const HANDBOOK_FORMAT = "老板知识库/4";
export function handbookFormat(text) {
  return sectionTable(text, "建库信息")?.rows.some(([key, value]) => key === "格式" && value === HANDBOOK_FORMAT) ?? false;
}
export function isNewSkeleton(root) {
  try { const { text } = resolveRegistration(root); return handbookFormat(text) || head(text)?.["格式"] === NEW_FORMAT_MARK; } catch { return false; }
}

/** 这一类有没有生命周期（要不要把状态归到阶段） */
export const hasPhases = (type) => Object.keys(TYPE_LIBRARY[type] || {}).length > 0;
/**
 * 自定义的一类（2026-11-26 A梦 定：老板实际在管的东西类型库里没有的，比如“学员”“达人”，允许自己登记一类）：
 * 有自己的文件夹，登记进“我关注的”，状态照样归三个阶段（没有默认叫法，靠“状态对照”，直接写阶段名的也认）；
 * 工作台用通用的列表和详情页显示。名字不能和七个位置、三个阶段重名，不带竖线、斜杠，12 个字以内。
 */
export const isCustomType = (type) => !Object.hasOwn(TYPE_LIBRARY, type);
/** 工作台会当成类型库里某一类的别的叫法（和工作台同一份，2026-11-26）：这些名字不能另起自己的一类 */
// 2026-12-08：人物档案优先叫联系人；团队成员、客户对接人是联系人里的分组，不另起一类（老板自己叫“伙伴”“学员”的照他的叫法）
export const LIBRARY_ALIASES = { 合作方: "伙伴", 供应商: "伙伴", 合作伙伴: "伙伴", 团队: "联系人", 团队成员: "联系人", 对接人: "联系人", 客户对接人: "联系人", 人脉: "联系人", 人物: "联系人", 通讯录: "联系人", project: "项目", client: "客户", customer: "客户", product: "产品", case: "案例", contact: "联系人", contacts: "联系人", partner: "伙伴" };
export function customTypeProblem(type) {
  if (!type) return "类型没写";
  if (/[|/\\\n]/.test(type) || type.length > 12) return `“${type}”当类型名不行：12 个字以内，不带竖线和斜杠`;
  if (POSITION_KEYS.includes(type) || PHASES.includes(type) || ["草稿", "README", "知识库档案"].includes(type)) return `“${type}”是保留的名字，不能当一类`;
  const lib = LIBRARY_ALIASES[type.toLowerCase()];
  if (lib) return `“${type}”在类型库里算“${lib}”：登记成${lib}（文件夹可以叫 11-${type}），不另起一类`;
  return null;
}
/** 这一类要不要把状态归到阶段：类型库里有生命周期的，和自定义的一类 */
/**
 * 只记录和展示、不管状态的类（2026-12-09）：登记里“状态字段”那一格写“不用”（“无”“没有”也认）。
 * 这样的类不归阶段、不催写状态、升级检查不往文件开头补状态；工作台上不出状态列和阶段页签。哪一类都可以这样登记，项目也行。
 */
export const STATUS_OFF = "不用";
export const statusOff = (cls) => /^(不用|无|没有)$/.test(String(cls?.statusField || "").trim());
export const classPhases = (cls) => Boolean(cls?.type) && !statusOff(cls) && (isCustomType(cls.type) || hasPhases(cls.type));
/** 这一类的默认叫法 */
export const defaultLabels = (type) => Object.keys(TYPE_LIBRARY[type] || {});
export const TYPE_NAMES = Object.keys(TYPE_LIBRARY);

/** 档案按顺序找（约定 9.1）：根目录那份优先 */
export { ROOT_PROFILE, OLD_PROFILE };
export const UPGRADED_SECTION = "升级补字段的原有文件";
export const UPGRADED_HEAD = ["文件"];

/** “位置”表左列的七个名字（约定 9.2，一字不改）和新结构的默认位置 */
export const LOG_KEY = "往来记录（写不进原文件时放这）";
/** 老板在项目里先建了助理，后来才来建知识库。只认同根实际存在的花名册。 */
export function hasProjectTeam(root) {
  if (!root) return false;
  const dir = join(root, "助理");
  try {
    return lstatSync(dir).isDirectory() && lstatSync(join(dir, "花名册.md")).isFile();
  } catch {
    return false;
  }
}

export const POSITION_KEYS = ["关于我", "你是谁这一页", "助理", "报告", "原件", "收件箱", LOG_KEY];
/**
 * 别的工具登记在“位置”表里、本 Skill 也认得的位置（不算七个之一，没有默认值，登记了才有）。
 * 小红书稿件：老板工作台的小红书模块把草稿存进这个文件夹（外测 P1-1）。
 */
export const EXTRA_POSITION_KEYS = ["小红书稿件"];
export const DEFAULT_POSITIONS = {
  关于我: "01-关于我", 你是谁这一页: "01-关于我/USER.md", 助理: "01-关于我/助理", 报告: "90-日志与报告",
  原件: "99-原始材料", 收件箱: "00-收件箱", [LOG_KEY]: "90-日志与报告/往来记录",
};
/** 本 Skill 建的旧结构（00—06、90、99）：没登记时这七样在哪。layer 是“目录对应”表里的层名 */
const OLD_POSITIONS = [
  ["关于我", "02-关于我", ""], ["你是谁这一页", "02-关于我", "基本情况.md"], ["助理", "02-关于我", "助理"], ["报告", "90-持续生长", ""],
  ["原件", "99-原始材料", ""], ["收件箱", "00-收件箱", ""], [LOG_KEY, "90-持续生长", "往来记录"],
];

export const POSITION_HEAD = ["是什么", "在哪"];
export const FOCUS_HEAD = ["类型", "文件夹", "确认", "文件怎么认", "名称取自", "状态字段", "状态对照"];
export const NAMES_HEAD = ["标准", "我的叫法"];
/** “叫法：<类>”左列固定的几项（约定 9.4）。“可写”是 9.5 的开关，登记在这里是本 Skill 的建议，等 A梦 定 */
export const SECTION_KEYS = ["现在", "下一步", "往来记录", "来源"];
export const FIELD_KEYS = ["更新", "隐私", "工作文件夹", "确认", "来源"];
export const STRIP_DATE_KEY = "名称去掉日期前缀";
export const WRITABLE_KEY = "可写";
/** 自定义的一类属于哪个大类（人、事、物、场）：写在“叫法：<类>”表里一行“属于 | 人”，不加“我关注的”的列 */
export const CATEGORY_KEY = "属于";
export const DATED_HEADINGS = "带日期的小标题";
export const DEFAULT_STATUS_FIELD = "状态";
export const NO_STATUS = "没标";
export const UNSORTED = "未归类";

/** 没写“文件怎么认”时的默认（约定 9.3）：<名称>.md 或 <名称>/README.md */
export const DEFAULT_PATTERNS = ["*.md", "*/README.md"];
const SKIP = new Set(["工作台", "node_modules", ".git", ".obsidian", ".trash"]);
const NOT_OBJECT = /^(readme|readme-知识库|index|索引|agents|claude)\.md$/i;
/**
 * 一份写着很多个对象的汇总（客户原话集、成交反馈、价格表、商机总表……）不算一个对象（约定 9.7：不拆，只当一篇资料）。
 * 只看文件名的结尾；“文件怎么认”里写死了文件名的照认。工作台要用同一条。
 */
export const SUMMARY_NAME = /(总表|汇总|清单|列表|价格表|价目表|报价单|原话集|合集|集锦|反馈|模板|索引|目录)\.md$/i;
export const isSummaryName = (name) => SUMMARY_NAME.test(name);
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const yes = (s) => /^(是|可写|yes|true|开)$/i.test(String(s || "").trim());
export const cleanPath = (s) => String(s ?? "").trim().replace(/^`|`$/g, "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+|\/+$/g, "");
const isAbs = (raw) => /^\s*`?([\\/]|[A-Za-z]:)/.test(String(raw || ""));
export const safeRel = (s) => Boolean(s) && !s.split("/").includes("..") && !/^[A-Za-z]:/.test(s) && !s.split("/").some((p) => p.startsWith(".") || SKIP.has(p));
// 同一类散在几个顶层时，可从根目录认；必须逐个写明要读的顶层，不能扫全库。
export const rootPatterns = (patterns) => patterns.length > 0 && patterns.every((p) => safeRel(p) && p.includes("/") && !p.split("/")[0].includes("*"));

/** 拆一行表格（不处理转义的 |：对照表的格子里不该有） */
const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim().replace(/^`|`$/g, ""));

/** 文本按二级标题切成小节：[{ title, start, end, body }]，start/end 是行号（end 不含） */
export function sections(text) {
  const lines = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const marks = []; // 一级、二级标题都算一节的结束；只有二级标题是小节
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) fence = !fence;
    if (!fence && /^#{1,2}\s+\S/.test(l)) marks.push({ title: l.replace(/^#+\s+/, "").trim(), start: i, h2: l.startsWith("## ") });
  });
  marks.forEach((s, k) => { s.end = k + 1 < marks.length ? marks[k + 1].start : lines.length; s.body = lines.slice(s.start + 1, s.end).join("\n"); });
  return marks.filter((s) => s.h2).map(({ title, start, end, body }) => ({ title, start, end, body }));
}

/** 某个小节里的表：{ head, rows }；没有这一节返回 null，有节没表返回空表 */
export function sectionTable(text, title) {
  const sec = sections(text).find((s) => s.title === title);
  if (!sec) return null;
  const rows = sec.body.split("\n").filter((l) => l.trim().startsWith("|") && !/^\|[\s:|-]+\|?$/.test(l.trim())).map(cells);
  return { head: rows[0] || [], rows: rows.slice(1) };
}

/** 文件开头的字段（两行 --- 之间，一行一个；下一行起的“  - 值”是列表）。没有返回 null */
export function head(text) {
  const t = text.replace(/^﻿/, "").replace(/\r\n/g, "\n");
  if (!t.startsWith("---\n")) return null;
  const end = t.indexOf("\n---", 3);
  if (end < 0) return null;
  const out = {};
  let last = null;
  for (const line of t.slice(4, end).split("\n")) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && last) { out[last] = [].concat(out[last] === "" ? [] : out[last], unquote(item[1])); continue; }
    const m = line.match(/^([^\s:#][^:]*):\s*(.*)$/);
    if (m) { last = m[1].trim(); out[last] = unquote(m[2]); }
  }
  return out;
}
const unquote = (s) => String(s).trim().replace(/^["']|["']$/g, "");

/** 找档案：根目录 知识库档案.md → 01-AI协作/建库档案.md；都没有返回 null */
export function findProfile(root) {
  const source = resolveRegistration(root);
  return source.path ? { path: source.path, kind: source.old ? "旧结构" : "根目录" } : null;
}

/** “文件怎么认”格子：可以写几个，用分号隔开（旧结构的客户有的直接放、有的放在分组里） */
export const parsePatterns = (cell) => String(cell || "").split(/[；;]/).map((p) => cleanPath(p)).filter(Boolean);

/** “叫法：<类>”小节 → { sections: {现在: "当前状态"}, fields: {更新: ["last_reviewed"]}, stripDate, writable } */
function parseNames(text, type) {
  const out = { sections: {}, fields: {}, stripDate: false, writable: false, listed: false, category: "" };
  const t = sectionTable(text, `叫法：${type}`) || sectionTable(text, `叫法:${type}`) || sectionTable(text, `叫法: ${type}`);
  if (!t) return out;
  out.listed = true;
  for (const [left, right] of t.rows) {
    const key = String(left || "").trim();
    const val = String(right || "").trim();
    if (!key || !val) continue;
    const field = key.match(/^(.+?)[（(]字段[）)]$/);
    if (field && FIELD_KEYS.includes(field[1])) out.fields[field[1]] = val.split(/[、,，]/).map((s) => s.trim()).filter(Boolean);
    else if (SECTION_KEYS.includes(key)) out.sections[key] = val;
    else if (key === STRIP_DATE_KEY) out.stripDate = yes(val);
    else if (key === WRITABLE_KEY) out.writable = yes(val);
    else if (key === CATEGORY_KEY && CATEGORIES.includes(val)) out.category = val;
  }
  return out;
}

/** 旧结构档案的“目录对应”表：层 → 实际位置（就地建图时写的） */
function dirMap(text) {
  const out = {};
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const i = lines.findIndex((l) => l.trim().startsWith("|") && l.includes("实际位置"));
  if (i < 0) return out;
  for (const line of lines.slice(i + 2)) {
    if (!line.trim().startsWith("|")) break;
    const [layer, where] = cells(line).map((c) => c.replace(/[[\]]/g, "").replace(/\s*[（(][^（()）]*[）)]\s*$/, "").trim());
    if (/^\d\d-/.test(layer || "") && safeRel(cleanPath(where))) out[layer] = cleanPath(where);
  }
  return out;
}

/**
 * 读对照表。返回：
 *   profile   找到的档案（{ path, kind }）或 null
 *   listed    档案里有没有登记过（有“位置”表或“我关注的”表）
 *   positions 七个位置：{ 名字: { path, from: "登记" | "旧结构" | "默认" } }
 *   classes   每一类：{ type, folder, confirm, patterns, nameFrom, statusField, statusMap, names, custom, derived }
 *   problems  表头不对、类型不在类型库里这类问题（人话）
 * 没有档案、档案里什么都没登记：positions 按默认（旧结构按旧结构的默认），classes 旧结构按“目录对应”推出客户和项目。
 */
export function readMapping(root, source = resolveRegistration(root)) {
  const old = source.old;
  const profile = source.path ? { path: source.path, kind: old ? "旧结构" : "根目录" } : null;
  const problems = [];
  const warnings = source.warnings;
  const text = source.text.replace(/^\uFEFF/, "");
  const layers = old ? dirMap(text) : {};
  const positions = {};
  for (const key of POSITION_KEYS) positions[key] = { path: DEFAULT_POSITIONS[key], from: "默认" };
  if (old) for (const [key, layer, sub] of OLD_POSITIONS) positions[key] = { path: [layers[layer] || layer, sub].filter(Boolean).join("/"), from: "旧结构" };
  if (handbookFormat(text)) {
    positions.助理.path = "全局/助理";
    positions.你是谁这一页.path = "全局/USER.md";
  }
  const pos = sectionTable(text, "位置");
  const extraPositions = {};
  let posRows = 0;
  if (pos) {
    if (POSITION_HEAD.some((h, i) => pos.head[i] !== h)) problems.push(`“位置”的表头要一字不改：${POSITION_HEAD.join(" | ")}（现在是：${pos.head.join(" | ") || "空的"}）`);
    else for (const [what, where] of pos.rows) {
      const p = cleanPath(where);
      if (!what || !p) continue;
      const extra = EXTRA_POSITION_KEYS.includes(what);
      // 不认识的一行多半是别的工具（工作台模块等）登记的：只提醒，不算登记出错，也不挡体检
      if (!extra && !POSITION_KEYS.includes(what)) { warnings.push(`“位置”表里的“${what}”本 Skill 不认识（认得：${[...POSITION_KEYS, ...EXTRA_POSITION_KEYS].join("、")}）。如果是别的工具（比如工作台的模块）登记的，可以保留，不影响读写；是写错了就改成上面的名字之一`); continue; }
      if (isAbs(where) || !safeRel(p)) { problems.push(`“位置”表里“${what}”要写知识库里面的文件夹（现在是 ${where}）`); continue; }
      if (extra) { extraPositions[what] = { path: p, from: "登记" }; continue; }
      positions[what] = { path: p, from: "登记" };
      posRows += 1;
    }
  }
  const classes = [];
  const focus = sectionTable(text, "我关注的");
  if (focus) {
    if (FOCUS_HEAD.slice(0, 3).some((h, i) => focus.head[i] !== h) || focus.head.slice(3).some((h, i) => h !== FOCUS_HEAD[i + 3])) {
      problems.push(`“我关注的”的表头要一字不改：${FOCUS_HEAD.join(" | ")}（后四列可以不写；现在是：${focus.head.join(" | ") || "空的"}）`);
    } else for (const row of focus.rows) {
      const [type, rawFolder, confirm, match, nameFrom, statusField, statusMap] = row.map((c) => String(c || "").trim());
      const folder = cleanPath(rawFolder);
      if (!type && !folder) continue;
      const customType = isCustomType(type);
      const bad = customType ? customTypeProblem(type) : null;
      if (bad) { problems.push(`“我关注的”里：${bad}`); continue; }
      if (isAbs(rawFolder) || !(folder === "." ? rootPatterns(parsePatterns(match)) : safeRel(folder))) { problems.push(`“${type}”的文件夹要写知识库里面的；用 . 表示根目录时，要在“文件怎么认”逐个写明顶层文件夹（现在是 ${rawFolder || "空的"}）`); continue; }
      if (classes.some((c) => c.type === type)) { problems.push(`“${type}”写了两次，只认第一次`); continue; }
      const location = statusMapLocation(text, type, profile?.path);
      const normalized = normalizeStatusMap(type, statusMap, location);
      const map = normalized.map;
      problems.push(...normalized.problems);
      if (normalized.legacy) {
        const corrected = [...row];
        corrected[6] = normalized.normalized;
        warnings.push(`${location}：状态对照右边用了旧的默认叫法，仍可读取；建议改成阶段写法${normalized.problems.length ? "（认不出的项仍需确认）" : ""}：\n| ${corrected.join(" | ")} |`);
      }
      if (/[\\/]/.test(statusField || "")) problems.push(`“${type}”要升级：请补开头字段；状态字段只认文件开头的属性。对 AI 说“检查一下我的知识库”。`);
      const names = parseNames(text, type);
      classes.push({
        type, folder, confirm: confirm || "待确认", patterns: parsePatterns(match), nameFrom: nameFrom || "", statusField: statusField || DEFAULT_STATUS_FIELD,
        statusMap: map, names, // 状态对照只说叫法算哪个阶段，文件还是默认的写法：不算“老板自己的写法”（不然新建库里自己的一类、写了叫法的客户都成了只读）
        custom: Boolean(match || nameFrom || statusField || names.listed), derived: false, customType, category: categoryOf(type, names.category),
      });
    }
  } else if (old) {
    // 约定 9.1：旧结构没有“我关注的”表时，按“目录对应”推出客户和项目，标待确认
    for (const [type, layer] of [["项目", "06-项目"], ["客户", "04-客户"]]) {
      classes.push({ type, folder: layers[layer] || layer, confirm: "待确认", ...OLD_CLASS[type], names: structuredClone(OLD_CLASS[type].names), statusMap: { ...OLD_CLASS[type].statusMap }, custom: false, derived: true });
    }
  }
  // 算不算登记过：表头对、至少有一行用得上的。只是有个同名小节（老板自己写的“## 位置”）不算
  const listed = posRows > 0 || (Boolean(focus) && classes.length > 0);
  // 往来记录文件夹不能和某一类的文件夹、收件箱叠在一起：叠了就分不清哪份是老板的原件
  const under = (a, b) => a.toLowerCase() === b.toLowerCase() || a.toLowerCase().startsWith(`${b.toLowerCase()}/`);
  const log = positions[LOG_KEY].path;
  const overlaps = [];
  const folders = (c) => c.folder === "." ? c.patterns.map((p) => p.split("/")[0]) : [c.folder];
  for (const c of classes) if (folders(c).some((f) => under(log, f) || under(f, log))) overlaps.push(`往来记录的文件夹（${log}）和${c.type}的文件夹（${c.folder}）叠在一起了：往来记录要单独放一个文件夹`);
  if (under(log, positions.收件箱.path) || under(positions.收件箱.path, log)) overlaps.push(`往来记录的文件夹（${log}）和收件箱（${positions.收件箱.path}）叠在一起了`);
  for (const c of classes) if (folders(c).some((f) => under(positions.收件箱.path, f) || under(f, positions.收件箱.path))) overlaps.push(`收件箱（${positions.收件箱.path}）和${c.type}的文件夹（${c.folder}）叠在一起了`);
  if (listed) problems.push(...overlaps);
  const upgraded = sectionTable(text, UPGRADED_SECTION);
  const upgradedOriginals = upgraded?.head[0] === UPGRADED_HEAD[0]
    ? upgraded.rows.map(([p]) => cleanPath(p)).filter((p) => !p.startsWith('/') && safeRel(p)) : [];
  const creation = readCreation(text);
  warnings.push(...creation.problems);
  return { profile, listed, old, layers, positions, extraPositions, classes, problems, warnings, overlaps, upgradedOriginals, creation: creation.rows };
}

/** 旧结构（本 Skill 的模板）里项目、客户的固定写法：升级检查不用问就能填 */
const names = (sections) => ({ sections, fields: {}, stripDate: false, writable: false, listed: true });
export const OLD_CLASS = {
  项目: {
    patterns: ["*.md", "*/README.md"], nameFrom: "", statusField: "状态",
    statusMap: { 进行中: "进行中", 等待: "已结束", 暂停: "已结束", 完成: "已结束" },
    names: names({ 现在: "当前状态", 下一步: "下一步", 往来记录: "往来记录", 来源: "来源" }),
  },
  客户: {
    patterns: ["*.md", "*/*.md"], nameFrom: "", statusField: "阶段",
    statusMap: {
      新线索: "未开始", 需求确认: "未开始", 方案中: "进行中", 报价中: "未开始", 待签约: "未开始",
      交付中: "进行中", 售后: "进行中", 待复购: "进行中", 合作中: "进行中", 维护中: "进行中", 暂停: "已结束", 流失: "已结束",
    },
    names: names({ 现在: "当前判断与下一步", 往来记录: "往来记录", 来源: "来源" }),
  },
};

/** 按“文件怎么认”在文件夹里找文件：* 代表任意一段名字，一段一层。返回相对知识库根目录的路径 */
export function matchFiles(root, folder, patterns) {
  const pats = patterns && patterns.length ? patterns : DEFAULT_PATTERNS;
  const found = new Set();
  const toRe = (seg) => new RegExp(`^${seg.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
  const walk = (dirRel, segs) => {
    let entries = [];
    try { entries = readdirSync(join(root, dirRel), { withFileTypes: true }); } catch { return; }
    const re = toRe(segs[0]);
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP.has(e.name) || !re.test(e.name)) continue;
      const rel = dirRel ? `${dirRel}/${e.name}` : e.name;
      if (segs.length === 1) { if (e.isFile() && /\.md$/i.test(e.name)) found.add(rel); } else if (e.isDirectory()) walk(rel, segs.slice(1));
    }
  };
  for (const p of pats) walk(folder === "." ? "" : folder, p.split("/").filter(Boolean));
  return [...found].sort();
}

/** 名称怎么取（约定 9.3、9.4）：上一级文件夹名 / 文件名（可去掉某个前缀）/ 默认（开头的“名称”，没有取文件名；README 取文件夹名） */
export function objectName(rel, fm, cls) {
  const parts = rel.split("/");
  const file = parts[parts.length - 1].replace(/\.md$/i, "");
  const parent = parts.length > 1 ? parts[parts.length - 2] : "";
  const rule = cls.nameFrom || "";
  let name;
  if (rule.includes("上一级文件夹")) name = parent;
  else if (rule.includes("文件名")) name = file;
  else name = (typeof fm?.["名称"] === "string" && fm["名称"]) || (/^readme$/i.test(file) ? parent : file);
  const strip = rule.match(/去掉[“"「']?(.+?)[”"」']?$/);
  if (strip && name.startsWith(strip[1])) name = name.slice(strip[1].length);
  if (cls.names?.stripDate) name = name.replace(/^\d{4}-?\d{2}-?\d{2}[-_ ]?/, "") || name;
  return name;
}

/** 状态：用户自己的值按“状态对照”（没写就按默认叫法）归到三个阶段之一；归不了的是“未归类”，没有这个字段的是“没标”。raw 是他自己的叫法，照原样显示 */
export function objectStatus(fm, cls) {
  if (statusOff(cls)) return { raw: null, status: NO_STATUS };
  let raw = fm && !/[\\/]/.test(cls.statusField || "") ? fm[cls.statusField || DEFAULT_STATUS_FIELD] : undefined;
  // Obsidian 里属性常被写成列表：只有一个值的照认，几个值的不猜
  if (Array.isArray(raw)) raw = raw.length === 1 && typeof raw[0] === "string" ? raw[0] : undefined;
  if (raw === undefined || raw === "") return { raw: null, status: NO_STATUS };
  if (!classPhases(cls)) return { raw, status: raw }; // 没有生命周期的类：照原样
  const own = (o) => (o && Object.hasOwn(o, raw) ? o[raw] : null);
  const phase = own(cls.statusMap) || toPhase(cls.type, raw); // 直接写阶段名（“进行中”）的也认
  if (!PHASES.includes(phase)) return { raw, status: UNSORTED };
  return { raw, status: phase || UNSORTED };
}

/** 日常只认文件开头。正文里的状态只供升级检查预填，不是登记字段。 */
export function readObjectStatus(text, cls) {
  return objectStatus(head(text), cls);
}

/** “叫法”既可以是正文小标题，也可以是同目录的一份文件，如 动态.md。外置往来按同一套可写规矩处理，读取本身不改文件。 */
export function readObjectSections(root, rel, cls) {
  const text = readFileSync(join(root, rel), "utf8");
  const secs = sections(text);
  const out = {};
  for (const key of SECTION_KEYS) {
    const folderObject = /\/README\.md$/i.test(rel);
    const registered = cls.names?.sections?.[key];
    const sibling = key === '往来记录' && folderObject && isFile(join(root, dirname(rel), '往来记录.md'));
    const name = sibling && (!registered || registered === key) ? '往来记录.md'
      : registered && (!/\.md$/i.test(registered) || folderObject) ? registered : key;
    if (/\.md$/i.test(name)) {
      const safe = safeRel(name) && !/[\\/]/.test(name);
      const path = join(dirname(rel), name).replace(/\\/g, "/");
      const abs = join(root, path);
      const found = safe && isFile(abs) && !lstatSync(abs).isSymbolicLink();
      out[key] = { path, found, text: found ? readFileSync(abs, "utf8") : "" };
    } else {
      const selected = name === DATED_HEADINGS ? secs.filter((s) => /^\d{4}[-./年]\d{1,2}/.test(s.title)) : secs.filter((s) => s.title === name || name.split(/\s+\/\s+/).includes(s.title));
      out[key] = { path: rel, found: selected.length > 0, text: selected.map((s) => s.body).join("\n") };
    }
  }
  return out;
}

/** 只读文件开头那一小块（不通读）：最多 limit 个字节 */
export function readHead(abs, limit = 16384) {
  let fd;
  try {
    fd = openSync(abs, "r");
    const buf = Buffer.alloc(limit);
    return buf.subarray(0, readSync(fd, buf, 0, limit, 0)).toString("utf8");
  } catch { return ""; } finally { if (fd !== undefined) closeSync(fd); }
}

/**
 * 一类对象的清单：[{ rel, name, raw, status }]。开头写了“类型”、又不是这一类的不算（旧结构项目层里的近期要事、往来记录这些）；
 * README、索引不算；登记的往来记录文件夹里的不算。
 */
export function listObjects(root, cls, { logDir = null } = {}) {
  const out = [];
  const seen = new Set();
  const pats = cls.patterns && cls.patterns.length ? cls.patterns : DEFAULT_PATTERNS;
  for (const pat of pats) {
    // 最后一段写死了文件名的（*/README.md、*/*/项目总览.md）照认；用 * 认的，README、索引这类不算对象
    const literal = !pat.split("/").pop().includes("*");
    for (const rel of matchFiles(root, cls.folder, [pat])) {
      if (seen.has(rel)) continue;
      if (!literal && (NOT_OBJECT.test(rel.split("/").pop()) || isSummaryName(rel.split("/").pop()))) continue;
      if (logDir && rel.startsWith(`${logDir}/`)) continue;
      const text = readHead(join(root, rel));
      const fm = head(text);
      const t = fm && typeof fm["类型"] === "string" ? fm["类型"] : "";
      if (t && t !== cls.type && TYPE_ALIAS[t.toLowerCase()] !== cls.type) continue;
      seen.add(rel);
      out.push({ rel, name: objectName(rel, fm, cls), ...readObjectStatus(text, cls) });
    }
  }
  // 固定按 en-US 排：不跟电脑的系统语言走（中文 Windows 默认按拼音排），各台电脑列出来的先后一样
  return out.sort((x, y) => x.rel.localeCompare(y.rel, "en-US"));
}
/** 用户自己的“类型”值（英文的）当成哪一类 */
const TYPE_ALIAS = { project: "项目", client: "客户", customer: "客户", product: "产品", case: "案例", contact: "联系人", 团队: "联系人", 团队成员: "联系人", 对接人: "联系人", 客户对接人: "联系人", 人物: "联系人", 人脉: "联系人", partner: "伙伴", 合作方: "伙伴", 供应商: "伙伴", 合作伙伴: "伙伴", 稿件: "作品", 小红书稿件: "作品", 公众号稿件: "作品", 抖音稿件: "作品", 视频号稿件: "作品", post: "作品" };

/** 相对路径 rel 被哪几类登记认成对象（和 listObjects 同一套认法：README、索引、开头写着别的类型的都不算） */
export function classesOf(root, mapping, rel) {
  const r = cleanPath(rel).normalize("NFC");
  const logDir = mapping.positions[LOG_KEY].path;
  return mapping.classes.filter((cls) => (cls.folder === "." || r.startsWith(`${cls.folder.normalize("NFC")}/`)) && listObjects(root, cls, { logDir }).some((o) => o.rel.normalize("NFC") === r));
}

/** 属于哪一类；不属于返回 null。同一份文件被两类认到时取文件夹更深的那一类 */
export function classOf(root, mapping, rel) {
  return classesOf(root, mapping, rel).sort((a, b) => b.folder.length - a.folder.length)[0] || null;
}

/** 这一类允许不允许往原文件里写（约定 9.5）：标了“可写”，而且四个小节的叫法都对上了 */
export function writable(cls) {
  return Boolean(cls?.names?.writable) && !/[\\/]/.test(cls.statusField || "") && SECTION_KEYS.every((k) => {
    const v = cls.names.sections[k];
    return v && (!/\.md$/i.test(v) || (k === "往来记录" && safeRel(v) && !/[\\/]/.test(v)));
  });
}

/** 写不进原文件时，往来记到哪份文件（约定 9.5）：<往来记录文件夹>/<类型>-<名称>.md */
export function logFileFor(mapping, cls, name) {
  return `${mapping.positions[LOG_KEY].path}/${cls.type}-${String(name).replace(/[\\/:*?"<>|]/g, "-")}.md`;
}

/**
 * 创作资料（2026-12-08 A梦 定，给工作台的内容模块读）：写稿时参考哪些文件。表头一字不改：
 * | 用途 | 文件或文件夹 | 用于 | 确认 |；用途的默认说法见 CREATION_USES，也认老板自己的叫法；“用于”空着是所有平台都用。
 */
export const CREATION_SECTION = "创作资料";
export const CREATION_HEAD = ["用途", "文件或文件夹", "用于", "确认"];
export const CREATION_USES = ["人设与定位", "风格与口吻", "写法", "样本", "不能碰的", "产品事实"];
export function readCreation(text) {
  const t = sectionTable(String(text || "").replace(/^\uFEFF/, ""), CREATION_SECTION);
  if (!t) return { listed: false, rows: [], problems: [] };
  if (CREATION_HEAD.some((h, i) => t.head[i] !== h)) return { listed: true, rows: [], problems: [`“${CREATION_SECTION}”的表头要一字不改：${CREATION_HEAD.join(" | ")}（现在是：${t.head.join(" | ") || "空的"}）`] };
  const rows = [], problems = [];
  for (const [use, where, forWhat = "", confirm = ""] of t.rows) {
    const path = cleanPath(where);
    if (!use && !path) continue;
    if (!use || !path) { problems.push(`“${CREATION_SECTION}”里有一行缺用途或位置：${use || "（没写用途）"} | ${where || "（没写位置）"}`); continue; }
    if (isAbs(where) || !safeRel(path)) { problems.push(`“${CREATION_SECTION}”里“${use}”要写知识库里面的文件或文件夹（现在是 ${where}）`); continue; }
    rows.push({ use, path, for: String(forWhat || "").trim(), confirm: String(confirm || "").trim() || "待确认" });
  }
  return { listed: true, rows, problems };
}

/** 位置在不在（文件或文件夹） */
export const positionExists = (root, p) => existsSync(join(root, p));
