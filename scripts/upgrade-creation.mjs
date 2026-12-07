// 创作资料（2026-12-08 A梦 定）：工作台写稿时要参考的那几份——人设、口吻、写法、样本、不能碰的、产品事实。
// 升级检查和梳理时在库里找候选，列给老板确认后登记进“创作资料”一节；库里没有的不新建。
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { head, readHead, isSummaryName, CREATION_SECTION, CREATION_HEAD, CREATION_USES } from "./mapping.mjs";
import { ARCHIVE_DIR } from "./upgrade-items.mjs";
import { resolveLayout as checkLayout } from "./lib.mjs";

export { CREATION_SECTION, CREATION_HEAD, CREATION_USES };
const SKIP = new Set(["工作台", "node_modules", ".git", ".obsidian", ".trash"]);
const FILE_LIMIT = 3000;
/** 内容平台和写作相关的词：做法、话术这类文件的“适用”里出现了，才算写稿用的写法 */
const PLATFORM = /小红书|公众号|抖音|视频号|B站|b站|知乎|微博|快手|朋友圈|播客/;
const CONTENT = new RegExp(`${PLATFORM.source}|内容|写作|写稿|文案|选题|稿件|标题|笔记写法`);
const ACCOUNT = /账号|帐号|人设|定位/;
const VOICE = /说话方式|品牌与口吻|口吻|语气|文风|风格指南|表达风格/;
const BOUNDARY = /^边界$|边界与禁忌|不能碰|不能说|禁区|红线|避讳|敏感词/;
const REVISION = /改稿记录/; // 老板改过 AI 稿子留下的记录；“改稿后记下来”这类任务手册不算
const METHOD_TYPES = new Set(["方法", "做法", "话术", "判断样本"]);
const SCOPE_KEYS = ["适用", "工作", "范围", "平台", "用于", "场景"];

const platformOf = (...texts) => texts.map((t) => String(t || "").match(PLATFORM)?.[0]).find(Boolean) || "";
const base = (rel) => rel.split("/").pop().replace(/\.md$/i, "");

function walk(root, blocked) {
  const files = [], dirs = [];
  const isBlocked = (rel) => blocked.some((p) => rel === p || rel.startsWith(`${p}/`));
  const go = (rel) => {
    let es = [];
    try { es = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of es.sort((a, b) => a.name.localeCompare(b.name, "en-US"))) {
      if (e.name.startsWith(".") || SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (isBlocked(r)) continue;
      if (e.isDirectory()) { if (ARCHIVE_DIR.test(e.name)) continue; dirs.push(r); go(r); }
      else if (/\.md$/i.test(e.name) && files.length < FILE_LIMIT) files.push(r);
    }
  };
  go("");
  return { files, dirs };
}

/**
 * 在库里找创作资料的候选：[{ use, path, for, why }]。已经登记过的位置（registered 的 path）不再列。
 * classes 是升级检查认出的几类（作品文件夹当样本、产品文件夹当产品事实）。只列库里真有的文件和文件夹。
 */
export function creationCandidates(root, { classes = [], registered = [] } = {}) {
  let blocked = [];
  try { const l = checkLayout(root); blocked = [...(l.excluded || []), ...(l.noread || [])]; } catch { /* 读不到规矩就不额外挡 */ }
  const { files, dirs } = walk(root, blocked);
  const have = new Set(registered.map((r) => r.path));
  const out = [];
  const add = (use, path, forWhat, why) => {
    if (have.has(path) || out.some((x) => x.path === path)) return;
    if ([...have, ...out.map((x) => x.path)].some((p) => path.startsWith(`${p}/`))) return; // 整个文件夹已经登记（或列了）的，里面的不再单列
    out.push({ use, path, for: forWhat, why });
  };
  // 账号：名字里带“账号”的文件夹整个算；文件夹外面的账号文件、开头类型写着“账号”的文件单算
  for (const d of dirs) if (ACCOUNT.test(base(d)) && /账号|帐号/.test(base(d))) add("人设与定位", d, platformOf(d), "账号文件夹");
  for (const f of files) {
    if (isSummaryName(f.split("/").pop())) continue;
    const name = base(f);
    const fm = head(readHead(join(root, f))) || {};
    const typed = typeof fm.类型 === "string" ? fm.类型 : "";
    const scope = SCOPE_KEYS.map((k) => (Array.isArray(fm[k]) ? fm[k].join(" ") : fm[k] || "")).join(" ");
    if (typed === "账号" || /^(.+)?(账号|帐号)(资料|档案|定位)?$/.test(name)) add("人设与定位", f, platformOf(fm.平台, name, f), "账号资料");
    else if (/人设|定位/.test(name) && !/产品定位/.test(name)) add("人设与定位", f, platformOf(fm.平台, name, f), "人设定位");
    else if (VOICE.test(name)) add("风格与口吻", f, platformOf(scope, name), "说话方式、口吻");
    else if (BOUNDARY.test(name)) add("不能碰的", f, platformOf(scope, name), "边界");
    else if (REVISION.test(name)) add("写法", f, platformOf(scope, name), "改稿记录：你改过的地方");
    else if (METHOD_TYPES.has(typed) && CONTENT.test(`${scope} ${name}`)) add("写法", f, platformOf(scope, name), `${typed}，适用写稿`);
  }
  for (const c of classes) {
    if (!c.folder || c.folder === "." || !c.count) continue;
    if (c.type === "作品") add("样本", c.folder, "", `作品 ${c.count} 个，写稿时当样本`);
    if (c.type === "产品") add("产品事实", c.folder, "", `产品 ${c.count} 个，写到产品时以这里为准`);
  }
  // 库里一份写稿专用的（人设、口吻、写法、边界）都没有、也没登记过：不写内容的老板，不拿作品、产品文件夹来问
  if (!registered.length && !out.some((x) => !["样本", "产品事实"].includes(x.use))) return [];
  const order = (u) => { const i = CREATION_USES.indexOf(u); return i < 0 ? CREATION_USES.length : i; };
  return out.sort((a, b) => order(a.use) - order(b.use));
}

const cell = (s) => String(s ?? "").replace(/\|/g, "／");
/** 登记表：已登记的照留在前，新的接在后面 */
export function creationTable(rows) {
  return [`| ${CREATION_HEAD.join(" | ")} |`, `|${CREATION_HEAD.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${[r.use, r.path, r.for || "", r.confirm || "待确认"].map(cell).join(" | ")} |`)].join("\n");
}

/** 给老板看的一句：用途 → 位置（用于哪） */
export const creationSay = (r) => `${r.use}：${r.path}${r.for ? `（${r.for}）` : ""}`;
