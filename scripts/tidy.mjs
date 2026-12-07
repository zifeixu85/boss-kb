#!/usr/bin/env node
// 老板知识库：整理（2026-12-08 A梦 定）。升级检查发现库乱、老板说“帮我出一份整理方案”以后用。
// 先出完整清单（拆哪些、搬哪些、补哪些状态），老板逐类点头才动；首选在原文件夹里整理（写前备份），
// 次选复制一份出来整理（--copy-to）。拆出来的每份写明来源，原文件保留、末尾加一行指向；做完再跑一次升级检查给前后对比。
//
// 用法：
//   node tidy.mjs "<知识库>"                                  只读：出整理方案
//   node tidy.mjs "<知识库>" --json-out "<方案.json>"          方案存成文件（UTF-8），改好用 --plan 带回
//   node tidy.mjs "<知识库>" --plan "<方案.json>"              按改过的方案再出一遍（还是只读）
//   node tidy.mjs "<知识库>" [--plan …] --write --accept "拆-项目,归资料-项目" [--set "春季训练营=进行中"] [--backup-root …]
//   node tidy.mjs "<知识库>" [--plan …] --copy-to "<新文件夹>" --write --accept all   复制一份出来整理，原文件夹不动
// 退出码：0 正常，1 参数或方案不对，2 文件夹不存在。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, copyFileSync, cpSync, unlinkSync, writeFileSync, statSync } from "node:fs";
import { join, dirname, resolve, posix } from "node:path";
import { scan, finalize, insertStatus, yamlScalar } from "./upgrade.mjs";
import { analyzeTidy, summarize, safeName } from "./upgrade-tidy.mjs";
import { head, safeRel, cleanPath, DEFAULT_STATUS_FIELD, looksLikeContactNumber, fieldsFor } from "./mapping.mjs";
import { writeTextAtomic, realInside, today, stamp, locations, normalizeInputPath, isMainModule } from "./access-lib.mjs";

const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const noExt = (rel) => rel.replace(/\.md$/i, "");
const wiki = (rel, name) => `[[${noExt(rel)}|${name}]]`;
/** 名录的列名对到联系人认得的字段；号码本身不写（联系方式只写在哪） */
const COLUMN_FIELD = [[/在哪家|所在|公司|单位/, "所在"], [/管什么|负责/, "管什么"], [/角色|职位|岗位/, "角色"], [/^分组$/, "分组"], [/联系方式|怎么联系/, "联系方式"]];

/** 整理方案：一条一条动作，每条带 id（按类点头用）。只读 */
export function buildTidyPlan(rootIn) {
  const root = resolve(rootIn);
  const plan = finalize(scan(root));
  const a = plan.tidy || analyzeTidy(plan);
  const actions = [];
  for (const m of a.multi) for (const o of m.objects) {
    const cls = plan.classes.find((c) => c.type === o.type);
    if (o.target.exists) {
      const fm = head(readFileSync(join(root, o.target.rel), "utf8")) || {};
      const field = cls?.statusField || DEFAULT_STATUS_FIELD;
      if (o.status && !fm[field]) actions.push({ id: `拆-${o.type}`, kind: "并入", type: o.type, name: o.name, from: m.rel, to: o.target.rel, status: o.status, field, say: `${o.name}：已有 ${o.target.rel}，把 ${m.rel} 里写的“${o.status}”补到它开头` });
      continue;
    }
    actions.push({ id: `拆-${o.type}`, kind: "拆", type: o.type, name: o.name, from: m.rel, to: o.target.rel, status: o.status, lines: [o.start, o.end], say: `${o.name}：从 ${m.rel} 拆出来，放 ${o.target.rel}${o.status ? `，状态“${o.status}”` : "，状态等你说"}` });
  }
  for (const r of a.roster) {
    const to = posix.join(r.folder, `${safeName(r.name)}.md`);
    if (existsSync(join(root, to))) continue;
    const fields = {};
    if (r.group) fields.分组 = r.group;
    for (const [h, v] of Object.entries(r.columns || {})) {
      const f = COLUMN_FIELD.find(([re]) => re.test(h))?.[1];
      if (f && !fields[f] && !(f === "联系方式" && looksLikeContactNumber(v))) fields[f] = v;
    }
    actions.push({ id: `拆-${r.type}`, kind: "拆名录", type: r.type, name: r.name, from: r.from, to, fields, say: `${r.name}：从 ${r.from} 的名录拆出一份 ${to}，只写名录里有的：${Object.entries(fields).map(([k, v]) => `${k} ${v}`).join("、") || "名字"}` });
  }
  for (const m of a.mixed) for (const d of m.docs) {
    const type = m.types[0];
    actions.push({ id: `归资料-${type}`, kind: "搬", type, from: d.rel, to: d.to, blocked: d.linkers.length ? `有 ${d.linkers.length} 份文件链到它（${d.linkers.slice(0, 2).join("、")}），搬了会断链，先不搬` : "", say: `${d.rel}（${d.kind}）→ ${d.to}` });
  }
  for (const g of a.aggregate.filter((x) => x.event)) for (const rel of g.singles) {
    const to = `${noExt(rel)}/README.md`;
    if (existsSync(join(root, to))) continue;
    const name = noExt(rel).split("/").pop();
    const linked = readAllMd(root).filter(([r, t]) => r !== rel && (t.includes(`[[${name}]]`) || t.includes(`[[${name}|`) || t.includes(`[[${noExt(rel)}`) || t.includes(`(${encodeURI(rel.split("/").pop())})`) || t.includes(`/${rel.split("/").pop()})`))).map(([r]) => r);
    const field = plan.classes.find((c) => c.type === g.type)?.statusField || DEFAULT_STATUS_FIELD;
    actions.push({ id: `成文件夹-${g.type}`, kind: "成文件夹", type: g.type, name, field, from: rel, to, blocked: linked.length ? `有 ${linked.length} 份文件链到它（${linked.slice(0, 2).join("、")}），改了会断链，先不改` : "", say: `${rel} → ${to}` });
  }
  // 补哪些状态：拆出来没写状态的，加上原来就没状态的（整理完由升级检查一起补）
  const statuses = [
    ...actions.filter((x) => x.kind === "拆" && !x.status).map((x) => ({ type: x.type, name: x.name, rel: x.to, when: "拆的时候写" })),
    ...plan.classes.flatMap((c) => (c.fills || []).filter((f) => (!f.value || f.from === "拿不准") && !actions.some((x) => x.from === f.rel && ["搬", "拆"].includes(x.kind))).map((f) => ({ type: c.type, name: f.name, rel: f.rel, when: "整理完检查时补" }))),
  ];
  const m = summarize(plan);
  return { 说明: "整理方案。可以删掉不做的动作、改 to（放哪）；kind、from 不用改。", root, triggers: a.triggers, actions, statuses, before: { recognized: m.recognized, phased: m.phased, withStatus: m.withStatus, uncertain: m.uncertain.size } };
}

let mdCache = null;
function readAllMd(root) {
  if (mdCache?.root === root) return mdCache.list;
  const list = [];
  const walk = (rel) => {
    let es = [];
    try { es = readdirSync(join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of es) {
      if (e.name.startsWith(".") || ["工作台", "node_modules"].includes(e.name) || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(r); else if (/\.md$/i.test(e.name) && list.length < 3000) { try { list.push([r, readFileSync(join(root, r), "utf8")]); } catch { /* 读不了就不算 */ } }
    }
  };
  walk("");
  mdCache = { root, list };
  return list;
}

const ACCEPTS = (accept, id) => accept.has(id) || (accept.has("all") && !id.startsWith("成文件夹-"));

/** 给老板看的整理方案（人话）：按类分组，先结论再逐条 */
export function tidyReport(tp) {
  const groups = new Map();
  for (const x of tp.actions) { if (!groups.has(x.id)) groups.set(x.id, []); groups.get(x.id).push(x); }
  const ready = tp.actions.filter((x) => !x.blocked);
  const out = [
    `结论：整理方案一共 ${ready.length} 处改动，分 ${groups.size} 类，你逐类点头我才动。${tp.statuses.length ? `另有 ${tp.statuses.length} 个没写状态，要你说各算什么。` : ""}`,
    `为什么要整理：${tp.triggers.join("；") || "你说要整理"}。`,
    "默认在你原来的文件夹里整理：动之前把要改、要搬的原文件都备份，备份放哪做完告诉你。不放心或改动大，也可以复制一份出来整理，原文件夹一个字不动（说“复制一份再整理”）。",
    "",
    "要你定的：",
  ];
  let n = 0;
  for (const [id, xs] of groups) {
    const blocked = xs.filter((x) => x.blocked);
    const what = { 拆: "拆开", 并入: "拆开", 拆名录: "拆开", 搬: "归进资料", 成文件夹: "改成一个一个文件夹" }[xs[0].kind];
    out.push(`${++n}. ${xs[0].type}·${what}（${xs.length - blocked.length} 处${blocked.length ? `，另 ${blocked.length} 处先不动` : ""}）：同意就说“${id}”。`);
    for (const x of xs) out.push(`   - ${x.say}${x.blocked ? `（${x.blocked}）` : ""}`);
  }
  if (tp.statuses.length) {
    out.push(`${++n}. 这几个没写状态，各算未开始、进行中还是已结束（没回的先不写，不填“待补”）：`);
    for (const s of tp.statuses) out.push(`   - ${s.type} ${s.name}（${s.rel}，${s.when}）`);
  }
  out.push("", `拆出来的每份开头写明来源（从哪份拆的），原文件保留，末尾加一行指向拆出的几份，开头标成“资料”（以后不再把它算成一件事）。做完我再检查一次，给你看前后对比（认出几个、有状态几个、还剩几处拿不准：现在是 ${tp.before.recognized} 个、${tp.before.withStatus}/${tp.before.phased} 有状态、${tp.before.uncertain} 处拿不准）。`);
  out.push("", `下一步你说：“${[...groups.keys()].filter((id) => !id.startsWith("成文件夹-")).join("、") || "都按你说的办"}都可以”（全部同意说“都按你说的办”，不含改成一个一个文件夹，那个要单独点名）。`);
  out.push("", `（给 AI：同意的类用 --accept "${[...groups.keys()].join(",")}"，all 不含 成文件夹-*；状态用 --set "名称=阶段"；复制一份整理加 --copy-to "<新文件夹>"。）`);
  return out.join("\n") + "\n";
}

function checkPlan(root, tp) {
  if (!Array.isArray(tp.actions)) throw new Error("方案里少了 actions。");
  for (const x of tp.actions) {
    for (const p of [x.from, x.to]) if (!p || !safeRel(cleanPath(p)) || /[|\r\n]/.test(p) || !realInside(root, join(root, p))) throw new Error(`方案里的路径要写知识库里面的（现在是 ${p}）。这次不做：改好方案再来。`);
    if (!["拆", "并入", "拆名录", "搬", "成文件夹"].includes(x.kind)) throw new Error(`方案里有不认识的动作：${x.kind}`);
    if (!isFile(join(root, x.from))) throw new Error(`${x.from} 不在了，重新出一遍方案。`);
  }
}

/** 新拆出的对象文件：开头写类型、名称、状态（读得出才写）、更新、确认、隐私、来源；正文照原样搬那一节 */
function splitText(x, srcText, sets) {
  const lines = srcText.replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  const body = lines.slice(x.lines[0] + 1, x.lines[1]).join("\n").replace(/^\n+|\n+$/g, "");
  const status = sets[x.name] || x.status;
  const privacy = head(srcText)?.隐私 || "内部";
  return ["---", `类型: ${x.type}`, `名称: ${yamlScalar(x.name)}`, ...(status ? [`状态: ${yamlScalar(status)}`] : []), `更新: ${today()}`, "确认: 待确认", `隐私: ${privacy}`, "来源:", `  - "[[${noExt(x.from)}]]"`, "---", `# ${x.name}`, "", `> 从 [[${noExt(x.from)}]] 拆出来（${today()}），原文照搬。`, "", body, ""].join("\n");
}
function rosterText(x) {
  const known = new Set(fieldsFor(x.type).known);
  const fields = Object.entries(x.fields || {}).filter(([k]) => known.has(k));
  return ["---", `类型: ${x.type}`, `名称: ${yamlScalar(x.name)}`, ...fields.map(([k, v]) => `${k}: ${yamlScalar(v)}`), `更新: ${today()}`, "确认: 待确认", "隐私: 私密", "来源:", `  - "[[${noExt(x.from)}]]"`, "---", `# ${x.name}`, "", ...fields.map(([k, v]) => `- ${k}：${v}`), "", `> 从 [[${noExt(x.from)}]] 的名录拆出来（${today()}），只写了名录里有的几项。`, ""].join("\n");
}
/** 拆完的原文件开头标成“类型: 资料”：升级检查和工作台都不再把它当一个对象（原来写的类型换掉，正文不动） */
export function markAsMaterial(text) {
  const t = text.replace(/^\uFEFF/, "");
  const lines = t.split(/\r?\n/);
  const close = lines[0] === "---" ? lines.findIndex((l, i) => i > 0 && l === "---") : -1;
  const at = close > 0 ? lines.findIndex((l, i) => i > 0 && i < close && /^类型:/.test(l)) : -1;
  if (at < 0) return insertStatus(text, "类型", "资料");
  lines[at] = "类型: 资料";
  return (text.startsWith("\uFEFF") ? "\uFEFF" : "") + lines.join(t.includes("\r\n") ? "\r\n" : "\n");
}
const pointer = (items) => `\n> 已拆出（${today()}）：${items.map((x) => wiki(x.to, x.name)).join("、")}。这里的原文保留，以拆出的那几份为准。\n`;

/** 照方案动手：accept 是点了头的几类；dest 给了就复制一份到那里再整理（原文件夹不动） */
export function applyTidy(tp, { accept = new Set(), sets = {}, backupRoot = locations().backupRoot, dest = null } = {}) {
  let root = resolve(tp.root);
  checkPlan(root, tp);
  if (dest) {
    const to = resolve(dest);
    if (existsSync(to) && readdirSync(to).length) throw new Error(`${to} 不是空文件夹，换一个新的位置。`);
    cpSync(root, to, { recursive: true, filter: (src) => !/[\\/](工作台|node_modules)$/.test(src) });
    root = to;
  }
  const chosen = tp.actions.filter((x) => !x.blocked && ACCEPTS(accept, x.id));
  const writes = new Map(); // 相对路径 → 新内容
  const removes = [];
  const read = (rel) => (writes.has(rel) ? writes.get(rel) : readFileSync(join(root, rel), "utf8"));
  const pointers = new Map();
  for (const x of chosen) {
    if (x.kind === "拆" || x.kind === "拆名录") {
      if (existsSync(join(root, x.to)) || writes.has(x.to)) continue;
      writes.set(x.to, x.kind === "拆" ? splitText(x, readFileSync(join(root, x.from), "utf8"), sets) : rosterText(x));
      if (!pointers.has(x.from)) pointers.set(x.from, []);
      pointers.get(x.from).push(x);
    } else if (x.kind === "并入") {
      const text = read(x.to);
      if ((head(text) || {})[x.field]) continue;
      writes.set(x.to, insertStatus(text, x.field, sets[x.name] || x.status));
    } else {
      if (existsSync(join(root, x.to))) throw new Error(`${x.to} 已经有了，不覆盖。改一下方案里这一条的 to。`);
      let text = readFileSync(join(root, x.from), "utf8");
      // 改成文件夹的对象：老板顺口说了状态、开头又没写的，一并补上
      if (x.kind === "成文件夹" && sets[x.name] && !(head(text) || {})[x.field]) text = insertStatus(text, x.field, sets[x.name]);
      writes.set(x.to, text);
      removes.push(x.from);
    }
  }
  // 名录（README 里的表）拆出几位联系人，README 照旧是目录页，只加指向；一份写了好几件事的，拆完标成资料
  for (const [from, items] of pointers) {
    const text = read(from).replace(/\s*$/, "\n") + pointer(items);
    writes.set(from, items.some((x) => x.kind === "拆") ? markAsMaterial(text) : text);
  }
  // 先备份要改、要搬的原文件（复制出来整理的，原文件夹本来就不动，不另备份）
  const olds = [...new Set([...writes.keys(), ...removes])].filter((rel) => isFile(join(root, rel)));
  let backupDir = null;
  if (olds.length && !dest) {
    mkdirSync(backupRoot, { recursive: true });
    backupDir = mkdtempSync(join(backupRoot, `${stamp()}-整理-`));
    for (const rel of olds) { mkdirSync(dirname(join(backupDir, rel)), { recursive: true }); copyFileSync(join(root, rel), join(backupDir, rel)); }
    writeFileSync(join(backupDir, "说明.txt"), `这是老板知识库整理在 ${stamp()} 改动之前留的备份，知识库：${root}\n要恢复哪份，把这里的同名文件复制回原来的位置；新拆出来的文件删掉即可。\n备份了这几份：\n${olds.map((r) => `- ${r}`).join("\n")}\n`, "utf8");
  }
  for (const [rel, text] of writes) { mkdirSync(dirname(join(root, rel)), { recursive: true }); writeTextAtomic(join(root, rel), text); }
  for (const rel of removes) unlinkSync(join(root, rel));
  mdCache = null;
  const after = summarize(finalize(scan(root)));
  return { root, done: chosen.length, writes: [...writes.keys()], removes, backupDir, after: { recognized: after.recognized, phased: after.phased, withStatus: after.withStatus, uncertain: after.uncertain.size } };
}

export function compareText(before, after) {
  return `前后对比：认出 ${before.recognized} → ${after.recognized} 个；有状态 ${before.withStatus}/${before.phased} → ${after.withStatus}/${after.phased}；拿不准 ${before.uncertain} → ${after.uncertain} 处。`;
}

const USAGE = `用法：node tidy.mjs "<知识库>" [--json-out "<方案.json>"] [--plan "<方案.json>"] [--write --accept 拆-项目,归资料-项目|all] [--set "名称=阶段"] [--copy-to "<新文件夹>"] [--backup-root "<备份文件夹>"]
  不带 --write 只读：出整理方案。--write 老板逐类点头以后才带；all 不含“成文件夹-*”，那个要单独点名。
  --copy-to 复制一份到新文件夹再整理，原文件夹不动；不带就在原文件夹整理，写前备份到用户文件夹/.boss-kb/备份。`;

export function main(argv) {
  const o = { kb: null, accept: new Set(), sets: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--write") o.write = true;
    else if (a === "--json-out") o.jsonOut = normalizeInputPath(argv[++i] || "");
    else if (a === "--plan") o.plan = normalizeInputPath(argv[++i] || "");
    else if (a === "--copy-to") o.copyTo = normalizeInputPath(argv[++i] || "");
    else if (a === "--backup-root") o.backupRoot = normalizeInputPath(argv[++i] || "");
    else if (a === "--accept") for (const x of String(argv[++i] || "").split(/[,，]/)) { if (x.trim()) o.accept.add(x.trim()); }
    else if (a === "--set") for (const x of String(argv[++i] || "").split(/[,，;；]/)) { const at = x.search(/[=＝]/); if (at > 0) o.sets[x.slice(0, at).trim()] = x.slice(at + 1).trim(); }
    else if (a === "-h" || a === "--help") { console.log(USAGE); return 0; }
    else if (!a.startsWith("--") && !o.kb) o.kb = a;
    else throw new Error(`看不懂这个参数：${a}\n\n${USAGE}`);
  }
  if (!o.kb) { console.log(USAGE); return 1; }
  const root = normalizeInputPath(o.kb);
  if (!isDir(root)) { console.log(`找不到这个文件夹：${root}`); return 2; }
  const tp = o.plan ? { ...JSON.parse(readFileSync(o.plan, "utf8")), root } : buildTidyPlan(root);
  if (o.jsonOut && !o.write) { writeTextAtomic(o.jsonOut, JSON.stringify(tp, null, 2) + "\n"); console.log(`方案已写到：${o.jsonOut}（UTF-8）。改好以后用 --plan "${o.jsonOut}" 带回来。`); return 0; }
  if (!o.write) { console.log(tidyReport(tp)); return 0; }
  if (!o.accept.size) throw new Error("没点名同意哪几类：用 --accept 带上老板点了头的几类（或 all）。");
  const known = new Set(tp.actions.map((x) => x.id));
  const unknown = [...o.accept].filter((x) => x !== "all" && !known.has(x));
  if (unknown.length) throw new Error(`这几类不在方案里：${unknown.join("、")}（方案里有：${[...known].join("、") || "没有"}）`);
  const r = applyTidy(tp, { accept: o.accept, sets: o.sets, backupRoot: o.backupRoot || locations().backupRoot, dest: o.copyTo });
  console.log([
    `结论：整理好了，动了 ${r.done} 处${o.copyTo ? `，是在复制出来的 ${r.root} 里整理的，原文件夹一个字没动` : ""}。`,
    compareText(tp.before, r.after),
    ...(r.backupDir ? [`改之前的原文件都备份了，在：${r.backupDir}（要恢复哪份，把它复制回原来的位置）`] : []),
    "",
    `下一步你说：“检查一下我的知识库”——我按整理后的样子重新登记${o.copyTo ? `（知识库换成 ${r.root}）` : ""}，没状态的那几个一起补。`,
    "",
    "—— 明细 ——",
    ...r.writes.map((p) => `- 写了 ${p}`), ...r.removes.map((p) => `- 搬走了 ${p}（新位置见上）`),
  ].join("\n"));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.log(e.message); process.exitCode = 1; }
}
