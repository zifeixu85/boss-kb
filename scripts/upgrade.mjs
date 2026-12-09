#!/usr/bin/env node
// 老板知识库：升级检查（约定“骨架与对象格式”9.6）。读已有的知识库，对出和工作台要的结构的差异，
// 登记对照表、补老板同意的那几项、在 AGENTS.md 里加一段。不搬、不改名；默认只读，带 --write 才写。
// 先按目录和文件内的状态线索找事项入口，每类抽样看叫法；要补字段的对象再核当前状态和日期。读对照表用 mapping.mjs；先看目录请老板划范围、读正文出“我看到的你”是梳理（references/梳理已有资料.md），不在这里。
//
// 用法：
//   node upgrade.mjs "<知识库>"                         只读：出差异清单（三种）和草案
//   node upgrade.mjs "<知识库>" --json                  草案写成 JSON（给 AI 改：位置、每类怎么认、状态对照、叫法）
//   node upgrade.mjs "<知识库>" --json-out "<草案.json>"  草案由脚本自己用 UTF-8（无 BOM）写进文件，不经过终端（Windows PowerShell 用 > 存会变 UTF-16）
//   node upgrade.mjs "<知识库>" --plan "<草案.json>"    按改过的草案再出一遍清单（还是只读），要写的全文都打出来
//   node upgrade.mjs "<知识库>" [--plan …] --write [--accept 建-收件箱,补状态-项目] [--no-map]
//       老板确认后才带 --write：写对照表；AGENTS.md 加一段（--registration-only 只写登记；--no-map 暂缓写入）；--accept 里点名的补和建才做（all 含建报告、建收件箱，不建-报告 排除；别的文件夹必须点名）
//   --exclude "资料/试写,旧事项.md"  老板说不算事项的路径：登记进“不读”名单，以后检查不再问
// 退出码：0 正常，1 参数或草案不对，2 文件夹不存在。
import { layoutMoves, moveLayout } from "./layout-move.mjs";
import { putRegistration, resolveRegistration, legacyProfiles } from "./registration.mjs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, lstatSync, realpathSync, unlinkSync, writeFileSync, copyFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import {
  TYPE_LIBRARY, ROOT_PROFILE, LOG_KEY, POSITION_KEYS, POSITION_HEAD, FOCUS_HEAD, NAMES_HEAD, SECTION_KEYS, FIELD_KEYS, UPGRADED_SECTION, UPGRADED_HEAD,
  STRIP_DATE_KEY, WRITABLE_KEY, DATED_HEADINGS, DEFAULT_STATUS_FIELD, NO_STATUS, UNSORTED, PHASES, hasPhases, defaultLabels, toPhase, isCustomType, customTypeProblem, classPhases, STATUS_OFF, statusOff,
  readMapping, hasProjectTeam, listObjects, categoryOf, CATEGORY_KEY, CREATION_SECTION, CREATION_HEAD, readCreation, handbookFormat, matchFiles, isSummaryName, isNewSkeleton, head, readHead, sections, formatStatusMap, cleanPath, writable, safeRel, rootPatterns, OLD_PROFILE, OLD_CLASS, sectionTable,
} from "./mapping.mjs";
import { STATUS_KEYS, FIELD_SYNONYM, bodyStatusClue, bodyOf, missingFields, fieldKey, objectFieldPlan, insertFields } from "./upgrade-fields.mjs";
import { resolveLayout, locations, normalizeInputPath, isMainModule, stamp, today, writeTextAtomic, realInside, readRuleText } from "./access-lib.mjs";
import { resolveLayout as checkLayout } from "./lib.mjs";
import { discoverItems, combineLocations, itemLocations, readItemTable, tableRowFor } from "./upgrade-items.mjs";
import { EXCLUDE_LABEL } from "./lib.mjs";
import { analyzeTidy, tidyAdvice } from "./upgrade-tidy.mjs";
import { creationCandidates, creationTable, creationSay } from "./upgrade-creation.mjs";
import { DEFAULT_BUILD, REPORT_PARTS, reportPartReadme, findAnchor, proposePlace, existingReport, logPlace } from "./upgrade-places.mjs";

export const MAP_START = "<!-- 知识库对照 开始｜由老板知识库的升级检查维护，再检查一次会整段替换；我自己的话写在这段外面 -->";
export const MAP_END = "<!-- 知识库对照 结束 -->";
const MAP_START_RE = /<!--\s*知识库对照 开始[^\n]*-->/;
/** 给工作台检测用的那句话（boss-workbench 的 kb-check.mjs 里是同一句） */
export const TRIGGER = "检查一下我的知识库";

const SKIP = new Set(["工作台", "node_modules", ".git", ".obsidian", ".trash"]);
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isLinkPath = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const day = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : "未知");
const base = (rel) => rel.split("/").pop();
const itemFolder = (root, rel) => isFile(join(root, rel, 'README.md')) && (
  isFile(join(root, rel, '动态.md')) || isDir(join(root, rel, '资料')) || ['output','产出','草稿'].some(name => isDir(join(root, rel, name))));

/** 领域文件夹的名字正好是别的一类（工作/客户/ 一家一份）：不当领域，留给那一类自己认。“产品”“客户与项目”是手册里的领域，不在这里 */
const DOMAIN_IS_TYPE = /^(?:\d+[-_、 ]*)?(客户|商机|线索|联系人|人脉|通讯录|团队|伙伴|合作方|供应商|渠道|门店|案例|作品)$/;
/**
 * 手册的工作层：最外层叫“工作”的文件夹，下面一层是领域，再下面一件事一个文件夹（README.md 加 动态.md / 资料 / 成果文件夹）。
 * 返回 { folder, domains, patterns }；领域全算进来时认法写两层通配加 README.md（以后新开领域、新建事项都认得到），有留给别的类的就按领域逐个写。
 */
function handbookWork(root, dirs, taken) {
  const top = dirs.find((d) => d.level === 1 && /^(?:\d+[-_、 ]*)?工作$/.test(base(d.rel)) && !taken.some((t) => d.rel === t || d.rel.startsWith(`${t}/`)));
  if (!top) return null;
  const subs = dirs.filter((d) => d.level === 2 && d.rel.startsWith(`${top.rel}/`));
  const items = (domain) => dirs.filter((d) => d.level === 3 && d.rel.startsWith(`${domain}/`) && itemFolder(root, d.rel));
  const domains = subs.filter((d) => !itemFolder(root, d.rel) && !DOMAIN_IS_TYPE.test(base(d.rel)) && items(d.rel).length).map((d) => base(d.rel));
  if (!domains.length) return null;
  const rest = subs.filter((d) => !domains.includes(base(d.rel)) && (DOMAIN_IS_TYPE.test(base(d.rel)) || itemFolder(root, d.rel)));
  return { folder: top.rel, domains, patterns: rest.length ? domains.map((d) => `${d}/*/README.md`) : ["*/*/README.md"] };
}

/**
 * 没认进任何一类、也不是哪个位置的最外层文件夹（2026-12-09）：各说一句为什么、想放上工作台怎么办。
 * 只告诉老板，不改登记；“搭好后体检”照这一段回答“我的哪些东西工作台上看不到”。
 */
function unclaimedFolders(root, dirs, { positions, classes, discovery }) {
  const used = [
    ...positions.filter((p) => !["没有", "用到时再建"].includes(p.state)).map((p) => p.path),
    ...classes.filter((c) => c.folder && c.folder !== ".").map((c) => c.folder),
    ...classes.flatMap((c) => { try { return listObjects(root, c).map((o) => o.rel); } catch { return []; } }),
    ...[...discovery.objects, ...discovery.uncertain].map((o) => o.rel).filter(Boolean),
  ].filter(Boolean);
  const out = [];
  for (const d of dirs.filter((x) => x.level === 1)) {
    const name = base(d.rel);
    if (name.startsWith(".") || /^(工作台|助理)$/.test(name) || ASSISTANT_HINT.test(name)) continue;
    if (used.some((u) => u === d.rel || u.startsWith(`${d.rel}/`))) continue;
    const notes = mdUnder(root, d.rel, 4).filter((f) => !NOT_OBJECT.test(base(f))).length;
    let why;
    if (/^(?:\d+[-_、 ]*)?(规范|规则)$/.test(name)) why = "是给 AI 看的规矩，AI 照样会读，不当成一类放上工作台";
    else if (/^(?:\d+[-_、 ]*)?(收件箱|inbox)$/i.test(name)) why = "是收件箱，放还没整理的东西，不当成一类";
    else if (/^(?:\d+[-_、 ]*)?AI协作$/i.test(name)) why = "是知识库工具自己用的（登记、原件清单），不当成一类";
    else if (/^(?:\d+[-_、 ]*)?(关于我|生意|方法与判断|方法论)$/.test(name)) why = "是给 AI 看的背景（你是谁、生意怎么做、怎么判断），AI 照样会读，不当成一类；工作台的“资料”里能翻到";
    else if ((discovery.archived || []).some((a) => a === d.rel || a.startsWith(`${d.rel}/`)) || /归档|存档|备份|旧版|archive/i.test(name)) why = "像归档、旧版或备份，里面的不算在办的事；还在办的挪回原来的文件夹就认得到";
    else if (/^(?:\d+[-_、 ]*)?(data|模板|附件|assets?|templates?)$/i.test(name)) why = "是原件、模板或附件，不当成一类；工作台的“资料”里照样能翻到";
    else if (!notes) why = existsSync(join(root, d.rel)) && readdirSync(join(root, d.rel)).filter((n) => !n.startsWith(".")).length ? "里面没有 .md 笔记，没法当成一类；工作台的“资料”里能看到这些文件" : "是空的";
    else why = `里面有 ${notes} 份笔记，我没认出是哪一类。想放上工作台，说“把 ${name} 登记成一类”；只是记下来看看的，再加一句“不用状态”`;
    out.push({ folder: d.rel, notes, why });
  }
  return out;
}

/** 手册库里不当成一类的最外层文件夹：规矩、原件、归档、助理和工作台自己的位置 */
const NOT_RECORD = /^(?:\d+[-_、 ]*)?(规范|规则|data|归档|存档|助理|工作台|全局|工作|模板|附件|备份|archive|templates?|assets?)$/i;
/**
 * 手册库里只记录的几块（财务与资产、个人与家庭、知识与研究）：最外层、还没被别的位置和类占住、里面有笔记的文件夹，
 * 各登记成一类，状态字段写“不用”：只记录和展示，不问状态、不补开头字段。下面一层的文件夹（健康、阅读笔记）在工作台上是类别。
 */
function handbookRecords(root, dirs, taken, classes) {
  const out = [];
  for (const d of dirs.filter((x) => x.level === 1)) {
    const name = base(d.rel).replace(/^\d+[-_、 ]*/, "");
    if (NOT_RECORD.test(base(d.rel)) || base(d.rel).startsWith(".")) continue;
    if (taken.some((t) => t === d.rel || t.startsWith(`${d.rel}/`) || d.rel.startsWith(`${t}/`))) continue;
    if (Object.values(CLASS_HINT).some((re) => re.test(name)) || Object.values(POS_HINT).some((re) => re.test(name)) || ASSISTANT_HINT.test(name)) continue;
    if (!isCustomType(name) || customTypeProblem(name) || classes.some((c) => c.type === name) || out.some((c) => c.type === name)) continue;
    const cls = { type: name, folder: d.rel, patterns: ["*.md", "*/*.md"], nameFrom: "", statusField: STATUS_OFF, statusMap: {}, names: { sections: {}, fields: {}, stripDate: false, writable: false } };
    if (!listObjects(root, cls).length) continue;
    out.push({ ...cls, confirm: "待确认", state: "叫法不一样", unmapped: [], noStatus: false, others: [], asData: [], recordOnly: true });
  }
  return out.slice(0, 8);
}

/** 文件夹名像哪一样东西 */
const POS_HINT = {
  关于我: /关于我|自我说明|自我介绍|个人档案|说明书|我是谁|about[-_ ]?me|^me$/i,
  收件箱: /收件箱|inbox|待整理|待处理|临时|草稿/i,
  原件: /原始材料|原件|原始|附件|^raw$|attachments?/i,
  报告: /日志与报告|报告|周报|日报|月报|日志|复盘|reports?|journal|^(?:\d+[-_、])?(?:工作|每日|日常)?记录$/i,
};
/** 报告的弱叫法（复盘、日志、记录）：只认最外层或“全局”这类那一层里的；领域里面的（小红书/复盘）是那件事自己的复盘，不当全库的报告位置（外测 P1-11） */
const WEAK_REPORT = /^(?:\d+[-_、])?(?:(?:工作|每日|日常|每周)?(?:复盘|日志|记录)|journals?)$/i;
const STRONG_REPORT = /日志与报告|报告|周报|日报|月报|reports?/i;
const GLOBAL_LAYER = /^(?:\d+[-_、])?(全局|公共|通用|global|common|shared)$/i;
const reportLike = (rel) => {
  const parts = rel.split("/");
  if (STRONG_REPORT.test(parts[parts.length - 1])) return true;
  return WEAK_REPORT.test(parts[parts.length - 1]) && (parts.length === 1 || (parts.length === 2 && GLOBAL_LAYER.test(parts[0])));
};
const ASSISTANT_HINT = /^(助理|assistants?|agents|角色)$/i;
const USER_PAGE = [/^user\.md$/i, /^基本情况\.md$/, /我是谁|关于我|自我说明|自我介绍/];
/**
 * 类型库里每一类的文件夹名线索（2026-12-08 补全九类，加联系人）。按这个顺序认，先认到的那一类占住文件夹：
 * 人物档案（团队、伙伴、联系人、人脉、人物）先归联系人；文件开头自己写了“伙伴”的照他的叫法归伙伴。
 */
const CLASS_HINT = {
  项目: /项目|正在做|在做的事|进行中的事|projects?/i,
  客户: /客户|商机|线索|clients?|customers?|crm/i,
  产品: /产品|products?/i,
  案例: /案例|cases?/i,
  作品: /作品|已发布|posts?/i,
  联系人: /联系人|人脉|人物|通讯录|团队|成员|对接人|(?<!合作)伙伴|contacts?|people|^team$/i,
  伙伴: /伙伴|合作方|供应商|partners?|suppliers?/i,
  渠道: /渠道|channels?/i,
  门店: /门店|店铺|分店|stores?|shops?/i,
  主题: /主题|课题|topics?/i,
};
/** 位置没有时，说清它是做什么用的。助理、你是谁这一页不在这里：那两样归助理和工作台那边管，知识库这边不问、不建，已经有的才登记 */
const POS_PAGE = {
  关于我: "让 AI 了解你是谁、怎么跟你说话的地方",
  报告: "工作台的报告页（日报、周报）",
  收件箱: "工作台驾驶舱里“要你确认的资料”，也是拿不准放哪的东西先放的地方",
  原件: "核对原话和数字时用的原件",
};
/** 约定 11.2：升级检查和新建空库建出来的空文件夹，各放一份三行以内的 README：放什么、谁往里放、对应工作台哪一页 */
export const EMPTY_README = {
  收件箱: ["收件箱", "拿不准放哪的东西先放这里；AI 整理出来、要你确认的资料也会放进来。", "对应工作台驾驶舱里的“要你确认的资料”。"],
  报告: ["报告", "日报、周报会放在这里，由助理按时写。", "对应工作台的报告页。"],
  关于我: ["关于我", "你是谁、做什么、喜欢怎么被说话，AI 了解你时先读这里。", "你自己写，或者跟 AI 聊完让它整理进来。"],
  原件: ["原始材料", "聊天、通话、会议记录的原件放这里，只增不改。", "用来核对原话和数字，工作台不出页面。"],
  项目: ["项目", "有终点的事，一件一份文件。", "对应工作台“我关注的”里的项目。"],
  客户: ["客户", "付钱或可能付钱的人和公司，一位一份文件。", "对应工作台“我关注的”里的客户。"],
  产品: ["产品", "卖的东西，一样一份文件，价格写在里面。", "对应工作台“我关注的”里的产品。"],
};
export const emptyReadme = (key) => { const r = EMPTY_README[key]; return r ? `# ${r[0]}\n${r[1]}\n${r[2]}\n` : null; };

/** 根目录给人看的导航。规矩和登记仍在原处，这里只带路。 */
export function rootReadme(plan, accept = new Set()) {
  const pos = Object.fromEntries(plan.positions.map((p) => [p.key, p.path]));
  // 普通 Markdown 链接：指文件夹也能点开，哪种结构的库都过得了检查（双链指文件夹会被报成断链）
  const href = (path) => (/\s/.test(path) ? `<${path}>` : path);
  const link = (label, path) => `- [${label}](${href(path)})`;
  const entry = (key) => {
    const p = plan.positions.find((p) => p.key === key);
    return p && (!['没有', '用到时再建', '登记的找不到了'].includes(p.state) || accepted(accept, `建-${key}`)) ? [link(key, pos[key])] : [];
  };
  const focus = plan.classes.filter((c) => c.state !== "没有" || c.count).flatMap((c) => c.folder === "."
    ? [...new Set(c.patterns.map((p) => p.split("/")[0]))].map((f) => link(`${c.type}：${f}`, `${f}/`))
    : [link(c.type === "项目" ? "在办的事" : c.type, `${c.folder}/`)]);
  return `# 我的知识库\n\n这里放着关于我、在办的事和做事用的资料。人可以从这里找，AI 按登记找。\n\n## 从哪开始\n\n第一次来，先看关于我；要推进一件事，就到下面对应的入口。想接着补资料，跟 AI 说“继续建库”。\n\n## 主要入口\n\n${[
    ...entry("关于我"), ...focus, ...entry("原件"), ...entry("报告"),
  ].join("\n")}\n\n## 规矩和登记\n\n- [AGENTS.md](AGENTS.md)：AI 的工作规矩和知识库登记（各样东西放在哪、每类怎么认）。\n`;
}

/** 知识库这边不管的位置：没有就不提 */
const NOT_OURS = new Set(["助理", "你是谁这一页"]);
const CLASS_NEW_FOLDER = { 项目: "02-项目", 客户: "10-客户" };
// “都按你说的办”接受补齐项，外加新建报告、收件箱这两个文件夹；老板说“不建报告”（不建-报告）就去掉。
// 关于我、客户这些别的新文件夹仍要单独点名。
export const accepted = (accept, id) => !accept.has(`不${id}`) && (accept.has(id) || (accept.has("all") && (!id.startsWith("建-") || DEFAULT_BUILD.has(id))));

/**
 * 状态的常见叫法归到三个阶段（只是提议，老板确认才算）。先认已结束、再认未开始、最后进行中：“待签约”算未开始；
 * “搁着、暂停、等待”算已结束（以后可以恢复）；客户“沉默”算进行中（约定 10.2）。带“未、没、不”的否定说法（未完成、未成交）不猜，留给老板说
 */
const PHASE_SYNONYM = [
  [/完成|完结|结束|结项|归档|取消|作废|流失|放弃|无效|下架|下线|关停|关闭|终止|停止|废弃|停了|不再|失败|暂停|搁|挂起|等待|已发布|^已发$|^(done|completed?|finished|archived?|closed|cancell?ed|lost|churn(ed)?|inactive|dropped|waiting|paused?|on[-_ ]?hold|published|terminated|stopped)$/i, "已结束"],
  [/潜在|意向|线索|在谈|洽谈|报价|方案|需求|待签|初聊|接触|跟进|筹备|计划|待启动|待开始|草稿|想学|观察|^(todo|planned|backlog|idea|lead|prospect|draft|not[-_ ]?started|new)$/i, "未开始"],
  [/进行|推进|在做|执行|合作|交付|成交|签约|已签|售后|复购|维护|在卖|营业|在学|沉默|开发|测试|上线|启动|^(active|doing|in[-_ ]?progress|ongoing|blocked|pending|customer|dormant|won)$/i, "进行中"],
];
/** 带否定的（未完成、暂不合作、无意向、待完成）、带“成功”的（签约成功算进行中还是已结束说不准）不猜，留给老板说 */
const UNSURE = /未|没|不|非|无|暂不|待.*完成|成功/;
const SURE = new Set(["未开始", "还没开始", "不再合作", "暂停"]);
/**
 * 从正文的口语里认状态（2026-11-26 实测：真实资料不会写“状态：”，写的是“进行中。”“先放着，等过完年再说。暂停。”“已经弄完了。”“在合作。”）。
 * 把正文切成短句，按下面的说法找；“要在 12 月 20 号前做完”这种说以后的不算完成。几个短句说法冲突、或是“有点悬”“没续”这种，算拿不准，问老板。
 * 返回 { value: 写进开头的叫法（老板自己的原话）, seen: 原句, phase, unsure }；什么都没看到返回 null。
 */
const CLUES = [
  // 先认老板定过的
  { re: /报了?价(还)?没回|报过价没回|报了价/, phase: "未开始" },
  { re: /有点悬|说不准|不好说|可能不续|可能要黄|不确定/, unsure: true },
  { re: /没续|不续了|没再合作/, unsure: true, only: "客户" },
  { re: /(已经?)?(弄|做|办)完了|已完成|完成了|做完了|结束了|结项了|没谈成|没成交|黄了|不做了|取消了|不搞了/, phase: "已结束" },
  { re: /暂停|先放着|先放一放|搁置|搁着|停一停|先不做/, phase: "已结束" },
  { re: /^(还在)?进行中|正在做|在推进|推进中|接下来|下一步[:：]/, phase: "进行中" },
  { re: /在合作|合作中|一直在合作|长期合作|还在用|方案中|还在谈|在谈/, phase: "进行中" },
  { re: /有意向|还没开始|准备做|打算做/, phase: "未开始" },
  { re: /^(在卖|上架了|有在卖)/, phase: "进行中", only: "产品" },
];
const FUTURE = /要在|之前|前做|争取|计划|打算|准备|希望|想在/;
export function statusFromText(type, text) {
  const body = String(text || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---/, "");
  const clauses = body.split(/[\n。！!；;]+/).map((x) => x.replace(/^[\s#>*\-]+/, "").trim()).filter((x) => x && x.length <= 30);
  const hits = [];
  for (const cl of clauses) {
    for (const c of CLUES) {
      if (c.only && c.only !== type) continue;
      const m = cl.match(c.re);
      if (!m) continue;
      if (c.phase === "已结束" && FUTURE.test(cl)) continue; // 说的是以后
      hits.push({ ...c, clause: cl, word: m[0] });
      break;
    }
  }
  if (!hits.length) return null;
  const decided = hits.find((h) => /报/.test(h.word));
  if (decided) return { value: decided.word, seen: decided.clause, phase: decided.phase, unsure: false };
  const unsure = hits.find((h) => h.unsure);
  if (unsure) return { value: "", seen: unsure.clause, phase: null, unsure: true };
  const phases = [...new Set(hits.map((h) => h.phase))];
  if (phases.length > 1) return { value: "", seen: hits.map((h) => h.clause).join("；"), phase: null, unsure: true };
  const last = hits[hits.length - 1]; // 同一个意思说了几遍，取最后一句（多半是最近写的）
  const word = last.word.replace(/^(已经|还在|一直)/, "").replace(/[:：]$/, "") || last.word;
  return { value: /^(接下来|下一步)$/.test(word) ? "进行中" : word, seen: last.clause, phase: last.phase, unsure: false };
}

/** 老板定过的几种说法，先认（2026-11-26：“报了价没回”算未开始） */
const DECIDED = [[/报了?价|报过价|发了?方案|等.*回(复|话)?$/, "未开始"]];
const guessPhase = (value) => toPhase("项目", value) || DECIDED.find(([re]) => re.test(value))?.[1] || (UNSURE.test(value) && !SURE.has(value) ? null : PHASE_SYNONYM.find(([re]) => re.test(value))?.[1] || null);
const SECTION_SYNONYM = {
  现在: /^(现在|当前状态|现状|当前进展|当前情况|当前判断与下一步|状态)/,
  下一步: /^(下一步|待办|todo|next)/i,
  往来记录: /^(往来记录|关键进展|过程日志|跟进记录|沟通记录|进展记录|时间线|日志)/,
  来源: /^(来源|参考|证据|资料与成果入口)/,
};
const DATED = /^\d{4}[-./年]\d{1,2}/;

/** 列出知识库里的文件夹（到第 depth 层）：相对路径、层数。跳过点开头的、工作台、老板登记“不读”的 */
function listDirs(root, depth, noRead, start = "") {
  const out = [];
  const blocked = (rel) => noRead.some((d) => rel.toLowerCase() === d.toLowerCase() || rel.toLowerCase().startsWith(`${d.toLowerCase()}/`));
  const walk = (rel, level) => {
    let names = [];
    try { names = readdirSync(join(root, rel)).sort(); } catch { return; }
    for (const name of names) {
      if (name.startsWith(".") || SKIP.has(name)) continue;
      const r = rel ? `${rel}/${name}` : name;
      if (isLinkPath(join(root, r)) || !isDir(join(root, r)) || blocked(r)) continue;
      out.push({ rel: r, level });
      if (level < depth) walk(r, level + 1);
    }
  };
  walk(start, 1);
  return out;
}

/** 登记前的体检只辨认目录，不读事项正文。没有全局层时，也认工作目录下的事项写法。 */
export function unregisteredStructure(root, noRead = []) {
  const dirs = listDirs(root, 1, noRead);
  if (!dirs.length) return "还没建库";
  if (dirs.some(d => d.rel === "工作")) {
    if (findAnchor(dirs)) return "手册结构";
    if (listDirs(root, 2, noRead, "工作").some(d => itemFolder(root, d.rel))) return "手册结构";
  }
  return "自有结构";
}

/** 文件夹里的 .md（到第 depth 层）：相对这个文件夹的路径 */
function mdUnder(root, folder, depth) {
  const out = [];
  const walk = (rel, level) => {
    let entries = [];
    try { entries = readdirSync(join(root, folder, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP.has(e.name)) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (level < depth) walk(r, level + 1); } else if (/\.md$/i.test(e.name)) out.push(r);
    }
  };
  walk("", 1);
  return out;
}

const NOT_OBJECT = /^(readme|readme-知识库|index|索引|agents|claude)\.md$/i;

/** 看一个文件夹里的对象是怎么放的：一份一个、带前缀的、还是每个文件夹里一份同名的。返回 { patterns, nameFrom, hintText } */
function detectLayout(root, folder) {
  const files = mdUnder(root, folder, 3);
  const direct = files.filter((f) => !f.includes("/") && !NOT_OBJECT.test(f) && !isSummaryName(f));
  // 每个文件夹里一份同名文件（*/README.md、*/*/项目总览.md）
  const groups = new Map();
  const parents = new Map();
  for (const f of files) {
    const parts = f.split("/");
    if (parts.length < 2) continue;
    const key = `${parts.length}|${parts[parts.length - 1]}`;
    groups.set(key, (groups.get(key) || 0) + 1);
    parents.set(key, (parents.get(key) || new Set()).add(parts[parts.length - 2]));
  }
  let best = null;
  for (const [key, n] of groups) {
    const [depth, name] = [Number(key.split("|")[0]), key.slice(key.indexOf("|") + 1)];
    if (/^readme-知识库\.md$/i.test(name) || (/^(index|索引)\.md$/i.test(name))) continue;
    // 名称取上一级文件夹，上一级却都叫同一个名字（<项目>/对标/对标链接.md）：这是每件事里的资料，不是一件件事（外测 P1-11）
    if (parents.get(key).size < n) continue;
    const strong = /总览|概览|母舰|readme/i.test(name);
    if (n < 2 && !(strong && n >= 1 && !direct.length)) continue;
    if (!best || n > best.n || (n === best.n && strong && !best.strong)) best = { depth, name, n, strong };
  }
  if (best && best.n >= Math.max(direct.length, 1)) {
    const pattern = `${"*/".repeat(best.depth - 1)}${best.name}`;
    if (pattern === "*/README.md" && !direct.length) return { patterns: [], nameFrom: "", hintText: best.name };
    return { patterns: [pattern], nameFrom: "上一级文件夹名", hintText: best.name };
  }
  if (direct.length) {
    // 多数文件带同一个前缀（客户-云杉.md）
    const counts = new Map();
    for (const f of direct) { const m = f.match(/^([^\d\s][^-—_]{0,8}[-—_])/); if (m) counts.set(m[1], (counts.get(m[1]) || 0) + 1); }
    const [prefix, n] = [...counts].sort((a, b) => b[1] - a[1])[0] || [null, 0];
    if (prefix && n >= 2 && n === direct.length) return { patterns: [`${prefix}*.md`], nameFrom: `文件名去掉“${prefix}”`, hintText: prefix };
    const grouped = files.filter((f) => f.split("/").length === 2 && !NOT_OBJECT.test(base(f)));
    return { patterns: grouped.length ? ["*.md", "*/*.md"] : [], nameFrom: "", hintText: "" };
  }
  const grouped = files.filter((f) => f.split("/").length === 2 && !NOT_OBJECT.test(base(f)));
  return { patterns: grouped.length ? ["*/*.md"] : [], nameFrom: "", hintText: "" };
}

/** 抽几份文件的开头，看字段和小标题是怎么叫的 */
function detectNames(root, type, objects, sampleSize = 12) {
  const sample = objects.slice(0, sampleSize);
  const keyCount = new Map();
  const values = new Map();
  const headingCount = Object.fromEntries(SECTION_KEYS.map((k) => [k, new Map()]));
  let dated = 0;
  let withHead = 0;
  let siblingLog = 0;
  for (const o of sample) {
    const text = readHead(join(root, o.rel));
    const fm = head(text);
    if (fm) {
      withHead += 1;
      for (const [k, v] of Object.entries(fm)) {
        keyCount.set(k, (keyCount.get(k) || 0) + 1);
        if (typeof v === "string" && v) values.set(k, (values.get(k) || new Set()).add(v));
      }
    }
    const titles = sections(text).map((s) => s.title);
    if (isFile(join(root, dirname(o.rel), "动态.md"))) siblingLog += 1;
    if (titles.filter((t) => DATED.test(t)).length >= 2) dated += 1;
    for (const key of SECTION_KEYS) {
      const hit = titles.find((t) => SECTION_SYNONYM[key].test(t) && !(key === "现在" && /下一步/.test(t) && titles.some((x) => x !== t && SECTION_SYNONYM.现在.test(x))));
      if (hit) headingCount[key].set(hit, (headingCount[key].get(hit) || 0) + 1);
    }
  }
  const top = (map) => [...map].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
  const statusField = STATUS_KEYS.find((k) => keyCount.has(k)) || [...keyCount.keys()].find((k) => /status|stage|状态|阶段/i.test(k)) || "";
  const statusValues = statusField ? [...(values.get(statusField) || [])] : [];
  const statusMap = {};
  const unmapped = [];
  for (const v of statusValues) {
    if (!hasPhases(type) || (TYPE_LIBRARY[type] || {})[v]) continue; // 默认叫法本来就认得
    const phase = guessPhase(v);
    if (phase) statusMap[v] = phase; else unmapped.push(v);
  }
  const names = { sections: {}, fields: {}, stripDate: false, writable: false };
  for (const key of SECTION_KEYS) { const h = top(headingCount[key]); if (h) names.sections[key] = h; }
  if (!names.sections.往来记录 && dated && dated >= Math.ceil(sample.length / 2)) names.sections.往来记录 = DATED_HEADINGS;
  if (!names.sections.往来记录 && siblingLog >= Math.ceil(sample.length / 2) && siblingLog) names.sections.往来记录 = "动态.md";
  for (const key of FIELD_KEYS) {
    const hits = [...keyCount.keys()].filter((k) => FIELD_SYNONYM[key].test(k));
    if (hits.length && !(hits.length === 1 && hits[0] === key)) names.fields[key] = key === "工作文件夹" ? hits : [hits[0]];
  }
  return { statusField, statusMap, unmapped, names, sampled: sample.length, withHead };
}

const latestOf = (root, rels) => rels.reduce((m, r) => { try { return Math.max(m, statSync(join(root, r)).mtimeMs); } catch { return m; } }, 0);

/** 按草案里一类的写法数一数对象（改了草案要重新数） */
function countClass(root, cls, logDir) {
  const objects = listObjects(root, { ...cls, names: cls.names || {} }, { logDir });
  const by = {};
  for (const o of objects) by[o.status] = (by[o.status] || 0) + 1;
  return { objects, by };
}

/** 一类没登记过的对象：在目录里找像它的文件夹，看里面怎么放的 */
function draftClass(root, type, dirs, taken) {
  const cands = [];
  for (const d of dirs.filter((x) => x.level <= 2 && CLASS_HINT[type].test(base(x.rel)) && !(type === "案例" && /素材/.test(base(x.rel))))) {
    if (itemFolder(root, d.rel)) continue; // 这是事项本身，不是装着若干事项的分类目录
    if (taken.some((t) => d.rel === t || d.rel.startsWith(`${t}/`))) continue;
    if (cands.some((c) => d.rel.startsWith(`${c.folder}/`))) continue;
    const lay = detectLayout(root, d.rel);
    // 文件名明明是别的类（“客户-云杉.md”放在名字带“项目”的文件夹里）：不算这一类
    const other = Object.entries(CLASS_HINT).find(([t, re]) => t !== type && lay.hintText && re.test(lay.hintText) && !CLASS_HINT[type].test(lay.hintText));
    if (other) continue;
    const cls = { type, folder: d.rel, patterns: lay.patterns, nameFrom: lay.nameFrom, statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: {} };
    const objects = listObjects(root, cls);
    if (!objects.length) continue;
    cands.push({ folder: d.rel, lay, objects, latest: latestOf(root, objects.map((o) => o.rel)) });
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.objects.length - a.objects.length || b.latest - a.latest);
  const main = cands[0];
  // 文件夹里有一个名字也像这一类的子文件夹（3-客户需求库/企业客户/），里面一家一份：只认它，顶层的多半是汇总资料
  const subs = main.objects.map((o) => o.rel.slice(main.folder.length + 1).split("/")).filter((p) => p.length === 2 && CLASS_HINT[type].test(p[0]));
  const counts = new Map();
  for (const [d] of subs) counts.set(d, (counts.get(d) || 0) + 1);
  const only = [...counts].filter(([, n]) => n >= 2);
  if (only.length === 1 && main.objects.some((o) => !o.rel.slice(main.folder.length + 1).includes("/"))) {
    main.lay = { ...main.lay, patterns: [`${only[0][0]}/*.md`], nameFrom: "" };
    main.objects = listObjects(root, { type, folder: main.folder, patterns: main.lay.patterns, nameFrom: "", statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: {} });
    main.asData = matchFiles(root, main.folder, ["*.md"]).filter((r) => !isSummaryName(r.split("/").pop()) && !NOT_OBJECT.test(r.split("/").pop()));
  }
  // 认法一致的同类可以原地登记多处，不必搬到最多的那个文件夹。
  const compatible = cands.filter((c) => c.lay.nameFrom === main.lay.nameFrom);
  const combined = combineLocations(compatible.map((c) => ({ folder: c.folder, patterns: c.lay.patterns })));
  if (compatible.length > 1) {
    main.folder = combined.folder;
    main.lay.patterns = combined.patterns;
    main.objects = [...new Map(compatible.flatMap((c) => c.objects).map((o) => [o.rel, o])).values()];
  }
  const seen = detectNames(root, type, main.objects);
  const names = seen.names;
  if (main.lay.nameFrom.includes("上一级") && main.objects.filter((o) => /^\d{4}-?\d{2}-?\d{2}/.test(o.rel.split("/").slice(-2)[0])).length >= main.objects.length / 2) names.stripDate = true;
  return {
    type, folder: main.folder, confirm: "待确认", patterns: main.lay.patterns, nameFrom: main.lay.nameFrom,
    statusField: seen.statusField || DEFAULT_STATUS_FIELD, statusMap: seen.statusMap, names,
    state: "叫法不一样", unmapped: seen.unmapped, noStatus: !seen.statusField, sampled: seen.sampled,
    others: cands.filter((c) => !compatible.includes(c)).map((c) => ({ folder: c.folder, count: c.objects.length, latest: day(c.latest) })), asData: main.asData || [],
  };
}

/** 一样东西是不是用了默认写法（不用往对照表后四列里写） */
const UNIT = { 项目: "件", 客户: "家", 门店: "家" };
/** 库乱时，拿不准超过这么多处，第一屏只问一句，逐处的挪到明细 */
const TIDY_FOLD = 8;
/**
 * 人这一类的文件夹里，README 名录表（列名有 人 / 名称 / 姓名）里列了、但没有自己档案的人（客户对接人写在客户页里）。
 * 只认出来告诉老板，不当成对象登记：一行表格不是一份文件。
 */
export function rosterOf(root, cls, names) {
  if (categoryOf(cls.type, cls.names?.category) !== "人" || cls.folder === ".") return [];
  const have = new Set(names);
  const out = [];
  for (const rel of matchFiles(root, cls.folder, ["README.md", "*/README.md"])) {
    const lines = readHead(join(root, rel), 65536).replace(/\r\n/g, "\n").split("\n");
    for (let i = 0; i + 1 < lines.length; i++) {
      if (!lines[i].trim().startsWith("|") || !/^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) continue;
      const header = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
      const col = header.findIndex((h) => /^(人|名称|姓名|名字|联系人)$/.test(h));
      if (col < 0) continue;
      const whereCol = header.findIndex((h) => /在哪家|所在|公司|属于|单位/.test(h));
      // 表格前面最近的一行说明（“客户那边的对接人：”）当分组
      const intro = lines.slice(Math.max(0, i - 3), i).reverse().find((l) => l.trim() && !l.trim().startsWith("|"))?.trim().replace(/[:：]\s*$/, "") || "";
      const group = /对接人|团队|成员|伙伴|顾问|供应商/.test(intro) && intro.length <= 16 ? intro.replace(/^(客户)?那边的/, "客户").replace(/^#+\s*/, "") : "";
      for (const line of lines.slice(i + 2)) {
        if (!line.trim().startsWith("|")) break;
        const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((x) => x.trim());
        const name = (cells[col] || "").replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/, (m, a, b) => b || a).replace(/\[([^\]]+)\]\([^)]*\)/, "$1").replace(/\*\*/g, "").trim();
        if (!name || have.has(name) || out.some((r) => r.name === name)) continue;
        const columns = Object.fromEntries(header.map((h, k) => [h, (cells[k] || "").replace(/\*\*/g, "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").trim()]).filter(([h, v], k) => k !== col && h && v));
        out.push({ name, where: whereCol >= 0 ? (cells[whereCol] || "").replace(/\*\*/g, "").trim() : "", from: rel, group, columns });
      }
    }
  }
  return out;
}

const isDefaultClass = (c) => !c.patterns.length && !c.nameFrom && (!c.statusField || c.statusField === DEFAULT_STATUS_FIELD) && !Object.keys(c.statusMap || {}).length;

/**
 * 只读摸底：出一份草案（位置、每类怎么认）。已经登记过的照登记的来，不重新猜；旧结构按固定对照，不用问。
 */
export function scan(rootIn) {
  const root = resolve(rootIn);
  const mapping = readMapping(root);
  const layout = resolveLayout(root);
  const noRead = layout.noRead || [];
  const dirs = listDirs(root, 3, noRead);
  const numbered = dirs.some((d) => d.level === 1 && /^\d+[-_、]/.test(base(d.rel)));
  const proposedPath = (path) => numbered ? path : path.replace(/^\d+[-_、]/, '');
  const projectTeam = dirs.some(d => d.rel === "助理") && hasProjectTeam(root);
  const exists = (p) => existsSync(join(root, p));
  const kind = mapping.old ? "旧结构" : mapping.profile ? "已有登记" : "自己的结构";

  // 位置
  const positions = [];
  const pick = (key) => positions.find((p) => p.key === key);
  const findDir = (re, under = null) => dirs.filter((d) => (under ? d.rel.startsWith(`${under}/`) && d.level <= under.split("/").length + 1 : d.level <= 2) && re.test(base(d.rel)) && !itemFolder(root, d.rel))
    .sort((a, b) => a.level - b.level || a.rel.length - b.rel.length)[0]?.rel || null;
  const findDirWhere = (ok) => dirs.filter((d) => d.level <= 2 && ok(d.rel) && !itemFolder(root, d.rel))
    .sort((a, b) => a.level - b.level || a.rel.length - b.rel.length)[0]?.rel || null;
  // 报告、收件箱没有时放哪：先找“放全局性东西的那一层”（全局/、关于我或助理所在的那一层），再看编号习惯
  let anchor = null;
  const anchorNow = () => {
    const me = pick("关于我");
    const meOk = me && !["没有", "登记的找不到了"].includes(me.state);
    const assistant = mapping.positions["助理"].from === "登记" && exists(mapping.positions["助理"].path) ? mapping.positions["助理"].path : findDir(/^(助理|assistants?)$/i);
    return findAnchor(dirs, { me: meOk ? me.path : null, meIsFolder: meOk && POS_HINT.关于我.test(base(me.path)), assistant });
  };
  for (const key of ["关于我", "收件箱", "原件", "报告"]) {
    const cur = mapping.positions[key];
    // 原件不问、不建（约定 11.1）：登记了还没用上的，照旧算用到时再建，复查不当成缺口
    if (cur.from === "登记") positions.push({ key, path: cur.path, state: exists(cur.path) ? "已登记" : key === "原件" ? "用到时再建" : "登记的找不到了" });
    else if (key === "报告" && projectTeam && !noRead.includes("报告")) {
      const found = dirs.some(d => d.rel === "报告");
      positions.push({ key, path: "报告", state: found ? "叫法不一样" : "没有", why: "总助已经在用最外层的 报告 文件夹，接着用它" });
    }
    else if (exists(cur.path)) positions.push({ key, path: cur.path, state: "对得上" });
    else {
      // 关于我也可能是“全局”下面的一份文件；登记它的父目录，助理才有地方放。
      const g = (key === "报告" ? findDirWhere(reportLike) : findDir(POS_HINT[key])) || (key === "关于我" ? dirs.find((d) => d.level <= 2 && isFile(join(root, d.rel, "关于我.md")))?.rel : null);
      if (g) positions.push({ key, state: "叫法不一样", ...(key === "报告" ? existingReport(g) : { path: g, why: key === "收件箱" ? `你已有 ${g}，直接登记，不新建` : undefined }) });
      else if (key === "原件") positions.push({ key, path: proposedPath(cur.path), state: "用到时再建" });
      else if (key === "关于我") positions.push({ key, path: proposedPath(cur.path), state: "没有" });
      else { anchor ??= anchorNow(); positions.push({ key, state: "没有", ...proposePlace(key, { dirs, anchor, numbered }) }); }
    }
  }
  // 约定 11.1：原件不对应工作台的页面，没有就登记默认位置、用到时再建，不问、不建空文件夹
  const me = pick("关于我");
  {
    const cur = mapping.positions["你是谁这一页"];
    let p = null;
    if (cur.from === "登记") positions.push({ key: "你是谁这一页", path: cur.path, state: exists(cur.path) ? "已登记" : "登记的找不到了" });
    else if (me.state !== "没有") {
      let names = [];
      try { names = readdirSync(join(root, me.path)).filter((n) => /\.md$/i.test(n) && !NOT_OBJECT.test(n)); } catch { /* 没有就算了 */ }
      for (const re of USER_PAGE) { p = names.find((n) => re.test(n)); if (p) break; }
      const path = p ? `${me.path}/${p}` : `${me.path}/USER.md`;
      positions.push({ key: "你是谁这一页", path, state: !p ? "没有" : path === cur.path ? "对得上" : "叫法不一样" });
    } else positions.push({ key: "你是谁这一页", path: `${me.path}/USER.md`, state: "没有" });
  }
  {
    const cur = mapping.positions["助理"];
    if (cur.from === "登记") positions.push({ key: "助理", path: cur.path, state: exists(cur.path) ? "已登记" : "登记的找不到了" });
    else if (handbookFormat(resolveRegistration(root).text) && !projectTeam) {
      // 手册库仅预留这个目录，花名册和位置登记由 boss-team 建。
      positions.push({ key: "助理", path: cur.path, state: "没有" });
    } else {
      const own = `${me.path}/助理`;
      const g = projectTeam ? "助理" : exists(own) ? own : (me.state !== "没有" && findDir(ASSISTANT_HINT, me.path)) || findDir(/^(助理|assistants?)$/i);
      positions.push(g ? { key: "助理", path: g, state: g === cur.path ? "对得上" : "叫法不一样" } : { key: "助理", path: own, state: "没有" });
    }
  }
  {
    const cur = mapping.positions[LOG_KEY];
    const report = pick("报告");
    // 登记过、但还没用上（文件夹和它的上一层都不在）的，跟着这次的报告位置走，不留一个指向空处的旧默认
    const keep = cur.from === "登记" && (exists(cur.path) || exists(dirname(cur.path)) || report.state === "已登记");
    const path = keep ? cur.path : logPlace(report.path);
    positions.push({ key: LOG_KEY, path, state: keep ? "已登记" : "用到时再建" });
  }
  positions.sort((a, b) => POSITION_KEYS.indexOf(a.key) - POSITION_KEYS.indexOf(b.key));

  // 每一类
  const classes = [];
  for (const c of mapping.classes) {
    const cls = { type: c.type, folder: c.folder, confirm: c.confirm, patterns: c.patterns, nameFrom: c.nameFrom, statusField: c.statusField, statusMap: c.statusMap,
      names: { sections: c.names.sections, fields: c.names.fields, stripDate: c.names.stripDate, writable: c.names.writable }, state: c.derived ? "旧结构" : "已登记", unmapped: [], noStatus: false, others: [] };
    if (c.derived && exists(c.folder)) {
      const objects = listObjects(root, cls);
      const seen = detectNames(root, c.type, objects);
      // 旧结构的老板也可能用自己的阶段叫法：模板里没有的值，照常见叫法提一个，剩下的问
      const extra = [...new Set(objects.map((o) => o.raw).filter((v) => v && !cls.statusMap[v] && !(TYPE_LIBRARY[c.type] || {})[v] && v !== "未知"))];
      for (const v of extra) { const phase = guessPhase(v); if (phase) cls.statusMap[v] = phase; else cls.unmapped.push(v); }
      cls.sampled = seen.sampled;
    }
    classes.push(cls);
  }
  const taken = [...positions.filter((p) => !["没有", "用到时再建"].includes(p.state) && p.key !== "你是谁这一页").map((p) => p.path), ...classes.map((c) => c.folder)];
  // 新骨架建的库，“我关注的”是梳理后老板自己定的几类（不管客户的就没有客户）：不再按常见的几类去找、去提议建
  const chosen = isNewSkeleton(root) && mapping.listed && classes.length > 0;
  // 手册的“工作/<领域>/<事项>/”：领域（产品、内容创作、客户与项目）是分组，不是类型。先整体认成项目、占住这几个领域文件夹，
  // 不然“工作/产品”会被当成产品类型，剩下的事项只能一个个文件名登记，以后新建的认不到（2026-12-09）
  const work = !chosen && !classes.some((c) => c.type === "项目") ? handbookWork(root, dirs, taken) : null;
  if (work) {
    const cls = { type: "项目", folder: work.folder, patterns: work.patterns, nameFrom: "", statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: {} };
    const seen = detectNames(root, "项目", listObjects(root, cls));
    classes.push({ ...cls, confirm: "待确认", statusField: seen.statusField || DEFAULT_STATUS_FIELD, statusMap: seen.statusMap, names: seen.names,
      state: "叫法不一样", unmapped: seen.unmapped, noStatus: !seen.statusField, sampled: seen.sampled, others: [], asData: [], domains: work.domains });
    taken.push(...work.domains.map((d) => `${work.folder}/${d}`));
  }
  for (const type of chosen ? [] : Object.keys(CLASS_HINT)) {
    if (classes.some((c) => c.type === type)) continue;
    const std = CLASS_NEW_FOLDER[type];
    if (std && exists(std) && !mapping.old) {
      const cls = { type, folder: std, confirm: "待确认", patterns: [], nameFrom: "", statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: { sections: {}, fields: {}, stripDate: false, writable: false }, state: "对得上", unmapped: [], noStatus: false, others: [] };
      classes.push(cls);
      taken.push(std);
      continue;
    }
    const found = draftClass(root, type, dirs, taken);
    if (found) { classes.push(found); taken.push(found.folder); }
  }
  const checked = checkLayout(root);
  const discovery = discoverItems(root, {
    blocked: [...noRead, ...checked.excluded, ...checked.noread, ...positions.filter((p) => !['没有', '用到时再建'].includes(p.state)).map((p) => p.path)],
    known: classes.flatMap((c) => listObjects(root, c).map((o) => o.rel)),
    knownNames: classes.flatMap((c) => listObjects(root, c).map((o) => o.name)),
  });
  // 有事项总表（全局/当前事项.md 这类，带状态列）的，以总表为准：表里没有的先列成拿不准，不直接算一件
  const table = readItemTable(root);
  if (table) {
    const listed = [], missing = [];
    for (const o of discovery.objects) (tableRowFor(table, o.rel, objectName(o.rel)) ? listed : missing).push(o);
    discovery.objects = listed;
    discovery.uncertain.push(...missing.map((o) => ({ ...o, reason: `不在事项总表 ${table.rel} 里，请确认算不算一件事；不算的我记进不读名单，以后不再问` })));
  }
  if (discovery.objects.length) {
    let project = classes.find((c) => c.type === '项目');
    // 已有的特殊取名规则不能套到新发现的单文件上：留路径让老板核对，不悄悄丢弃。
    if (project?.nameFrom || chosen) {
      discovery.uncertain.push(...discovery.objects.map((o) => ({ ...o, reason: '发现了事项写法，但和已有分类或取名登记不同，请确认归入哪一类' })));
    } else {
      const location = combineLocations([...(project ? [project] : []), ...itemLocations(discovery.objects)]);
      if (!project) {
        project = { type: '项目', confirm: '待确认', nameFrom: '', statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: {}, state: '叫法不一样', others: [], unmapped: [] };
        classes.push(project);
      }
      Object.assign(project, location);
      const seen = detectNames(root, '项目', listObjects(root, project));
      if (project.state !== '已登记') Object.assign(project, { statusField: seen.statusField || DEFAULT_STATUS_FIELD, statusMap: seen.statusMap, names: seen.names, unmapped: seen.unmapped, sampled: seen.sampled });
    }
  }
  // 手册库里只记录的几块：各登记成一类，不用状态。里面有照事项写法写的文件（个人与家庭/预约检修.md 带现状、下一步）的文件夹不算，那几份照旧当事项
  if (work) {
    const itemLike = [...discovery.objects, ...discovery.uncertain].map((o) => o.rel).filter(Boolean);
    for (const cls of handbookRecords(root, dirs, taken, classes)) {
      if (itemLike.some((rel) => rel.startsWith(`${cls.folder}/`))) continue;
      classes.push(cls); taken.push(cls.folder);
    }
  }
  const unclaimed = unclaimedFolders(root, dirs, { positions, classes, discovery });
  return { 说明: "升级检查的草案。可以改：位置的 path；每类的 folder、patterns（文件怎么认）、nameFrom（名称取自）、statusField、statusMap（状态对照）、names（叫法）、confirm；fills 里给每份文件填上状态。state 不用改。", root, kind, profile: mapping.profile?.path || null, problems: mapping.problems, warnings: mapping.warnings, positions, classes, uncertain: discovery.uncertain, archived: discovery.archived || [], unclaimed, itemTable: table?.rel || null, exclude: [] };
}

/** 事项的名字：README 入口取文件夹名，单文件取文件名 */
const objectName = (rel) => (/\/README\.md$/i.test(rel) ? dirname(rel).split("/").pop() : rel.split("/").pop().replace(/\.md$/i, ""));
const under = (rel, p) => rel === p || rel.startsWith(`${p}/`);
/** 老板说不算事项的路径落到哪：README 入口记它所在的文件夹，整件不再读 */
const excludeTarget = (rel) => (/\/README\.md$/i.test(rel) ? dirname(rel) : rel);

/** 草案补齐成能出清单、能写的样子：数对象、列出要补要建的项 */
/** 草案是 AI 改过带回来的，里面的路径和文字都要查：不出知识库（顺着链接也不出）、不带换行和竖线 */
function checkDraft(root, plan) {
  const bad = (what) => { throw new Error(`草案里${what}。这次不做：改好草案再来。`); };
  const inside = (p) => safeRel(p) && realInside(root, join(root, p));
  const abs = (v) => /^\s*([\\/]|[A-Za-z]:)/.test(String(v || ""));
  const plain = (v) => typeof v === "string" && !/[\r\n|]/.test(v);
  if (!Array.isArray(plan.positions) || !Array.isArray(plan.classes)) bad("少了 positions 或 classes");
  for (const key of POSITION_KEYS) if (plan.positions.filter((p) => p.key === key).length !== 1) bad(`“${key}”这个位置要有、而且只能有一个`);
  for (const p of plan.positions) {
    if (!POSITION_KEYS.includes(p.key)) bad(`有个不认识的位置“${p.key}”`);
    if (!plain(p.path) || abs(p.path) || !inside(cleanPath(p.path))) bad(`“${p.key}”的位置要写知识库里面的文件夹（现在是 ${p.path}）`);
  }
  const seen = new Set();
  for (const c of plan.classes) {
    if (isCustomType(c.type) && customTypeProblem(c.type)) bad(`的${customTypeProblem(c.type)}`);
    if (seen.has(c.type)) bad(`“${c.type}”写了两次`);
    seen.add(c.type);
    if (!plain(c.folder) || abs(c.folder) || !(c.folder === "." ? rootPatterns(c.patterns || []) : inside(cleanPath(c.folder)))) bad(`${c.type}的文件夹要写知识库里面的；用 . 时必须逐个写明要读的顶层（现在是 ${c.folder || "空的"}）`);
    for (const pat of c.patterns || []) if (!plain(pat) || abs(pat) || /[；;]/.test(pat) || !safeRel(cleanPath(pat).replace(/\*/g, "x"))) bad(`${c.type}的“文件怎么认”写法不对：${pat}`);
    for (const v of [c.nameFrom || "", c.statusField || "", c.confirm || ""]) if (!plain(v)) bad(`${c.type}有一格里带了换行或竖线`);
    if (c.statusField && /[:：\s]/.test(c.statusField)) bad(`${c.type}的状态看哪一行，写的不像一个名字：${c.statusField}`);
    if (c.statusField && /[\\/]/.test(c.statusField)) bad(`${c.type}要升级：请补开头字段，状态字段只能写文件开头的属性名`);
    for (const [k, v] of Object.entries(c.statusMap || {})) if (!PHASES.includes(v) && toPhase(c.type, v)) c.statusMap[k] = toPhase(c.type, v); // 以前的登记写的是状态名
    for (const [k, v] of Object.entries(c.statusMap || {})) {
      if (!plain(k) || /[=；;]/.test(k) || !k.trim()) bad(`${c.type}的状态对照里有个值写法不对：${k}`);
      if (!PHASES.includes(v)) bad(`${c.type}的状态对照“${k}=${v}”：右边要写三个阶段之一（${PHASES.join("、")}）`);
    }
    for (const v of [...Object.values(c.names?.sections || {}), ...Object.values(c.names?.fields || {}).flat()]) if (!plain(v) || !v.trim()) bad(`${c.type}的叫法里有一格带了换行或竖线`);
    for (const v of Object.values(c.names?.sections || {})) if (/\.md$/i.test(v) && (!safeRel(v) || /[\\/]/.test(v))) bad(`${c.type}的外置小节只认同目录的文件名，如 动态.md`);
  }
}

// Only retarget links previously generated by this tool, in its own navigation rows.
function registrationLinks(root, legacy) {
  const edits = [];
  for (const path of ["README.md", "01-AI协作/README.md", "01-AI协作/README-知识库.md"]) {
    const file = join(root, path);
    if (!isFile(file) || !realInside(root, file) || lstatSync(file).isSymbolicLink()) continue;
    const original = readRuleText(file);
    let text = original;
    if (legacy.includes(OLD_PROFILE) && path.startsWith("01-AI协作/")) {
      text = text.replace(/^(\| 建库档案 \| 建库档案 \|[^\r\n]*?\| )(?:\[建库档案\.md\]\(建库档案\.md\)|\[\[01-AI协作\/建库档案\]\])( \|)/gm,
        (row, prefix, suffix) => prefix + (row.includes("[[") ? "[[AGENTS#知识库登记]]" : "[知识库登记](../AGENTS.md#知识库登记)") + suffix);
    } else if (path === "README.md") {
      for (const rel of legacy) text = text.replace(`- [${rel}](${rel})：各样东西放在哪、每类怎么认的登记表。`, "- [知识库登记](AGENTS.md#知识库登记)：各样东西放在哪、每类怎么认。");
    }
    if (text !== original) edits.push({ op: "write", path, text, say: `更新 ${path} 里指向旧登记的导航链接` });
  }
  return edits;
}

/** 根 README 里“还没有做过检查升级”这类状态句（整行），没有返回 null */
const STALE_UPGRADE = /(还没|尚未|没有|未)(有)?(做过?|进行过?|跑过?)?\s*(检查升级|升级检查)|(检查升级|升级检查)\s*(还没|尚未|未)(有)?(做|进行|跑)?/;
export const staleUpgradeLine = (text) => text.replace(/\r\n/g, "\n").split("\n").find((l) => STALE_UPGRADE.test(l)) || null;
const UPGRADED_LINE = () => `已做过检查升级（${today()}），登记在 AGENTS.md 的“知识库登记”。`;
/** 根 README 里那一行状态句换成“已做过检查升级”：保留行首的列表符号和引用符号 */
export function updateUpgradeLine(text) {
  const line = staleUpgradeLine(text);
  if (!line) return text;
  const lead = line.match(/^\s*(?:[-*>]\s+|\d+\.\s+)?/)[0];
  return text.replace(line, () => lead + UPGRADED_LINE());
}
/** 登记里“层 | 实际位置 | 说明”那张表原有的行，原样留着 */
function tableRowsOf(text) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const i = lines.findIndex((l) => /^\s*\|\s*层\s*\|\s*实际位置\s*\|/.test(l));
  if (i < 0) return [];
  const rows = [];
  for (const line of lines.slice(i + 2)) { if (!line.trim().startsWith("|")) break; rows.push(rowCells(line)); }
  return rows;
}

/** 两段“我的资料在哪”是不是一回事：去掉空白差异、不计行序 */
const blockLines = (text) => text.replace(/\r\n/g, "\n").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).sort();
function sameBlock(agentsText, block) {
  const m = agentsText.match(MAP_START_RE);
  const end = m ? agentsText.indexOf(MAP_END, m.index) : -1;
  if (!m || end < 0) return false;
  const a = blockLines(agentsText.slice(m.index, end + MAP_END.length)), b = blockLines(block);
  return a.length === b.length && a.every((l, i) => l === b[i]);
}

export function finalize(draft) {
  const root = resolve(draft.root);
  const exists = (p) => existsSync(join(root, p));
  const plan = structuredClone(draft);
  // 知识库是哪种、登记写在哪，按磁盘上的来，不信草案
  const current = resolveRegistration(root);
  const now = readMapping(root, current);
  plan.handbook = handbookFormat(current.text);
  plan.upgradedOriginals = now.upgradedOriginals;
  const layout = checkLayout(root);
  const sourceOptions = { rawRoot: cleanPath(plan.positions.find((p) => p.key === "原件")?.path || now.positions.原件.path), excluded: [...layout.excluded, ...layout.noread] };
  plan.kind = now.old ? "旧结构" : now.profile ? "已有登记" : "自己的结构";
  plan.profile = now.profile?.path || null;
  if (plan.profile && !["AGENTS.md", ROOT_PROFILE, OLD_PROFILE].includes(plan.profile)) throw new Error("登记只能写在 知识库档案.md 或 01-AI协作/建库档案.md。");
  // 旧登记的正文路径只留下本次预填线索，写回时一律改成开头字段。
  for (const c of plan.classes) if (c.statusField?.startsWith("正文/")) {
    c.legacyStatus = c.statusField;
    c.statusField = DEFAULT_STATUS_FIELD;
  }
  plan.problems = (plan.problems || []).filter((p) => !p.includes("要升级：请补开头字段"));
  checkDraft(root, plan);
  // 老板说不算事项的：从这次的清单里拿掉，写登记时记进“不读”名单（已经登记过的不重复记）
  plan.exclude = [...new Set((plan.exclude || []).map((p) => excludeTarget(cleanPath(String(p)))))].filter(Boolean);
  for (const p of plan.exclude) if (!safeRel(p) || /[|\r\n]/.test(p) || !realInside(root, join(root, p)) || !exists(p)) throw new Error(`草案里“不算事项”的路径要写知识库里面现有的文件或文件夹（现在是 ${p}）。这次不做：改好草案再来。`);
  const already = [...layout.excluded, ...layout.noread];
  plan.excludeNew = plan.exclude.filter((p) => !already.some((x) => under(p, x)));
  plan.dirRows = (resolveRegistration(root).text && /\|\s*层\s*\|\s*实际位置\s*\|/.test(resolveRegistration(root).text)) ? tableRowsOf(resolveRegistration(root).text) : [];
  if (plan.exclude.length) {
    const out = (rel) => plan.exclude.some((p) => under(rel, p) || under(excludeTarget(rel), p));
    for (const c of plan.classes) c.patterns = (c.patterns || []).filter((pat) => !out(c.folder === "." ? cleanPath(pat) : `${cleanPath(c.folder)}/${cleanPath(pat)}`));
    plan.uncertain = (plan.uncertain || []).filter((u) => !out(u.rel));
  }
  const table = readItemTable(root, plan.itemTable ? [plan.itemTable] : undefined);
  plan.itemTable = table?.rel || null;
  plan.profileTarget = "AGENTS.md";
  plan.legacy = legacyProfiles(root);
  plan.registrationLinks = plan.legacy.length ? registrationLinks(root, plan.legacy).map(e => e.path) : [];
  const logDir = plan.positions.find((p) => p.key === LOG_KEY)?.path || null;
  const items = [];
  for (const p of plan.positions) {
    p.path = cleanPath(p.path);
    // 改了 path 就按新位置重看，不让草案里的旧 state 逼用户多建一份。
    if (plan.handbook && p.key === "助理" && now.positions.助理.from !== "登记" && p.state === "没有") continue;
    if (exists(p.path) && ["没有", "登记的找不到了"].includes(p.state)) p.state = "对得上";
    if (NOT_OURS.has(p.key)) continue;
    const what = p.key === "报告" ? "，里面分日报、周报两个位置，各放一份三行的说明" : "，里面放一份三行的说明";
    if (p.state === "登记的找不到了") items.push({ id: `建-${p.key}`, kind: "没有", say: `${p.key}：AGENTS.md 里的登记写的是 ${p.path}，现在找不到了。搬到别处了就告诉我新位置；不说就在原位置重新建${what}`, mkdir: p.path, why: "原登记位置" });
    else if (p.state === "没有") items.push({ id: `建-${p.key}`, kind: "没有", say: `${p.key}：没找到。它是${POS_PAGE[p.key]}。我建一个文件夹 ${p.path}${what}`, mkdir: p.path, why: p.why });
  }
  for (const c of plan.classes) {
    c.folder = cleanPath(c.folder);
    c.patterns = (c.patterns || []).map(cleanPath).filter(Boolean);
    c.names = { sections: {}, fields: {}, stripDate: false, writable: false, ...(c.names || {}) };
    if (c.state === "没有" && !exists(c.folder)) {
      c.count = 0; c.by = {};
      items.push({ id: `建-${c.type}`, kind: "没有", say: `${c.type}：没找到放${c.type}的地方。对应工作台“我关注的”里的${c.type}页。要建的话，我建一个空文件夹 ${c.folder}，以后一个${c.type}一份文件`, mkdir: c.folder });
      continue;
    }
    const { objects, by } = countClass(root, c, logDir);
    c.count = objects.length;
    c.by = by;
    c.examples = objects.slice(0, 3).map((o) => `${o.name}（${o.status}）`);
    c.names_list = objects.map((o) => o.name);
    c.roster = rosterOf(root, c, c.names_list);
    // 汇总类的文件（原话集、价格表……）不算对象：列出来请老板核对
    c.summaries = matchFiles(root, c.folder, c.folder === "." ? c.patterns : ["*.md", "*/*.md", ...(c.patterns || [])]).filter((r) => isSummaryName(r.split("/").pop()));
    // 补状态这条路也负责补齐其余必填字段；正文只作本次预填，不写入登记。
    const candidates = classPhases(c) ? objects.map((o) => {
      const opening = readHead(join(root, o.rel));
      const fm = head(opening) || {};
      if (!missingFields(opening, c).length && Object.hasOwn(fm, fieldKey(fm, c, "来源")) && o.status !== NO_STATUS) return null;
      const text = readFileSync(join(root, o.rel), "utf8");
      return { ...o, text, fieldPlan: objectFieldPlan(root, o, c, text, o.raw, sourceOptions) };
    }).filter((o) => o && (Object.keys(o.fieldPlan.fields).length || o.status === NO_STATUS)) : [];
    if (candidates.length) {
      const known = new Map((c.fills || []).filter((f) => !f.from || f.from === "老板说的").map((f) => [f.rel, f.value || ""]));
      const phaseOf = (value) => Object.hasOwn(c.statusMap, value) ? c.statusMap[value] : toPhase(c.type, value);
      const answerOf = (o) => Object.hasOwn(plan.sets || {}, o.name) ? plan.sets[o.name] : known.get(o.rel);
      // 先收齐本人答案再处理文件，同一个叫法在本次及下次检查里都沿用答案。
      // 只记唯一的明确状态词，不把历史、冲突行或整段口述当成一个叫法。
      const answers = new Map();
      for (const o of candidates) {
        const said = answerOf(o);
        if (!said) continue;
        const phase = phaseOf(said);
        if (!PHASES.includes(phase)) throw new Error(`${o.name} 的回答“${said}”不认识，请选${PHASES.join("、")}`);
        const fm = head(o.text) || {};
        const existing = fm[fieldKey(fm, c, "状态")];
        const clue = bodyStatusClue(o.text, c);
        const label = typeof existing === "string" && existing ? existing : !existing && !clue.conflict ? clue.value : "";
        if (!label || PHASES.includes(label)) continue;
        if (answers.has(label) && answers.get(label) !== phase) throw new Error(`${c.type}的“${label}”收到了两个不同阶段，请先确认统一算哪个阶段`);
        answers.set(label, phase);
      }
      for (const [label, phase] of answers) c.statusMap[label] = phase;
      c.unmapped = (c.unmapped || []).filter((label) => !PHASES.includes(phaseOf(label)));
      c.fills = candidates.map((o, i) => {
        const text = o.text;
        const fm = head(text) || {};
        const existing = fm[fieldKey(fm, c, "状态")];
        const said = answerOf(o);
        let f;
        const row = c.type === "项目" ? tableRowFor(table, o.rel, o.name) : null;
        if (existing) f = { value: typeof existing === "string" ? existing : existing.length === 1 ? existing[0] : "", seen: [].concat(existing).join("；"), from: "开头字段" };
        else if (said) {
          const clue = bodyStatusClue(text, c);
          f = { value: !clue.conflict && clue.value && !PHASES.includes(clue.value) ? clue.value : said, seen: said, from: "老板说的" };
        }
        else if (row?.status) f = { value: row.status, seen: `${table.rel} 里写“${row.status}”`, from: "总表" };
        else {
          const clue = bodyStatusClue(text, c);
          if (clue.value && !clue.conflict) {
            f = PHASES.includes(phaseOf(clue.value))
              ? { value: clue.value, seen: `状态：${clue.value}`, from: "正文" }
              : { value: "", label: clue.value, seen: `状态：${clue.value}`, from: "拿不准" };
          }
          else if (clue.strict || clue.conflict) f = { value: "", seen: clue.seen || "当前小节没写唯一的状态", from: "拿不准" };
          else {
            // 以前无小节的口述资料仍可提议；只在升级预览里用，不带进日常读取。
            const found = i < 30 ? statusFromText(c.type, bodyOf(text).split(/^##\s/m)[0]) : null;
            f = found ? { value: found.value, seen: found.seen, phase: found.phase, from: found.unsure ? "拿不准" : "正文" }
              : c.type === "产品" ? { value: "在卖", seen: "", from: "默认" } : { value: "", seen: "没写明确状态", from: "拿不准" };
          }
        }
        const field = fieldKey(fm, c, "状态");
        if (Object.hasOwn(o.fieldPlan.fields, field)) o.fieldPlan.fields[field] = f.value;
        return { rel: o.rel, name: o.name, original: fm["类型"] === undefined, ...f, ...o.fieldPlan };
      });
      c.fillable = candidates.map((o) => o.rel);
      for (const f of c.fills) if (f.value && !PHASES.includes(f.value) && !c.statusMap[f.value] && toPhase(c.type, f.value)) c.statusMap[f.value] = toPhase(c.type, f.value);
      for (const f of c.fills) if (f.value && !toPhase(c.type, f.value) && !c.statusMap[f.value]) {
        // 兼容旧单文件中已支持的明确口述；明确“状态：值”绝不走关键词猜测。
        const g = f.phase || (["开头字段", "总表"].includes(f.from) ? guessPhase(f.value) : null);
        if (g) c.statusMap[f.value] = g;
      }
      for (const f of c.fills) if (f.from !== "老板说的" && f.value && !toPhase(c.type, f.value) && !PHASES.includes(c.statusMap[f.value])) {
        f.from = "拿不准"; f.label = f.value; f.seen = `状态“${f.value}”还没归到标准阶段`; f.value = "";
        if (Object.hasOwn(f.fields, c.statusField || DEFAULT_STATUS_FIELD)) f.fields[c.statusField || DEFAULT_STATUS_FIELD] = "";
      }
      const field = c.statusField || DEFAULT_STATUS_FIELD;
      items.push({ id: `补状态-${c.type}`, kind: "缺一块", type: c.type, field,
        say: `在${c.type}文件开头补齐标准字段（${candidates.length} 份，缺哪项补哪项）；拿不准的先不写，正文一个字不动` });
    } else { delete c.fills; delete c.fillable; }
  }
  const agents = join(root, "AGENTS.md");
  plan.hasAgents = isFile(agents);
  plan.hasBlock = plan.hasAgents && MAP_START_RE.test(readFileSync(agents, "utf8"));
  // 已有的“我的资料在哪”和这次要写的只差空白、行序时，算已经是新写法，复查不再问要不要换
  plan.blockSame = plan.hasBlock && sameBlock(readFileSync(agents, "utf8"), agentsBlock(plan, new Set(["all"])));
  const listed = plan.classes.filter((c) => c.state !== "没有" || exists(c.folder));
  const recognized = new Set(listed.flatMap((c) => listObjects(root, c).flatMap((o) => [o.rel, /\/README\.md$/i.test(o.rel) ? dirname(o.rel) : o.rel])));
  plan.uncertain = (plan.uncertain || []).filter((u) => !recognized.has(u.rel));
  if (!exists("README.md")) items.push({ id: "补根导航", kind: "缺一块", say: "一页给人看的根目录 README.md（原来的规矩和登记不动）" });
  else {
    const stale = staleUpgradeLine(readFileSync(join(root, "README.md"), "utf8"));
    if (stale) items.push({ id: "更新根导航状态", kind: "缺一块", say: `根目录 README.md 里还写着“${stale.trim()}”，升级做完后改成“${UPGRADED_LINE()}”，这一行以外不动` });
  }
  if (!exists("index.md") && plan.kind === "自己的结构" && listed.some((c) => c.count)) {
    items.push({ id: "补总目录", kind: "缺一块", say: `没有一张总表。要补的话，我在最外层新建一份 index.md，每个${listed.filter((c) => c.count).map((c) => c.type).join("、")}一行（名称、状态、链到原文件），以后查起来不用一个个翻` });
  }
  // 创作资料（2026-12-08）：工作台写稿时参考的人设、口吻、写法、样本……在库里找到的候选，老板确认后登记
  let registeredCreation = [];
  try { registeredCreation = readCreation(resolveRegistration(root).text).rows; } catch { /* 登记读不了，别处会报 */ }
  plan.creationRows = registeredCreation;
  plan.creation = creationCandidates(root, { classes: plan.classes, registered: registeredCreation });
  if (plan.creation.length) items.push({ id: "登记-创作资料", kind: "登记", say: `登记 ${plan.creation.length} 份创作资料，工作台写稿时参考` });
  plan.items = items;
  // 登记要不要动：和档案里现在写的比一比（已经登记好的库，不再问“同意写登记吗”）
  const source = resolveRegistration(root);
  plan.profileChanges = true;
  if (source.path === "AGENTS.md" && !plan.legacy.length) { try { const cur = source.text; plan.profileChanges = upsertSections(cur, profileSections(plan)) !== cur; } catch { /* 写的时候会报 */ } }
  // 库乱到一定程度（拿不准很多、一份写了好几个对象、一类大半没状态），第一屏加“整理建议”（2026-12-08）
  plan.tidy = analyzeTidy(plan);
  return plan;
}

const cell = (s) => String(s ?? "").replace(/\|/g, "／");
const DIR_SECTION = "目录对应";
const DIR_HEAD = ["层", "实际位置", "说明"];
const mdTable = (headRow, rows) => [`| ${headRow.join(" | ")} |`, `|${headRow.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");

/** 要写进档案的几个小节：{ 标题: 正文 }。位置只写确实有的（和要建的），没有的留给默认 */
export function profileSections(plan, accept = new Set()) {
  const out = {};
  const willExist = (p) => !["没有", "登记的找不到了"].includes(p.state) || (!NOT_OURS.has(p.key) && accepted(accept, `建-${p.key}`));
  // “你是谁这一页”是助理那边的说法：这里不登记；档案里本来就登记过的照留
  const keep = (p) => p.key === "原件" || willExist(p) && (p.key !== "你是谁这一页" || p.state === "已登记");
  // 别的工具登记的行（小红书稿件这类，七个以外的）原样带上，不因为重写这张表而丢（外测 P1-1）
  const foreign = plan.root ? (sectionTable(resolveRegistration(plan.root).text, "位置")?.rows || []).filter(([what, where]) => what && where && !POSITION_KEYS.includes(what)).map(([what, where]) => [what, where]) : [];
  out["位置"] = mdTable(POSITION_HEAD, [...plan.positions.filter(keep).map((p) => [p.key, p.path]), ...foreign]);
  const classes = plan.classes.filter((c) => c.state !== "没有" || accepted(accept, `建-${c.type}`) || existsSync(join(plan.root, c.folder)));
  out["我关注的"] = mdTable(FOCUS_HEAD, classes.map((c) => (isDefaultClass(c)
    ? [c.type, c.folder, c.confirm || "待确认", "", "", "", ""]
    : [c.type, c.folder, c.confirm || "待确认", c.patterns.join("；"), c.nameFrom || "", c.statusField && c.statusField !== DEFAULT_STATUS_FIELD ? c.statusField : c.folder === "." ? DEFAULT_STATUS_FIELD : "", formatStatusMap(c.statusMap)])));
  for (const c of classes) {
    const rows = [];
    for (const k of SECTION_KEYS) if (c.names.sections?.[k]) rows.push([k, c.names.sections[k]]);
    for (const k of FIELD_KEYS) if (c.names.fields?.[k]?.length) rows.push([`${k}（字段）`, c.names.fields[k].join("、")]);
    if (c.names.stripDate) rows.push([STRIP_DATE_KEY, "是"]);
    if (c.names.writable) rows.push([WRITABLE_KEY, "是"]);
    if (rows.length) out[`叫法：${c.type}`] = mdTable(NAMES_HEAD, rows);
  }
  // 沿用“补字段前没有类型的是老板原文件”的判断，逐份留档；不能给整类或以后新建的文件免检。
  const originals = new Set(plan.upgradedOriginals || []);
  for (const c of classes) if (accept.has("all") || accept.has(`补状态-${c.type}`)) {
    for (const f of c.fills || []) if (f.value && f.original) originals.add(f.rel);
  }
  if (originals.size) out[UPGRADED_SECTION] = mdTable(UPGRADED_HEAD, [...originals].sort().map((p) => [p]));
  // 老板说不算事项的，记进“不读”名单：以后升级检查、工作台都不再打开、不再问
  if (accepted(accept, "登记-创作资料") && plan.creation?.length) out[CREATION_SECTION] = creationTable([...(plan.creationRows || []), ...plan.creation]);
  if (plan.excludeNew?.length) {
    const kept = (plan.dirRows || []).filter((r) => !plan.excludeNew.includes((r[1] || "").replace(/[`/]+$/g, "")));
    out[DIR_SECTION] = mdTable(DIR_HEAD, [...kept, ...plan.excludeNew.map((p) => [EXCLUDE_LABEL, p, "升级检查时你说不算事项，AI 不再打开、不再问"])]);
  }
  return out;
}

/**
 * 本 Skill 自己建的结构（00—06、90、99 九层）的登记：建库时直接写进建库档案，新库不用再做升级检查就能接工作台。
 * layout 是各层实际在哪（标准结构就是层名本身）。助理、你是谁这一页不写。
 */
export function standardSections(layout = {}) {
  const at = (id) => layout[id] || id;
  const position = (key, path, state = "对得上") => ({ key, path, state });
  const plan = {
    root: "",
    positions: [
      position("关于我", at("02-关于我")), position("你是谁这一页", `${at("02-关于我")}/基本情况.md`, "没有"), position("助理", `${at("02-关于我")}/助理`, "没有"),
      position("报告", at("90-持续生长")), position("原件", at("99-原始材料")), position("收件箱", at("00-收件箱")), position(LOG_KEY, `${at("90-持续生长")}/往来记录`),
    ],
    classes: [["项目", "06-项目"], ["客户", "04-客户"]].map(([type, layer]) => ({ type, folder: at(layer), confirm: "已确认", state: "旧结构", ...structuredClone(OLD_CLASS[type]) })),
  };
  return profileSections(plan);
}

/** 档案里已有同名小节时，认不认得出是登记的那张表：表头前几格要对上 */
const SECTION_HEADS = { [CREATION_SECTION]: CREATION_HEAD, 位置: POSITION_HEAD, 我关注的: FOCUS_HEAD.slice(0, 3), [UPGRADED_SECTION]: UPGRADED_HEAD, 目录对应: ["层", "实际位置", "说明"] };
const rowCells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/**
 * 把几个小节写进档案文本：没有的加在末尾；已有的只换里面那张表，表外面的字不动。
 * 已有的小节里不是登记的那张表（老板自己写了一节同名的）：不改，报出来请老板定。BOM 和换行符照原样。
 */
export function upsertSections(original, secs) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const text = bom ? original.slice(1) : original;
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  let lines = text.replace(/\r\n/g, "\n").split("\n");
  const toAdd = [];
  for (const [title, bodyText] of Object.entries(secs)) {
    const sec = sections(lines.join("\n")).find((s) => s.title === title);
    if (!sec) { toAdd.push([title, bodyText]); continue; }
    const first = lines.findIndex((l, i) => i > sec.start && i < sec.end && l.trim().startsWith("|"));
    if (first < 0) {
      if (lines.slice(sec.start + 1, sec.end).some((l) => l.trim())) throw new Error(`登记中已经有一节叫“${title}”，里面不是登记的那张表。为了不盖掉它，这次不改：问老板这一节是做什么的，改个名字或挪开以后再来。`);
      lines = [...lines.slice(0, sec.start + 1), "", ...bodyText.split("\n"), "", ...lines.slice(sec.end)];
      continue;
    }
    const want = SECTION_HEADS[title] || NAMES_HEAD;
    const got = rowCells(lines[first]);
    if (want.some((h, i) => got[i] !== h)) throw new Error(`登记中“${title}”这一节的表头是“${got.join(" | ")}”，不是登记用的“${want.join(" | ")}”。为了不盖掉它，这次不改：问老板这张表是做什么的。`);
    let last = first;
    while (last + 1 < sec.end && lines[last + 1].trim().startsWith("|")) last += 1;
    // A workbench module can register its own locations alongside the standard seven.
    const extensionRows = title === "位置" ? lines.slice(first + 2, last + 1).filter(line => !POSITION_KEYS.includes(rowCells(line)[0])) : [];
    lines = [...lines.slice(0, first), ...bodyText.split("\n"), ...extensionRows, ...lines.slice(last + 1)];
  }
  let out = lines.join("\n").replace(/\n+$/, "\n");
  for (const [title, bodyText] of toAdd) out += `${out.endsWith("\n") ? "" : "\n"}\n## ${title}\n\n${bodyText}\n`;
  return bom + (eol === "\n" ? out : out.replace(/\n/g, eol));
}

const NEW_PROFILE = (d) => `这份知识库的登记：各样东西在哪、每类怎么认。${d} 由老板知识库的升级检查写下；原有的文件夹和文件没有改名、没有搬动。AI 和工作台都按这份来读。\n`;

const statusSay = (c) => {
  const field = c.statusField || DEFAULT_STATUS_FIELD;
  const where = `开头的“${field}”`;
  if (statusOff(c)) return `${c.type}不用状态，只记录和展示`;
  if (!classPhases(c)) return categoryOf(c.type, c.names?.category) === "人" ? `${c.type}不分阶段，不用补状态` : `状态看${where}，照原样显示`;
  // 老板有自己的叫法的，只列他的（默认叫法照样认，不写出来占地方）
  const own = { ...(c.statusMap || {}) };
  for (const f of c.fills || []) if (f.value && !own[f.value]) own[f.value] = toPhase(c.type, f.value) || own[f.value];
  for (const k of Object.keys(own)) if (own[k] === k) delete own[k]; // 叫法本来就是阶段名的（进行中）不用写
  const map = Object.keys(own).length ? own : (TYPE_LIBRARY[c.type] || {});
  const groups = PHASES.map((phase) => [phase, Object.entries(map).filter(([, v]) => v === phase).map(([k]) => k)]).filter(([, from]) => from.length);
  return `状态看${where}：${groups.map(([phase, from]) => `${from.join("、")}${/[\x00-\x7f]$/.test(from[from.length - 1]) ? " " : ""}算${phase}`).join("；")}`;
};

/** 这一类的新往来能不能直接记在对象自己的文件里：默认写法的、本 Skill 旧结构建的、老板标了可写的 */
/** 新骨架或九层骨架建的库（文件是本 Skill 的格式），或老板标了可写的类，才直接记在对象自己的文件里；老板自己的结构哪怕写法和默认一样，也只读 */
const direct = (c, plan) => plan.ours || plan.kind === "旧结构" || (plan.root && isNewSkeleton(plan.root)) || writable(c);

/** 只读的几类怎么跟老板说：为什么只读、影响什么、回哪句话就改成可写 */
export function readOnlyNote(types, logDir) {
  const t = types.join("、");
  return `只读的几类：${t}。这是你原有的文件，升级后默认只读，免得 AI 改坏你自己写的东西：AI 和工作台（比如“更新进展”）都不往里写，新的往来先写到 ${logDir || "往来记录文件夹"}。想让 AI 直接记进原来的动态或往来记录，回我一句：“${t}可以直接写。”我先给你看要改的那几行（在 AGENTS.md 对应的“叫法”表里各加一行“| 可写 | 是 |”），你确认后再写；写前备份，原有文字一字不动。`;
}

/** 写完以后的提醒：还有哪几类是只读（外测 P1-2：工作台 pa-update 被拒时老板不知道为什么） */
function readOnlyTail(done) {
  const types = (done.classes || []).filter((c) => (c.count || c.state !== "没有") && !direct(c, done)).map((c) => c.type);
  return types.length ? ["", readOnlyNote(types, done.positions?.find((p) => p.key === LOG_KEY)?.path)] : [];
}

/** 要加进 AGENTS.md 的那一段（全文）：各样东西在哪、状态有哪几种、往来记录记在哪 */
export function agentsBlock(plan, accept = new Set()) {
  const pos = Object.fromEntries(plan.positions.map((p) => [p.key, p]));
  const has = (p) => ["对得上", "已登记", "叫法不一样", "旧结构"].includes(p.state) || (!NOT_OURS.has(p.key) && accepted(accept, `建-${p.key}`) && p.state !== "用到时再建");
  const where = ["关于我", "助理", "收件箱", "原件", "报告"].filter((k) => has(pos[k])).map((k) => `${k}在 \`${pos[k].path}\`${k === "报告" ? `（日报放 \`${pos[k].path}/日报\`，周报放 \`${pos[k].path}/周报\`）` : ""}`);
  const lines = [
    MAP_START,
    "## 我的资料在哪（给 AI 看）",
    `- 这一段是摘要，登记在 \`${plan.profileTarget}\`（各样东西在哪、每类怎么认、状态怎么对、各自的叫法），以那份为准。我原有的文件夹和文件没有改名、没有搬动。`,
  ];
  if (where.length) lines.push(`- ${where.join("；")}。`);
  const classes = plan.classes.filter((c) => c.count || c.state !== "没有" || accepted(accept, `建-${c.type}`));
  for (const c of classes) {
    const how = c.patterns.length ? `认 \`${c.patterns.join("；")}\`${c.nameFrom ? `，名称取${c.nameFrom}` : ""}` : "一个一份文件（或一个文件夹里的 README.md）";
    const s = c.names.sections || {};
    const read = [s.现在 && `现在看“${s.现在}”`, s.下一步 && `下一步看“${s.下一步}”`, s.往来记录 && (s.往来记录 === DATED_HEADINGS ? "往来是一串带日期的小标题" : `往来记在“${s.往来记录}”`)].filter(Boolean);
    lines.push(`- ${c.type}：在 \`${c.folder}\`，${how}。${statusSay(c)}。${read.length ? `${read.join("，")}。` : ""}`);
  }
  const log = pos[LOG_KEY].path;
  const inFile = classes.filter((c) => direct(c, plan) && !/\.md$/i.test(c.names.sections?.往来记录 || "")).map((c) => c.type);
  const external = classes.filter((c) => direct(c, plan) && /\.md$/i.test(c.names.sections?.往来记录 || ""));
  const apart = classes.filter((c) => !direct(c, plan)).map((c) => c.type);
  const parts = [];
  if (inFile.length) parts.push(`${inFile.join("、")}的新往来记在各自文件的“往来记录”末尾，只加一行`);
  for (const c of external) parts.push(`${c.type}的新往来记在各自 README.md 同目录的“${c.names.sections.往来记录}”，照原有日期排法在前或在后追加；单文件没有外置记录的用正文往来小节，旧记录不改`);
  // 以前升级时已经补过开头字段的（登记里有“升级补字段的原有文件”），复查时这句照留，不来回改
  const filled = (plan.upgradedOriginals || []).length > 0 || plan.classes.some((c) => c.fills?.some((f) => f.value)) && (accept.has("all") || [...accept].some((id) => id.startsWith("补状态-")));
  if (apart.length) parts.push(`${apart.join("、")}是我原有的文件，${filled ? "除了升级检查时我同意补的开头字段，" : ""}AI 只读不改，新的往来写到 \`${log}/<类型>-<名称>.md\``);
  if (!parts.length) parts.push(`写不进原文件的往来，放到 \`${log}/<类型>-<名称>.md\``);
  lines.push(`- 往来记录记在哪：${parts.join("；")}。`);
  lines.push("- 成果放在对象自己的成果文件夹。已有产出/、草稿/ 沿用，其他位置按本页成果登记。");
  lines.push(MAP_END);
  return lines.join("\n");
}

/** 把那一段放进 AGENTS.md 的文本：已有就整段替换，没有就加在末尾；原有内容一字不动 */
export function upsertAgents(original, block) {
  if (!original) return `${block}\n`;
  const eol = original.includes("\r\n") ? "\r\n" : "\n";
  const b = block.split("\n").join(eol);
  const m = original.match(MAP_START_RE);
  if (m) {
    const end = original.indexOf(MAP_END, m.index);
    if (end < 0) throw new Error("AGENTS.md 里“知识库对照”那一段只有开始标记、没有结束标记。为了不弄乱它，这次不改：把含标记的那几行给老板看。");
    return original.slice(0, m.index) + b + original.slice(end + MAP_END.length);
  }
  return `${original}${original.endsWith("\n") ? "" : eol}${eol}${b}${eol}`;
}

/** 做完以后给老板的那段话：拿去对 AI 说，接着搭工作台 */
export function nextWords(plan) {
  const classes = plan.classes.filter((c) => c.count);
  const what = classes.length ? classes.map((c) => `${c.type}（在 ${c.folder}，${c.count} 个）`).join("、") : "还没有项目和客户";
  return `帮我搭工作台。我的知识库在 ${plan.root}，已经做过升级检查，登记在知识库里的 ${plan.profileTarget}：${what}。请先按这份登记检测一遍，哪些页面能用、哪些还缺，告诉我再搭。`;
}

/**
 * 给老板看的清单（人话），金字塔：结论 → 我是怎么认的、状态看出来的 → 要你定的（最多三四个问题，带一句推荐回答）→ 明细。
 * 第一屏不出现“草案”“脚本”和方括号标签；对应 --accept 的名字放在明细最后，给 AI 看。助理、你是谁这一页不归知识库管：有就登记，没有不提。
 */
export function report(plan, { full = false, accept = new Set(), map = true } = {}) {
  const same = [];
  const renamed = [];
  const renamedNames = [];
  const decide = [];
  const optional = [];
  for (const p of plan.positions) {
    if (p.key === "你是谁这一页") continue;
    if (["对得上", "已登记", "旧结构"].includes(p.state)) same.push(`${p.key}：${p.path}`);
    else if (p.state === "叫法不一样") { renamed.push(`${p.key}：在 ${p.path}${p.why ? `（${p.why}）` : ""}`); renamedNames.push(p.key); }
  }
  const seen = plan.classes.filter((c) => !(c.state === "没有" && !c.count));
  const unsure = [];
  const read = [];
  for (const c of seen) {
    const how = c.patterns.length ? `认“${c.patterns.join("；")}”${c.nameFrom ? `，名称取${c.nameFrom}` : ""}${c.names.stripDate ? "（去掉前面的日期）" : ""}` : "一个一份文件";
    const by = classPhases(c) || Object.keys(c.by || {}).some((k) => k !== NO_STATUS) ? Object.entries(c.by || {}).map(([k, v]) => `${k} ${v}`).join("、") : c.count ? "不分阶段" : "";
    const s = c.names.sections || {};
    const called = [...SECTION_KEYS.filter((k) => s[k] && s[k] !== k).map((k) => (s[k] === DATED_HEADINGS ? "往来是一串带日期的小标题" : `“${k}”你叫“${s[k]}”`)), ...FIELD_KEYS.filter((k) => c.names.fields?.[k]?.length).map((k) => `“${k}”你写成 ${c.names.fields[k].join("、")}`)];
    const line = `${c.type}：在 ${c.folder}，${c.count} 个（${by || "空的"}）；${how}；${statusSay(c)}${called.length ? `；${called.join("，")}` : ""}`;
    if (c.state === "已登记" || (c.state === "对得上" && isDefaultClass(c))) same.push(line); else { renamed.push(line); renamedNames.push(c.type); }
    const unmapped = (c.unmapped || []).filter((label) => !c.fills?.some((f) => f.label === label));
    if (unmapped.length) decide.push(`${c.type}的状态里有这几个说法我归不了：${unmapped.join("、")}。各算${PHASES.join("、")}里的哪一个？`);
    if (c.others?.length) decide.push(`${c.type}还散在别处：${c.others.map((o) => `${o.folder}（${o.count} 份，最近 ${o.latest} 改过）`).join("、")}。这些地方的取名方式不同，请确认算哪些事项、名称怎么取；可以原地登记多处，不用搬文件。`);
    const missing = SECTION_KEYS.filter((k) => !s[k]);
    if (c.state !== "已登记" && c.count && missing.length && !isDefaultClass(c)) optional.push(`${c.type}的文件里我没认出这几块：${missing.join("、")}。有的话告诉我小标题叫什么；没有就留空，工作台上这一块不显示`);
    for (const f of c.fills || []) {
      if (!f.value || f.from === "拿不准") unsure.push({ type: c.type, name: f.name, rel: f.rel, label: f.label, seen: f.seen, source: f.source });
      else if (f.value) read.push({ type: c.type, name: f.name, value: f.value, seen: f.seen, from: f.from, phase: c.statusMap[f.value] || toPhase(c.type, f.value), updated: f.updated, dateFrom: f.dateFrom, confirm: f.confirm, privacy: f.privacy, source: f.source });
    }
  }
  // 库乱、拿不准又多时，逐处的问题挪到明细，第一屏只问一句（整理完再一处处定）
  const foldUnsure = plan.tidy?.triggered && (plan.uncertain || []).length > TIDY_FOLD;
  if (foldUnsure) decide.push(`另有 ${(plan.uncertain || []).length} 处看着像事项、但线索不够（逐处的路径在明细最后）。建议先按上面的整理建议整理，整理完再检查一次，剩下的再一处处定。`);
  else for (const u of plan.uncertain || []) decide.push(`${u.rel}：${u.reason}。这处算不算一件事？算的话告诉我入口和归哪一类。`);
  for (const x of plan.problems || []) decide.push(x);
  const navigation = plan.items.find((i) => i.id === "补根导航");
  if (navigation) optional.push(`${navigation.say}。想补时选“补根导航”；不补也能照登记读`);
  const chosen = (i) => !accept.size || accept.has("all") || accept.has(i.id);
  const lack = plan.items.filter((i) => chosen(i) && i.kind === "缺一块" && !i.id.startsWith("补状态-") && !["补根导航", "更新根导航状态"].includes(i.id));
  const readmeLine = plan.items.find((i) => chosen(i) && i.id === "更新根导航状态");
  const none = plan.items.filter((i) => chosen(i) && i.kind === "没有");
  // 默认要建的（报告、收件箱）和要单独点名才建的（关于我等）分开说；老板说了“不建报告”的不算
  const willBuild = (i) => DEFAULT_BUILD.has(i.id) && (!accept.size ? true : accepted(accept, i.id));
  const builds = plan.items.filter((i) => i.kind === "没有" && willBuild(i));
  const named = none.filter((i) => !DEFAULT_BUILD.has(i.id));
  const skipped = plan.items.filter((i) => DEFAULT_BUILD.has(i.id) && !willBuild(i));
  const fillItems = plan.items.filter((i) => chosen(i) && i.id.startsWith("补状态-"));

  // 结论
  const counted = seen.filter((c) => c.count);
  const empty = seen.filter((c) => !c.count).map((c) => c.type);
  const unitOf = (c) => UNIT[c.type] || (categoryOf(c.type, c.names?.category) === "人" ? "位" : "个");
  const unit = new Proxy({}, { get: (_, type) => unitOf(seen.find((c) => c.type === type) || { type }) });
  const have = counted.length ? `${counted.map((c) => `${c.type} ${c.count} ${unit[c.type] || "个"}`).join("、")}我都认出来了` : empty.length ? `${empty.join("、")}放哪已经清楚，只是里面现在还是空的` : "项目、客户这些我一类也没认出来";
  const uncertainPaths = new Set([...(plan.uncertain || []).map((u) => u.rel), ...unsure.map((u) => u.rel), ...seen.flatMap((c) => (c.others || []).map((o) => o.folder))]);
  // 要单独点名才建的（关于我等）不算待确认：复查时只提一句，不挡“已经整理好”
  const settled = !uncertainPaths.size && !plan.profileChanges && !lack.length && !none.some((i) => !named.includes(i)) && !decide.length && !fillItems.length;
  const allSet = settled && plan.hasBlock && (plan.blockSame || !map);
  const verdict = allSet ? `已经整理好，没有要补的。${have}。`
    : settled ? `各样东西在哪已经登记好了，可以直接接工作台。${have}。只剩一件小事要你定。`
    : `不用搬、不用改名，原地登记，确认后补齐对象开头的标准字段，再接工作台。${have}${renamedNames.length ? `；${renamedNames.join("、")}只是放的地方或叫法和默认的不一样` : ""}${builds.length ? `；${builds.map((i) => i.id.replace(/^建-/, "")).join("、")}现在没有，我按你库的习惯新建` : ""}${named.length ? `；${named.map((i) => i.id.replace(/^建-/, "")).join("、")}现在没有` : ""}。`;
  const has = (k) => { const p = plan.positions.find((x) => x.key === k); return p && (!["没有", "登记的找不到了"].includes(p.state) || builds.some((i) => i.id === `建-${k}`)); };
  const canPages = [counted.length ? `“我关注的”（${counted.map((c) => c.type).join("、")}）` : null, has("报告") ? "报告页" : null, has("收件箱") ? "驾驶舱里“要你确认的资料”" : null].filter(Boolean);
  const notPages = [!has("报告") ? "报告页（要先有放报告的文件夹）" : null, !has("收件箱") ? "驾驶舱里“要你确认的资料”（要先有收件箱）" : null].filter(Boolean);
  // 第一屏先给合计（外测 A1）：事、物、场算件数；人（客户、联系人、伙伴……）单说“另有几家、几位”
  const isPeople = (c) => categoryOf(c.type, c.names?.category) === "人";
  const things = counted.filter((c) => !isPeople(c)), people = counted.filter(isPeople);
  const thingCount = things.reduce((n, c) => n + c.count, 0);
  const total = counted.length ? `共认出 ${thingCount} 件事${things.length ? `：${things.map((c) => `${c.count} 个${c.type}`).join("、")}` : ""}${people.length ? `；另有 ${people.map((c) => `${c.count} ${unit[c.type]}${c.type}`).join("、")}` : ""}。` : "";
  const tidy = tidyAdvice(plan.tidy);
  const out = [
    `结论：${total}${verdict}${uncertainPaths.size ? `另有 ${uncertainPaths.size} 处拿不准，见“要你定的”。` : ""}${tidy.length ? "库有点乱，建议先整理，见下面的“整理建议”。" : ""}`,
    `登记好以后，工作台上${canPages.length ? `能用的：${canPages.join("、")}` : "还没有能用的页面"}${notPages.length ? `；还用不了：${notPages.join("、")}` : ""}。`,
    `（知识库：${plan.root}。我看了目录和文件里的事项线索；登记为不读的位置没打开，也没改任何东西。）`,
    "",
    ...tidy,
  ];

  if (plan.warnings?.length) out.push("可继续使用的旧登记（确认写登记后一起换成阶段，原文件状态值不改）：", ...plan.warnings.map((w) => `- ${w}`), "");

  // 要你定的：拿不准的状态 → 写登记（含地图、补状态）→ 建空文件夹和总目录
  const asks = [];
  if (unsure.length) {
    const labels = [...new Set(unsure.map((u) => u.label).filter(Boolean))];
    asks.push(`这几份我拿不准算哪个阶段：${unsure.map((u) => `${u.name}（${u.rel}，原文“${u.seen}”）`).join("；")}。${labels.length ? `${labels.join("、")}各` : ""}算未开始、进行中还是已结束？这几份等你定了再写。${[...new Set(unsure.map((u) => u.type))].map((t) => `${t}只想记录和展示、不管阶段的，说“${t}不用状态”，这一类就不再问。`).join("")}${unsure.some((u) => u.type === "客户") ? "（客户只是很久没跟进的，默认算进行中；你说结束了才算已结束。）" : ""}`);
  }
  if (plan.legacy.length) asks.push(`把 ${plan.legacy.join("、")} 的登记并进 AGENTS.md？确认后把单独的原文件移到本次升级备份。${plan.registrationLinks?.length ? "同时更新 " + plan.registrationLinks.join("、") + " 里的登记链接。" : ""}`);
  asks.push(...decide);
  const writeParts = [
    plan.profileChanges ? `把我认的（见下面“我是这样认的”）写成登记，${plan.profile ? `写进 ${plan.profileTarget}（只动登记那几节）` : plan.hasAgents ? "在你的 AGENTS.md 里加一段登记" : `新建一份 ${plan.profileTarget}`}` : null,
    !map || allSet || plan.blockSame ? null : plan.hasBlock ? "把 AGENTS.md 里“我的资料在哪”那一段换成新的" : plan.hasAgents ? "在你的 AGENTS.md 末尾加一段，说明各样东西在哪（全文在最后，原有内容一字不动）" : "新建一份 AGENTS.md，说明各样东西在哪（全文在最后）",
    readmeLine ? `${readmeLine.say}` : null,
    fillItems.length ? "把缺的类型、名称、状态、更新、确认、隐私六项补到文件开头，来源有原件才补，没有原件就不补这一行，已有来源沿用；在 AGENTS.md 里的登记中记下补过字段的原有文件，不把整份内容抬成已确认。拿不准的整份先不写。写前备份，正文一个字不动；以后以开头字段为准，AI 改状态就改开头，正文旧状态行可顺手改成一致，读取不依赖它" : null,
  ].filter(Boolean);
  const nums = ["①", "②", "③", "④"];
  if (writeParts.length) asks.push(`同意我${writeParts.length > 1 ? `做这 ${writeParts.length} 件事吗：${writeParts.map((x, i) => `${nums[i]} ${x}`).join("；")}` : `${writeParts[0]}吗`}？${map ? "暂缓合并就保留现状。" : "这次只写登记，保留原有地图。"}`);
  const use = { "建-报告": "总助出的日报、周报放这（里面分日报、周报两个位置），工作台的报告页读这里", "建-收件箱": "新材料先放这，工作台驾驶舱里“要你确认的资料”读这里" };
  const whys = [...new Set(builds.map((i) => i.why).filter(Boolean))];
  if (builds.length) asks.push(`我会新建 ${builds.length} 个文件夹（“都按你说的办”就包含）：${builds.map((i) => `${i.id.replace(/^建-/, "")}放在 ${i.mkdir}——${use[i.id]}`).join("；")}。${whys.length ? `放这里是因为${whys.join("；")}。` : ""}${builds.length > 1 ? "不要哪个" : "不要"}就说${builds.map((i) => `“${i.id.replace(/^建-/, "不建")}”`).join("或")}；想放别处，告诉我放哪。`);
  if (skipped.length) asks.push(`你说了先不建：${skipped.map((i) => i.id.replace(/^建-/, "")).join("、")}。工作台上对应那一页先用不了，以后说${skipped.map((i) => `“${i.id.replace(/^建-/, "建")}”`).join("或")}再补。`);
  if (named.length && !allSet) asks.push(`${named.map((i) => `${i.id.replace(/^建-/, "")}（${i.mkdir}）`).join("、")}现在没有，这次不替你建；要建请单独说“建${named[0].id.replace(/^建-/, "")}”。`);
  const creation = plan.items.find((i) => chosen(i) && i.id === "登记-创作资料");
  if (creation) asks.push(`工作台写稿时会参考的“创作资料”，我在库里找到这几份：${plan.creation.map(creationSay).join("；")}。登记进去吗（“都按你说的办”就包含）？登记后在工作台写稿，“参考了”那一行会列出用到的是哪几份。哪份不对、不想让它参与写稿，告诉我去掉；库里没有的我不新建。`);
  if (lack.length) asks.push(`要不要补${lack.map((i) => i.id === "补总目录" ? "一张总目录 index.md（每个对象一行、链到原文件）" : i.say).join("、")}？`);
  // 刚升级完复查、什么都不用改时，不再摆一个空的“要你定的”（外测 P2：复检输出太长）
  if (asks.length || !allSet) out.push("要你定的：");
  if (asks.length) asks.forEach((x, i) => out.push(`${i + 1}. ${x}`)); else if (!allSet) out.push("（没有）");
  // 拿不准的，按原文各给一个倾向：原文说过已经没续、不合作了的倾向已结束；只是有点悬、可能怎样的，还没说结束，倾向进行中
  const lean = (u) => (/没续|没再合作|已经不合作|不合作了|流失/.test(u.seen) && !/可能|也许|说不定|怕/.test(u.seen) ? "已结束" : "进行中");
  const leaning = unsure.filter((u) => /没续|没再合作|有点悬/.test(u.seen));
  const rec = leaning.map((u) => `${u.name}算${lean(u)}`);
  if (asks.length) out.push("", `可以直接回一句：“都按你说的办${rec.length ? `，${rec.join("，")}` : ""}。”${rec.length ? `（${leaning.map((u) => `${u.name}${lean(u) === "已结束" ? "原文说已经没续了" : "还没说结束"}`).join("，")}；照你的实际情况改。）` : ""}${builds.length ? `这句话包含新建${builds.map((i) => i.id.replace(/^建-/, "")).join("、")}，不包含新建别的文件夹` : "这句话不包含新建文件夹"}，也不替你决定拿不准的事项或状态。也可以只挑几条。我收到你的回答才动手。`);
  else out.push(...(allSet ? [] : [""]), allSet ? `没有要你确认的，这次什么都不用改。${named.length ? `（${named.map((i) => i.id.replace(/^建-/, "")).join("、")}还没有，想建再单独说“建${named[0].id.replace(/^建-/, "")}”。）` : ""}` : "你确认以后我才动手。");
  out.push("");

  // 长清单放在要你定的后面（外测 A1：要选的在最前）
  // 我是怎么认的
  if (counted.length) {
    out.push("我是这样认的：");
    for (const c of counted) out.push(`- ${c.type} ${c.count} ${unit[c.type] || "个"}：${(c.names_list || c.examples || []).join("、")}${c.count > (c.names_list || c.examples || []).length ? " 等" : ""}${c.roster?.length ? `；${c.roster[0].from} 的名录里另有 ${c.roster.length} 位（${c.roster.map((r) => r.where ? `${r.name}·${r.where}` : r.name).join("、")}），写在别的页面里，没有单独的档案，先不算进去` : ""}`);
    const asData = seen.flatMap((c) => [...(c.summaries || []), ...(c.asData || [])]).map((r) => r.split("/").pop().replace(/\.md$/i, ""));
    if (asData.length) out.push(`- 这几份我当成资料，没算成一个个对象：${[...new Set(asData)].join("、")}`);
    const off = plan.classes.filter((c) => statusOff(c) && c.count).map((c) => c.type);
    if (off.length) out.push(`- ${off.join("、")} 我当成只记录的：不用状态，不往文件开头补东西，工作台上只展示（不想放上工作台的说一声，我不登记）`);
    const domains = plan.classes.find((c) => c.type === "项目")?.domains;
    if (domains?.length) out.push(`- ${plan.classes.find((c) => c.type === "项目").folder} 下面的 ${domains.join("、")} 我当成领域（给项目分组用），不是另外的类型；工作台上项目按它分类别`);
    if (plan.itemTable) out.push(`- 状态先按你的事项总表 ${plan.itemTable} 读，表里没有的单列在“要你定的”里`);
    if (plan.archived?.length) out.push(`- 这几个文件夹像归档、旧版或备份，里面的没算成事项：${plan.archived.join("、")}`);
    if (plan.exclude?.length) out.push(`- 你说不算事项的：${plan.exclude.join("、")}（${plan.excludeNew?.length ? "写登记时记进不读名单，" : "已在不读名单里，"}以后检查不再问）`);
    out.push("有认错的告诉我。", "");
  }
  if (plan.unclaimed?.length) {
    out.push("没认进任何一类的最外层文件夹：", ...plan.unclaimed.map((u) => `- ${u.folder}：${u.why}`), "这些在工作台“我关注的”里看不到，在“资料”里照样能翻。", "");
  }
  // 状态看出来的
  if (read.length || unsure.length) {
    out.push("这次要补的开头字段（正文状态只是预填值，你确认后才写）：");
    for (const type of [...new Set(read.map((r) => r.type))]) {
      const rs = read.filter((r) => r.type === type);
      for (const r of rs) out.push(`- ${type} ${r.name}：${r.from === "默认" ? '没写，先按“在卖”' : `“${r.value}” → ${r.phase || "拿不准"}`}；更新 ${r.updated}（${r.dateFrom}）；${r.confirm}、${r.privacy}；来源：${r.source}`);
    }
    for (const u of unsure) out.push(`- ${u.type} ${u.name}：状态拿不准；来源：${u.source}（等状态定了再写）`);
    out.push("");
  }

  // 外测 P1-2：老板原有的结构默认只读（有意的安全设计）；说清是哪几类，给一句他能直接回的确认话
  const readOnly = seen.filter((c) => !direct(c, plan)).map((c) => c.type);
  if (readOnly.length) out.push(readOnlyNote(readOnly, plan.positions.find((p) => p.key === LOG_KEY)?.path), "");
  const writes = seen.filter((c) => writable(c));
  if (writes.length) out.push(`可写登记：${writes.map((c) => `${c.type}的往来记在“${c.names.sections.往来记录}”`).join("；")}。每次新记录仍先确认；独立文件照原日期排法追加，旧记录不动，写前备份。`, "");


  // 明细
  out.push("—— 下面是明细，想核对再看 ——", "");
  out.push("对得上的（不用动）", ...(same.length ? same.map((x) => `- ${x}`) : ["- （没有）"]), "");
  out.push("有，叫法不一样（原地登记，确认后补开头字段）", ...(renamed.length ? renamed.map((x) => `- ${x}`) : ["- （没有）"]), "");
  if (optional.length) out.push("可以不答的小事", ...optional.map((x) => `- ${x}`), "");
  if (foldUnsure) out.push("拿不准的每一处（整理完再检查一次，剩下的再定）", ...(plan.uncertain || []).map((u) => `- ${u.rel}：${u.reason}`), "");
  if (full && allSet) out.push("登记和 AGENTS.md 里那一段都已是最新，这次不用写，也就不再列全文。", "");
  else if (full) {
    const secs = profileSections(plan, accept);
    out.push(`都按你说的办时，要写进 ${plan.profileTarget} 的登记${plan.profile ? "（只动这几节，别的内容不动）" : plan.hasAgents ? "（在你的 AGENTS.md 里加一段登记）" : "（新建这份文件）"}：`, "");
    for (const [t, b2] of Object.entries(secs)) out.push(`## ${t}`, "", b2, "");
    if (map) out.push(`都按你说的办时，${plan.hasAgents ? "要加进 AGENTS.md 的" : "新建的 AGENTS.md 里"}全文：`, "", agentsBlock(plan, accept), "");
  }
  const ids = plan.items.map((i) => i.id);
  if (navigation) out.push("（给 AI：根导航是可选项，老板选了才带 --accept 补根导航。）");
  if (readmeLine) out.push("（给 AI：根 README 那一行状态句跟着“都按你说的办”一起改；只想改这一处带 --accept 更新根导航状态，老板说不改就别带 all，逐项点名。）");
  if (creation) out.push("（给 AI：创作资料是 --accept 登记-创作资料，all 已含；老板要去掉其中几份，先登记再用 creation.mjs --remove，或这次不带它、改用 creation.mjs --add 逐份登记。）");
  if ((plan.uncertain || []).length) out.push("（给 AI：老板说某处不算事项，用 --exclude \"路径1,路径2\" 带上，写登记时记进不读名单，以后不再问。）");
  if (ids.length) out.push(`（给 AI：老板同意写登记就带 --write；只写登记、跳过地图摘要加 --registration-only；不同意动 AGENTS.md 就先不写；补状态是 --accept ${fillItems.map((i) => i.id).join(",") || "（无）"}；建文件夹和总目录是 --accept ${[...none, ...lack].map((i) => i.id).join(",") || "（无）"}；“都按你说的办”的 all 已含建-报告、建-收件箱，老板说“不建报告”就加 不建-报告，只说“建报告”就只带 建-报告。拿不准的状态，老板说了以后用 --set "名称=他说的" 带上，比如 --set "拾页书店=进行中"。）`);
  return out.join("\n").replace(/\n+$/, "\n");
}

/** 在文件开头加一行状态。开头那几行的认法和读的时候一样（两行单独的 ---）；BOM 和换行符照原样。改不了的抛错，不硬改 */
/** 写进开头的一个值：带冒号、井号、引号、方括号这些会让 YAML 读错的，加英文双引号（约定 11.9：合法 YAML） */
export const yamlScalar = (v) => {
  const s = String(v);
  return /^[\s\-?:,[\]{}#&*!|>'"%@`]|[:#]\s|\s$|^(true|false|null|yes|no|~|\d[\d.\-:]*)$/i.test(s) ? JSON.stringify(s) : s;
};
export function insertStatus(original, field, value) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const t = bom ? original.slice(1) : original;
  const eol = t.includes("\r\n") ? "\r\n" : "\n";
  const lines = t.split(/\r?\n/);
  const close = lines[0] === "---" ? lines.findIndex((l, i) => i > 0 && l === "---") : -1;
  if (close < 0) {
    if (lines[0] === "---") throw new Error("开头有一行 --- 但没找到结束的那一行，我不敢动");
    return `${bom}---${eol}${field}: ${yamlScalar(value)}${eol}---${eol}${eol}${t}`;
  }
  const at = lines.findIndex((l, i) => i > 0 && i < close && new RegExp(`^${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`).test(l));
  if (at > 0) {
    const empty = lines[at].slice(field.length + 1).trim() === "" && !/^\s+-\s/.test(lines[at + 1] || "");
    if (!empty) throw new Error(`开头已经有“${field}”这一行了，写法我认不出，不重复加`);
    lines[at] = `${field}: ${yamlScalar(value)}`;
  } else lines.splice(close, 0, `${field}: ${yamlScalar(value)}`);
  return bom + lines.join(eol);
}

function indexText(plan, root, logDir, accept = new Set()) {
  // 一律写双链（约定 11.9，Obsidian 直接认）；表格里的竖线要转义
  const link = (o) => `[[${o.rel.replace(/\.md$/i, "")}\\|${cell(o.name)}]]`;
  const lines = ["# 总目录", "", `${today()} 由老板知识库的升级检查生成：每个对象一行，链到原文件。正文没有动；对象多了少了，再做一次升级检查会重新生成这份。`, ""];
  for (const c of plan.classes.filter((x) => x.count)) {
    lines.push(`## ${c.type}`, "", `| 名称 | 状态 | 文件 |`, "|---|---|---|");
    for (const original of countClass(root, c, logDir).objects) {
      const f = (accept.has("all") || accept.has(`补状态-${c.type}`)) && c.fills?.find((f) => f.rel === original.rel && f.value);
      const o = f ? { ...original, raw: f.value, status: c.statusMap[f.value] || toPhase(c.type, f.value) || original.status } : original;
      lines.push(`| ${cell(o.name)} | ${o.raw && o.raw !== o.status ? `${o.status}（${cell(o.raw)}）` : o.status} | ${link(o)} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * 动手（老板确认以后）。accept：同意的补和建（id 的集合，"all" 含建-报告、建-收件箱，“不建-X”排除；别的建文件夹要点名）；map：加不加 AGENTS.md 那一段。
 * 改已有文件之前先备份到 backupRoot。dryRun 只返回会做什么。
 */
export function apply(plan, { accept = new Set(), map = true, dryRun = false, backupRoot = locations().backupRoot } = {}) {
  const root = plan.root;
  const ok = (id) => accepted(accept, id);
  // “不建-报告”“建-报告”这类清单里没有对应的（文件夹已经在了，或找到了现成的）也不算错：照常写登记
  const unknown = [...accept].filter((id) => id !== "all" && !/^不(?:建|登记)-/.test(id) && !DEFAULT_BUILD.has(id) && !plan.items.some((i) => i.id === id));
  if (unknown.length) throw new Error(`这几项不在清单里：${unknown.join("、")}（清单里有：${plan.items.map((i) => i.id).join("、") || "没有可选的项"}）`);
  const todo = [];
  const logDir = plan.positions.find((p) => p.key === LOG_KEY)?.path || null;
  for (const i of plan.items) if (i.mkdir && ok(i.id)) {
    todo.push({ op: "mkdir", path: i.mkdir, say: `建文件夹 ${i.mkdir}` });
    const readme = emptyReadme(i.id.replace(/^建-/, ""));
    if (readme && !isFile(join(root, i.mkdir, "README.md"))) todo.push({ op: "write", path: `${i.mkdir}/README.md`, text: readme, say: `在 ${i.mkdir} 里放一份三行的说明（放什么、对应工作台哪一页）` });
    // 报告按工作台的读法分日报、周报：<报告>/日报/2026-12-01.md、<报告>/周报/2026-W49.md
    if (i.id === "建-报告") for (const k of Object.keys(REPORT_PARTS)) {
      const sub = `${i.mkdir}/${k}`;
      if (!isFile(join(root, sub, "README.md"))) todo.push({ op: "write", path: `${sub}/README.md`, text: reportPartReadme(k), say: `建 ${sub}，放一份三行的说明` });
    }
  }
  const profAbs = join(root, plan.profileTarget);
  const strict = (rel) => { try { if (!realInside(root, join(root, rel))) throw new Error("链接不在知识库里面"); return readRuleText(join(root, rel)); } catch (e) { throw new Error(`${rel}：${e.message}`); } };
  const originals = new Map(legacyProfiles(root).map(path => [path, strict(path)]));
  const source = resolveRegistration(root, path => originals.get(path) ?? strict(path));
  const before = source.path ? source.text : null;
  const agents = isFile(profAbs) ? strict("AGENTS.md") : "";
  const layout = checkLayout(root);
  const sourceOptions = { rawRoot: plan.positions.find((p) => p.key === "原件")?.path, excluded: [...layout.excluded, ...layout.noread] };
  const actualPlan = structuredClone(plan);
  for (const c of actualPlan.classes) {
    if (!ok(`补状态-${c.type}`) || !c.fills) continue;
    const field = c.statusField || DEFAULT_STATUS_FIELD;
    const allowed = new Set([...defaultLabels(c.type), ...Object.keys(c.statusMap || {}), ...PHASES]);
    for (const f of c.fills) {
      if (!f.value) continue;
      if (!allowed.has(f.value)) throw new Error(`${f.rel} 要补的状态“${f.value}”不认识（${c.type}可以写：${[...allowed].join("、")}）`);
      if (!c.fillable?.includes(f.rel)) throw new Error(`${f.rel} 不在这次要补状态的文件里`);
      let text;
      try {
        const original = strict(f.rel);
        f.original = head(original)?.["类型"] === undefined;
        text = insertFields(original, objectFieldPlan(root, f, c, original, f.value, sourceOptions).fields, yamlScalar);
      } catch (e) { throw new Error(`${f.rel} 补不了状态：${e.message.replace(`${f.rel}：`, "")}`); }
      todo.push({ op: "write", path: f.rel, text, say: `在 ${f.rel} 开头补标准字段（${field}: ${f.value}），正文不动` });
    }
  }
  const after = upsertSections(before ?? NEW_PROFILE(today()), profileSections(actualPlan, accept));
  const next = putRegistration(agents, after, { old: source.old, guide: map ? agentsBlock(plan, accept) : undefined });
  if (next !== agents) todo.push({ op: "write", path: "AGENTS.md", text: next, say: "更新 AGENTS.md 里的登记" });
  if (ok("补总目录") && plan.items.some((i) => i.id === "补总目录")) todo.push({ op: "write", path: "index.md", text: indexText(plan, root, logDir, accept), say: "新建 index.md（总目录）" });
  if (ok("补根导航") && plan.items.some((i) => i.id === "补根导航") && !existsSync(join(root, "README.md"))) todo.push({ op: "write", path: "README.md", text: rootReadme(plan, accept), say: "新建 README.md（给人看的导航）" });
  if (ok("更新根导航状态") && plan.items.some((i) => i.id === "更新根导航状态") && isFile(join(root, "README.md"))) {
    const old = strict("README.md"), text = updateUpgradeLine(old);
    if (text !== old) todo.push({ op: "write", path: "README.md", text, say: "把根目录 README.md 里“还没有做过检查升级”那一行改成已做过（只改这一行）" });
  }
  const legacy = legacyProfiles(root);
  if (legacy.length) todo.push(...registrationLinks(root, legacy));
  for (const path of legacy) todo.push({ op: "archive", path, say: `把 ${path} 移入本次升级备份` });
  // 写之前再查一遍：每个位置都在知识库里面（顺着链接也不出去），同一份文件只改一次
  const paths = new Set();
  for (const t of todo) {
    const abs = join(root, t.path);
    if (!safeRel(cleanPath(t.path)) || !realInside(root, abs)) throw new Error(`${t.path} 不在知识库里面（或者是一个指到外面的链接），不动它。`);
    if (paths.has(abs)) throw new Error(`${t.path} 这次要改两回，不对劲，先停下。`);
    if (t.op === "archive" && (lstatSync(abs).isSymbolicLink() || (isFile(profAbs) && realpathSync(profAbs) === realpathSync(abs)))) throw new Error(t.path + " 与登记入口共用链接，先核对再合并");
    paths.add(abs);
  }
  if (dryRun) return { todo, backupDir: null };
  // 先把要改的原文件全部备份好、写好说明，再动手
  const olds = todo.filter((t) => (t.op === "write" || t.op === "archive") && isFile(join(root, t.path)));
  let backupDir = null;
  if (olds.length) {
    mkdirSync(backupRoot, { recursive: true });
    backupDir = mkdtempSync(join(backupRoot, `${stamp()}-升级检查-`));
    for (const t of olds) { mkdirSync(dirname(join(backupDir, t.path)), { recursive: true }); copyFileSync(join(root, t.path), join(backupDir, t.path)); }
    writeFileSync(join(backupDir, "说明.txt"), `这是老板知识库升级检查在 ${stamp()} 改动之前留的备份，知识库：${root}\n要恢复哪份，把这里的同名文件复制回知识库里原来的位置。\n备份了这几份：\n${olds.map((t) => `- ${t.path}`).join("\n")}\n`, "utf8");
  }
  const done = [];
  for (const t of todo) {
    const abs = join(root, t.path);
    try {
      mkdirSync(t.op === "mkdir" ? abs : dirname(abs), { recursive: true });
      if (t.op === "write") {
        if (t.path === "AGENTS.md") {
          if ((isFile(abs) ? strict(t.path) : "") !== agents) throw new Error("AGENTS.md 已改变，请重新检查");
          for (const [path, original] of originals) if (strict(path) !== original) throw new Error(path + " 已改变，请重新检查");
        }
        writeTextAtomic(abs, t.text);
      }
      if (t.op === "archive") {
        const saved = join(backupDir, t.path);
        if (strict(t.path) !== originals.get(t.path) || !readFileSync(abs).equals(readFileSync(saved))) throw new Error("旧登记已改变，请重新检查");
        unlinkSync(abs);
      }
    } catch (e) {
      throw new Error(`做到“${t.say}”时出错了（${e.code || e.message}）。已经做完的：${done.join("；") || "还没有"}。${backupDir ? `改之前的原文件都在 ${backupDir}。` : ""}`);
    }
    done.push(t.say);
  }
  return { todo, backupDir };
}

const USAGE = `用法：node upgrade.mjs "<知识库>" [--json] [--json-out "<草案.json>"] [--plan "<草案.json>"] [--write [--accept 项1,项2|all] [--no-map]]
  不带 --write 只读：出差异清单。--json 把草案打成 JSON（改好以后用 --plan 带回来）。
  --json-out "<文件>" 同样的草案，由脚本自己用 UTF-8（无 BOM）写进这个文件，不在屏幕上打印；Windows 的 PowerShell 5.1 用 > 存会变成 UTF-16，所以存草案用它。
  --write 老板确认以后才带：写对照表、AGENTS.md 加一段（--registration-only 只写登记；--no-map 暂缓写入）；--accept 点名的补和建才做。
  --accept all 表示“都按你说的办”：含新建报告、收件箱两个文件夹，老板说不要就加 不建-报告、不建-收件箱；
  别的文件夹（关于我等）必须点名。只补报告或收件箱：--accept 建-报告（不重做别的）。
  --backup-root "<备份文件夹>" 指定这次备份位置；不带时仍用用户文件夹/.boss-kb/备份。
  --set "拾页书店=进行中,南巷咖啡=已结束" 老板对拿不准的状态说了算哪个，按名称带进去（补状态时写进那份文件开头）。
  --exclude "资料/试写,旧事项.md" 老板说不算事项的路径：这次不列，写登记时记进“不读”名单，以后检查不再问。
  --no-status "项目,知识与研究" 老板说只记录和展示、不管状态的类：登记里这一类的状态字段写“不用”，不再问阶段、不补状态。
  --writable "项目,客户" 老板说了“项目可以直接写”以后才带：给这几类的“叫法”表加“| 可写 | 是 |”。先不带 --write 预览，确认后再带 --write。`;

/** 可选的目录调整（产出/ 改成 output/ 这类）：不改也能用。多了只给一句合计，别一行行刷屏（外测 P2：复检多出 14 行） */
export function layoutMoveNote(moves) {
  const say = (m) => `${m.from} → ${m.to}`;
  if (moves.length <= 3) return ["可选目录调整（保持现状可略过）：", ...moves.map((m) => `- ${say(m)}；单独确认后使用 --move-layout ${m.kind} --write`)].join("\n");
  const kinds = [...new Set(moves.map((m) => m.kind))];
  return `可选目录调整（保持现状可略过）：有 ${moves.length} 处可以改，比如 ${say(moves[0])}。不改也能用；想改先用 ${kinds.map((k) => `--move-layout ${k}`).join("、")} 看完整清单，确认后再加 --write。`;
}

function parseArgs(argv) {
  const o = { kb: null, json: false, plan: null, write: false, accept: new Set(), map: true, help: false, sets: {}, exclude: [], writable: [], noStatus: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--json-out") { const v = argv[++i]; if (!v || v.startsWith("--")) throw new Error(`--json-out 后面要跟一个文件路径\n\n${USAGE}`); o.jsonOut = normalizeInputPath(v); }
    else if (a === "--move-layout") o.move = argv[++i];
    else if (a === "--plan") o.plan = argv[++i];
    else if (a === "--write") o.write = true;
    else if (a === "--backup-root") o.backupRoot = normalizeInputPath(argv[++i]);
    else if (a === "--accept") for (const x of String(argv[++i] || "").split(/[,，]/)) { if (x.trim()) o.accept.add(x.trim()); }
    else if (a === "--no-map") o.defer = true;
    else if (a === "--registration-only") o.map = false;
    else if (a === "--exclude") for (const x of String(argv[++i] || "").split(/[,，;；]/)) { if (x.trim()) o.exclude.push(x.trim()); }
    else if (a === "--no-status") for (const x of String(argv[++i] || "").split(/[,，;；、]/)) { if (x.trim()) o.noStatus.push(x.trim()); }
    else if (a === "--writable") for (const x of String(argv[++i] || "").split(/[,，;；、]/)) { if (x.trim()) o.writable.push(x.trim()); }
    else if (a === "--set") for (const x of String(argv[++i] || "").split(/[,，;；]/)) { const at = x.search(/[=＝]/); if (at > 0) o.sets[x.slice(0, at).trim()] = x.slice(at + 1).trim(); }
    else if (a === "-h" || a === "--help") o.help = true;
    else if (!a.startsWith("--") && !o.kb) o.kb = a;
    else throw new Error(`看不懂这个参数：${a}\n\n${USAGE}`);
  }
  return o;
}

export function main(argv) {
  const o = parseArgs(argv);
  if (o.help || !o.kb) { console.log(USAGE); return o.help ? 0 : 1; }
  const root = normalizeInputPath(o.kb);
  if (!isDir(root)) { console.log(`找不到这个文件夹：${root}\n请老板确认知识库放在哪个文件夹。`); return 2; }
  if (o.defer && o.write) { console.log("已暂缓：登记现在写在 AGENTS.md，这次没有写入。"); return 0; }
  const moves = layoutMoves(root);
  if (o.move) {
    if (!["assistants","output"].includes(o.move)) throw new Error("--move-layout 只接受 assistants 或 output");
    console.log(JSON.stringify(o.write ? moveLayout(root, o.move, { backupRoot:o.backupRoot }) : moves.filter(m => m.kind === o.move), null, 2));
    return 0;
  }
  if (moves.length && !o.json && !o.jsonOut && !o.write && !o.writable.length) console.log(layoutMoveNote(moves));
  const base0 = o.plan ? { ...JSON.parse(readFileSync(o.plan, "utf8")), root } : scan(root);
  const draft = { ...base0, sets: o.sets, exclude: [...(base0.exclude || []), ...o.exclude] };
  if (o.writable.length) {
    // 老板说了“项目可以直接写”：只给点名的几类加“| 可写 | 是 |”，别的不动
    const known = (draft.classes || []).map((c) => c.type);
    const missing = o.writable.filter((t) => !known.includes(t));
    if (missing.length) throw new Error(`--writable 里的“${missing.join("、")}”不是登记过的类（登记的有：${known.join("、") || "还没有"}）`);
    draft.classes = draft.classes.map((c) => o.writable.includes(c.type) ? { ...c, names: { ...(c.names || {}), writable: true } } : c);
  }
  if (o.noStatus.length) {
    // 老板说了“项目不用状态”：点名的几类状态字段写“不用”，只记录和展示
    const known = (draft.classes || []).map((c) => c.type);
    const missing = o.noStatus.filter((t) => !known.includes(t));
    if (missing.length) throw new Error(`--no-status 里的“${missing.join("、")}”不是认出来或登记过的类（有：${known.join("、") || "还没有"}）`);
    draft.classes = draft.classes.map((c) => o.noStatus.includes(c.type) ? { ...c, statusField: STATUS_OFF, statusMap: {}, unmapped: [] } : c);
  }
  for (const [name, value] of Object.entries(o.sets)) if (!value || /[\r\n|:]/.test(value)) throw new Error(`--set 里“${name}”的状态写法不对：${value}`);
  const plan = finalize(draft);
  if ((o.json || o.jsonOut) && !o.write) {
    // 草案带上没写状态的每一份文件（清单里只列前几份），好让 AI 逐份填老板说的值
    const withFills = { ...draft, classes: plan.classes, layoutMoves: moves };
    const text = JSON.stringify(withFills, null, 2);
    if (o.jsonOut) {
      mkdirSync(dirname(o.jsonOut), { recursive: true });
      writeTextAtomic(o.jsonOut, text + "\n");
      console.log(`草案已写到：${o.jsonOut}（UTF-8）。按老板说的改好以后，用 --plan "${o.jsonOut}" 带回来。`);
      if (o.json) console.log(text);
    } else console.log(text);
    return 0;
  }
  if (o.writable.length && !o.write) {
    const secs = profileSections(plan, new Set());
    console.log([`预览（什么都没改）：给 ${o.writable.join("、")} 登记成可写，AGENTS.md 里改成下面这样，别的不动：`, "",
      ...o.writable.flatMap((t) => [`## 叫法：${t}`, "", secs[`叫法：${t}`] || "", ""]),
      "可写以后：AI 和工作台确认后可以直接往这几类原来的动态或往来记录里追加；每次写前备份，原有文字一字不动。",
      "老板确认后，同一条命令加 --write 再跑一次。"].join("\n"));
    return 0;
  }
  // 预览给的就是“都按你说的办”时要写下的全文
  if (!o.write) { console.log(report(plan, { full: true, map: o.map, accept: o.accept.size ? o.accept : new Set(["all"]) })); return 0; }
  const { todo, backupDir } = apply(plan, { accept: o.accept, map: o.map, backupRoot: o.backupRoot });
  const done = finalize({ ...draft, profile: plan.profileTarget });
  console.log([
    todo.length ? `结论：登记好了，改了 ${todo.length} 处，你原有的文件夹和文件没有搬、没有改名。` : "结论：没有要改的，登记已经是最新的。",
    ...(backupDir ? [`改之前的原文件都备份了，在：${backupDir}（要恢复哪份，把它复制回原来的位置）`] : []),
    "",
    "下一步：",
    "- 要搭工作台的话，把下面这段话发给 AI（改了 AGENTS.md 的，要新开对话才生效）：",
    nextWords(done),
    ...(todo.length ? ["", "—— 下面是明细 ——", "做了这些：", ...todo.map((t, i) => `${i + 1}. ${t.say}`)] : []),
    ...(o.map ? [] : ["AGENTS.md 已写入登记，这次跳过地图摘要。"]),
    ...readOnlyTail(done),
  ].join("\n"));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.log(e.message); process.exitCode = 1; }
}
