// 体检：按登记读的知识库（老板自己的结构，或约定的新结构；根目录有登记过的 知识库档案.md，AGENTS.md 没有“老板知识库 v2”标记）。
// 只查登记本身对不对、对不对得上磁盘；按对照表读进来的原有文件不提示“写法要改”（约定 9.4）。只有用默认写法的那几类才查文件开头。只读。
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { readMapping, listObjects, head, readHead, TYPE_LIBRARY, LOG_KEY, POSITION_KEYS, NO_STATUS, UNSORTED } from "./mapping.mjs";
import { walk, hasSecret } from "./check-rules.mjs";
import { resolveLayout, rel as relOf, read, inFolder, isSensitivePath } from "./lib.mjs";

export const MAPPED_FORMAT = "按登记读";
const REQUIRED = ["类型", "名称", "状态", "更新", "确认", "隐私", "来源"];
const CONFIRM = ["已确认", "待确认", "已过期"];
const PRIVACY = ["私密", "内部", "可公开"];
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** 这个文件夹该不该按登记来体检：有登记过的档案，而且不是本 Skill 建的 v2 结构 */
export function isMappedKb(root, agentsText, markRe) {
  if (markRe.test(agentsText || "")) return false;
  try { const m = readMapping(root); return Boolean(m.listed && !m.old); } catch { return false; }
}

export function checkMapped(root, agentsText, { forbid = [] } = {}) {
  const errors = [];
  const warnings = [];
  const m = readMapping(root);
  errors.push(...m.problems.map((p) => `登记有问题：${p}`));
  for (const key of POSITION_KEYS) {
    const p = m.positions[key];
    if (p.from !== "登记" || key === LOG_KEY) continue;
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
    if (!objects.length) warnings.push(`${c.type}（${c.folder}）里按登记的认法一个也没找到：文件放法变了就重新检查一次`);
    const unsorted = [...new Set(objects.filter((o) => o.status === UNSORTED).map((o) => o.raw))];
    if (unsorted.length) warnings.push(`${c.type}有 ${objects.filter((o) => o.status === UNSORTED).length} 个的状态对不上（${unsorted.join("、")}），工作台上归在“未归类”：在登记的状态对照里补上它算哪一种`);
    const none = objects.filter((o) => o.status === NO_STATUS).length;
    if (none) warnings.push(`${c.type}有 ${none} 个没写状态，工作台上显示“没标”`);
    if (c.custom) continue; // 老板自己的写法：不查文件开头
    for (const o of objects) {
      const fm = head(readHead(join(root, o.rel)));
      // 开头没写“类型”的，是老板原有的文件（只是刚好放在默认位置）：不提示写法要改
      if (!fm || fm["类型"] === undefined) continue;
      const missing = REQUIRED.filter((k) => fm[k] === undefined || fm[k] === "");
      if (missing.length) warnings.push(`开头缺 ${missing.join("、")}：${o.rel}`);
      if (typeof fm["状态"] === "string" && fm["状态"] && !TYPE_LIBRARY[c.type].includes(fm["状态"]) && !c.statusMap[fm["状态"]]) warnings.push(`状态“${fm["状态"]}”不是${c.type}的状态（${TYPE_LIBRARY[c.type].join("、")}）：${o.rel}`);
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
  return { root, format: MAPPED_FORMAT, structure: "按登记", errors, warnings, stats: { files: tree.files.length, notes, growth_modules: [], types } };
}
