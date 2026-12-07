// 体检：按登记读的知识库（老板自己的结构，或约定的新结构；根目录有登记过的 知识库档案.md，AGENTS.md 没有“老板知识库 v2”标记）。
// 查登记本身和磁盘是否对得上；正文状态旧登记提示升级补开头字段。只有用默认写法的那几类才查文件开头。只读。
import { resolveRegistration } from "./registration.mjs";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { readMapping, listObjects, readObjectSections, head, readHead, TYPE_LIBRARY, LOG_KEY, POSITION_KEYS, classPhases, looksLikeContactNumber, NO_STATUS, UNSORTED, handbookFormat, isNewSkeleton } from "./mapping.mjs";
import { walk, hasSecret } from "./check-rules.mjs";
import { registeredEntryWarnings } from "./check-entry.mjs";
import { resolveLayout, rel as relOf, read, inFolder, isSensitivePath } from "./lib.mjs";

export const MAPPED_FORMAT = "按登记读";
const REQUIRED = ["类型", "名称", "状态", "更新", "确认", "隐私", "来源"];
const CONFIRM = ["已确认", "待确认", "已过期"];
const PRIVACY = ["私密", "内部", "可公开"];
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** 这个文件夹该不该按登记来体检：有登记过的档案，而且不是本 Skill 建的 v2 结构 */
export function isMappedKb(root, agentsText, markRe) {
  try {
    const m = readMapping(root);
    return m.listed && !m.old && (m.profile.path === "AGENTS.md" || !markRe.test(agentsText || ""));
  } catch { return false; }
}

export function checkMapped(root, agentsText, { forbid = [], stage = null } = {}) {
  const manual = handbookFormat(resolveRegistration(root).text);
  const errors = [];
  const warnings = [];
  const m = readMapping(root);
  warnings.push(...m.warnings);
  errors.push(...m.problems.map((p) => `登记有问题：${p}`));
  for (const key of POSITION_KEYS) {
    const p = m.positions[key];
    if (p.from !== "登记" || key === LOG_KEY || key === "原件") continue; // 往来记录、原件用到时再建（约定 11.1）
    if (existsSync(join(root, p.path))) continue;
    // 助理、“你是谁这一页”不归知识库这边管：登记了但现在没有，只提醒
    (["你是谁这一页", "助理"].includes(key) ? warnings : errors).push(`“位置”表里登记的${key}（${p.path}）现在没有：搬走了就改登记，说“检查一下我的知识库”`);
  }
  for (const key of ["关于我", "报告", "收件箱"]) if (m.positions[key].from !== "登记" && !existsSync(join(root, m.positions[key].path))) warnings.push(`还没有${key}（默认在 ${m.positions[key].path}）：工作台对应的那一页先用不了，要用就说“检查一下我的知识库”`);
  if (!m.classes.length) warnings.push("“我关注的”表里还没有登记任何一类（项目、客户这些）：工作台的“我关注的”没有东西可看");
  const types = {};
  let notes = 0;
  const logDir = m.positions[LOG_KEY].path;
  for (const c of m.classes) {
    if (!isDir(join(root, c.folder))) { errors.push(`“我关注的”里${c.type}登记的文件夹 ${c.folder} 现在没有`); continue; }
    const objects = listObjects(root, c, { logDir });
    types[c.type] = objects.length;
    notes += objects.length;
    // 老板自己的放法却一个也认不到，多半是放法变了；默认写法的空文件夹只是还没建，不提醒
    if (!objects.length && c.custom && !manual) warnings.push(`${c.type}（${c.folder}）里按登记的认法一个也没找到：文件放法变了就重新检查一次`);
    const unsorted = [...new Set(objects.filter((o) => o.status === UNSORTED).map((o) => o.raw))];
    if (unsorted.length) warnings.push(`${c.type}有 ${objects.filter((o) => o.status === UNSORTED).length} 个的状态对不上（${unsorted.join("、")}），工作台上归在“未归类”：在登记的状态对照里补上它算哪个阶段（未开始、进行中、已结束）`);
    const phased = classPhases(c); // 联系人这类不分阶段：不要求写状态
    const none = phased ? objects.filter((o) => o.status === NO_STATUS).length : 0;
    if (none) warnings.push(`${c.type}有 ${none} 个没写状态，工作台上显示“没标”`);
    const external = Object.entries(c.names.sections).filter(([, v]) => /\.md$/i.test(v));
    if (external.length) for (const o of objects) {
      // 单文件小事没有同目录动态也正常；这个约定用于事项文件夹的 README。
      if (!/\/README\.md$/i.test(o.rel)) continue;
      const parts = readObjectSections(root, o.rel, c);
      for (const [key, name] of external) if (!parts[key].found) warnings.push(`${o.rel} 的${key}登记为同目录 ${name}，现在没有或不能读`);
    }
    // 联系方式只写在哪能找到他：老板自己的写法也查这一项（2026-12-08）
    for (const o of objects) if (looksLikeContactNumber((head(readHead(join(root, o.rel))) || {})["联系方式"])) warnings.push(`联系方式只写在哪能找到他（比如“微信，备注云杉周总”），不写电话、邮箱这类号码：${o.rel}`);
    if (c.custom && !manual) continue; // 老板自己的写法：不查文件开头
    for (const o of objects) {
      const fm = head(readHead(join(root, o.rel)));
      // 开头没写“类型”的，是老板原有的文件（只是刚好放在默认位置）：不提示写法要改
      if (!fm || fm["类型"] === undefined) continue;
      // 只查必填的几项；大类和每类“认得的”字段都是可选，缺了不报（2026-12-08）
      // 不分阶段的一类（联系人）：不要求状态；名称没写就取文件名，也不催（升级检查不给这类补开头）
      const missing = REQUIRED.filter((k) => !(["状态", "名称"].includes(k) && !phased) && !(k === "来源" && m.upgradedOriginals.includes(o.rel)) && (fm[k] === undefined || fm[k] === ""));
      if (missing.length) warnings.push(`开头缺 ${missing.join("、")}：${o.rel}`);
      if (typeof fm["状态"] === "string" && fm["状态"] && o.status === UNSORTED) warnings.push(`状态“${fm["状态"]}”还不知道算哪个阶段（${c.customType ? "这是你自己登记的一类，没有默认叫法" : `默认叫法：${Object.keys(TYPE_LIBRARY[c.type] || {}).join("、")}`}；自己的叫法在登记的状态对照里写“${fm["状态"]}=未开始 / 进行中 / 已结束”）：${o.rel}`);
      if (fm["确认"] && !CONFIRM.includes(fm["确认"])) warnings.push(`确认只能是 ${CONFIRM.join("、")}：${o.rel}`);
      if (fm["隐私"] && !PRIVACY.includes(fm["隐私"])) warnings.push(`隐私只能是 ${PRIVACY.join("、")}：${o.rel}`);
    }
  }
  // 疑似密码、对外发布前不该出现的词：哪种结构都要查
  const { excluded } = resolveLayout(root);
  const tree = walk(root, root, { dirs: [], files: [], others: [], symlinks: [] }, (r) => excluded.some((x) => inFolder(r, x)));
  for (const f of tree.files) {
    const r = relOf(root, f);
    if (isSensitivePath(r)) continue;
    let text = "";
    try { text = read(f); } catch { continue; }
    if (text.split("\n").some(hasSecret)) errors.push(`疑似密码或密钥：${r}`);
    for (const word of forbid) if (word && text.includes(word)) errors.push(`出现了不该出现的词“${word}”：${r}`);
  }
  if (!agentsText) warnings.push("最外层没有 AGENTS.md：别的对话里的 AI 不知道各样东西在哪。说“检查一下我的知识库”可以补上");
  else if (!/<!--\s*知识库对照 开始/.test(agentsText)) warnings.push("AGENTS.md 里还没有“我的资料在哪”那一段：说“检查一下我的知识库”可以补上");
  warnings.push(...registeredEntryWarnings(agentsText));
  const result = { root, format: MAPPED_FORMAT, structure: "按登记", errors, warnings, stats: { files: tree.files.length, notes, growth_modules: [], types } };
  if (stage === "quick" && isNewSkeleton(root)) result.conclusion = conclude(root, m, types, tree.files.map((f) => relOf(root, f)), agentsText, errors);
  return result;
}

/**
 * 建库收尾的结论（--stage quick）：新骨架的两档。
 * 工作台能跑：关于我里有东西；档案写了类型画像和老板最关心；至少一个项目或客户。
 * 标准版：再加至少一个产品、一份方法或判断、采访记录里有原话、AGENTS.md 没有还没填的尖括号。
 */
function conclude(root, m, types, files, agentsText, errors) {
  const profile = resolveRegistration(root).text;
  const filled = (title) => { const sec = profile.split(/^## /m).find((x) => x.startsWith(title)); return Boolean(sec) && !/（(第 \d+ 题|读完资料)后填/.test(sec) && sec.split("\n").slice(1).some((l) => l.trim()); };
  const inDir = (dir) => files.filter((f) => f.startsWith(`${dir}/`) && !/(^|\/)README(-知识库)?\.md$/i.test(f));
  const about = m.positions.关于我.path;
  const need = [];
  if (handbookFormat(profile) ? !readHead(join(root, about, "关于我.md")).split("\n").some(l => l.trim() && !l.startsWith("#")) : !inDir(about).length && !(existsSync(join(root, about)) && statSync(join(root, about)).isFile())) need.push("“关于我”里还没有东西（基本情况）");
  if (!filled("类型画像")) need.push("AGENTS.md 里的登记中，“类型画像”还没写");
  if (!filled("老板最关心")) need.push("AGENTS.md 里的登记中，“老板最关心”还没写");
  if (!Object.values(types).some((n) => n > 0)) { const ts = m.classes.map((c) => c.type); need.push(`还没有一个${ts.length > 1 ? `${ts.slice(0, -1).join("、")}或${ts[ts.length - 1]}` : ts[0] || "项目或客户"}`); }
  const more = [];
  if (m.classes.some((c) => c.type === "产品") && !types.产品) more.push("至少 1 个产品");
  if (!inDir(handbookFormat(profile) ? "规范" : "05-方法与资料").length) more.push("至少 1 份方法或判断");
  if (![...inDir(`${m.positions.原件.path}/采访记录`), ...inDir(`${m.positions.原件.path}/梳理记录`)].some((f) => read(join(root, f)).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---\n/, "").split("\n").filter((l) => l.trim() && !l.startsWith(">") && !l.startsWith("#")).length > 0)) more.push("梳理或采访记录里还没有你的原话");
  if (/(?<!\]\()<(?![a-zA-Z/!])[^<>\n]{1,30}>/.test((agentsText || "").replace(/`[^`\n]*`/g, ""))) more.push("AGENTS.md 里还有没填的尖括号");
  if (errors.length) return `还没建好：有 ${errors.length} 处要先改。`;
  if (need.length) return `还没到“工作台能跑”，差：${need.join("；")}。`;
  if (more.length) return `工作台能跑，标准版还差：${more.join("；")}。`;
  return "标准版建好了。";
}
