// 库乱时的整理建议（2026-12-08 A梦 定）：升级检查平时只说和工作台有关的；库乱到下面的程度，第一屏结论后面加一段“整理建议”，
// 说清库现在什么样、按他实际在管的几类怎么聚合、哪些文件要拆。这里只读、只算；真正整理由 tidy.mjs 在老板确认后做。
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, dirname, posix } from "node:path";
import { listObjects, classPhases, statusOff, categoryOf, isSummaryName, NO_STATUS, LOG_KEY } from "./mapping.mjs";
import { ARCHIVE_DIR, SPLIT_DONE } from "./upgrade-items.mjs";

/** 触发整理建议的阈值（按 2026-12-08 实测调；改了同步 references/升级检查.md“库乱时加整理建议”） */
export const TIDY = {
  UNSURE_MIN: 20, // 拿不准超过这么多处
  UNSURE_RATIO: 0.5, // 或拿不准超过认出对象的一半……
  UNSURE_RATIO_FLOOR: 6, // ……且至少这么多处（小库别为两三处就喊乱）
  MULTI_MIN: 3, // 一份文件里写了这么多个对象，就该拆
  NO_STATUS_RATIO: 0.5, // 某一类一半以上没有状态……
  NO_STATUS_FLOOR: 3, // ……且这一类至少这么多个
  FILE_LIMIT: 3000, // 最多看这么多份文件，再多只看前面的
};

const SKIP = new Set(["工作台", "node_modules", ".git", ".obsidian", ".trash"]);
const SYSTEM = /^(?:readme(?:-知识库)?|index|索引|agents|claude|知识库档案|建库档案|动态|往来记录)\.md$/i;
const STATUS_LINE = /^\s*(?:[-*]\s+)?\**\s*(状态|阶段|进度)\s*\**\s*[:：]\s*\**\s*([^*\n]+?)\s*\**\s*$/;
const GENERIC_HEADING = /^(状态|阶段|进度|背景|现在|现状|当前情况|当前状态|下一步|待办|备注|说明|总结|小结|附录|参考|来源|往来记录|动态|目录|概览|总览)$/;
const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };
const base = (rel) => rel.split("/").pop();
const noExt = (rel) => rel.replace(/\.md$/i, "");

/** 文件像什么资料：纪要、研究稿、草稿，还是别的资料 */
export function docKind(name) {
  if (/纪要|会议|会谈|周会|例会|转写|逐字稿|通话|聊天记录/.test(name)) return "纪要";
  if (/研究|调研|分析|笔记|读书|思考|观察/.test(name)) return "研究稿";
  if (/草稿|初稿|想法|大纲|选题/.test(name)) return "草稿";
  return "资料";
}
/** 名字明摆着是纪要、研究稿、草稿的：就算被认成了对象，也多半是混进来的资料 */
const DOC_NAME = /纪要|会议|会谈|周会|例会|转写|逐字稿|研究|调研|笔记|读书|观察|草稿|初稿|想法|大纲|选题/;

/** 老板库里的 .md（跳过点开头、工作台、归档、登记为不读的位置） */
function allMarkdown(root, blocked) {
  const out = [];
  const isBlocked = (rel) => blocked.some((p) => p && (rel === p || rel.startsWith(`${p}/`)));
  const walk = (rel) => {
    if (out.length >= TIDY.FILE_LIMIT) return;
    let entries = [];
    try { entries = readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en-US")); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith(".") || SKIP.has(e.name) || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (isBlocked(r)) continue;
      if (e.isDirectory()) { if (!ARCHIVE_DIR.test(e.name)) walk(r); }
      else if (/\.md$/i.test(e.name) && out.length < TIDY.FILE_LIMIT) out.push(r);
    }
  };
  walk("");
  return out;
}

const cleanHeading = (t) => t.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (m, a, b) => b || a).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
  .replace(/\*\*/g, "").replace(/^(?:\d+[.、)）]|[一二三四五六七八九十]+[、.]|[-*])\s*/, "").replace(/\s*[（(][^（()）]*[）)]\s*$/, "").trim();
export const safeName = (name) => String(name).replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").trim().slice(0, 40);

/**
 * 一份文件里写了几个对象：同一级小标题（## 或 ###）下面各自有一行“状态 / 阶段 / 进度：值”的，每节算一个。
 * 返回 [{ name, heading, level, status, start, end }]（行号，end 不含）。两级都有时取多的那一级。
 */
export function objectSections(text) {
  const lines = String(text || "").replace(/^﻿/, "").replace(/\r\n/g, "\n").split("\n");
  const marks = [];
  let fence = false;
  lines.forEach((l, i) => {
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; return; }
    const m = !fence && l.match(/^(#{1,3})\s+(.+?)\s*#*\s*$/);
    if (m) marks.push({ level: m[1].length, heading: m[2], start: i });
  });
  const pick = (level) => {
    const out = [];
    marks.forEach((m, k) => {
      if (m.level !== level) return;
      const next = marks.slice(k + 1).find((x) => x.level <= level);
      const end = next ? next.start : lines.length;
      const statuses = [...new Set(lines.slice(m.start + 1, Math.min(end, m.start + 25)).map((l) => l.match(STATUS_LINE)?.[2]).filter(Boolean).map((v) => v.replace(/[。；;，,]$/, "").trim()))];
      const name = cleanHeading(m.heading);
      if (!statuses.length || !name || GENERIC_HEADING.test(name)) return;
      out.push({ name, heading: m.heading, level, status: statuses.length === 1 && statuses[0].length <= 12 ? statuses[0] : "", start: m.start, end });
    });
    return out;
  };
  const two = pick(2), three = pick(3);
  return three.length > two.length ? three : two;
}

/** 拆出来的对象像哪一类：看文件路径和小标题；拿不准当项目 */
function guessType(rel, heading, plan) {
  const text = `${rel} ${heading}`;
  if (/客户|商机|线索/.test(text) && plan.classes.some((c) => c.type === "客户")) return "客户";
  if (/客户|商机|线索/.test(text)) return "客户";
  if (/产品|商品/.test(text)) return "产品";
  return "项目";
}

/** 这一类一个对象一个文件夹时，新拆出的放哪 */
function targetFor(plan, type, name, srcRel, root) {
  const cls = plan.classes.find((c) => c.type === type && c.folder && c.folder !== "." && (c.count || c.state !== "没有"));
  const folder = cls ? cls.folder : (dirname(srcRel) === "." ? type : dirname(srcRel));
  const rel = posix.join(folder, safeName(name), "README.md");
  const single = posix.join(folder, `${safeName(name)}.md`);
  const existing = isFile(join(root, rel)) ? rel : isFile(join(root, single)) ? single : null;
  return { rel: existing || rel, exists: Boolean(existing) };
}

/** 数一数：认出几个、要分阶段的几个里有状态的几个、拿不准几处（和升级检查第一屏的数一致） */
export function summarize(plan) {
  const seen = plan.classes.filter((c) => !(c.state === "没有" && !c.count));
  let recognized = 0, phased = 0, withStatus = 0;
  const noStatus = [];
  const uncertain = new Set([...(plan.uncertain || []).map((u) => u.rel), ...seen.flatMap((c) => (c.others || []).map((o) => o.folder))]);
  for (const c of seen) {
    recognized += c.count || 0;
    for (const f of c.fills || []) if (!f.value || f.from === "拿不准") uncertain.add(f.rel);
    if (!classPhases(c) || !c.count) continue;
    const prefilled = (c.fills || []).filter((f) => f.value && f.from !== "拿不准" && f.from !== "开头字段").length;
    const missing = Math.max(0, (c.by?.[NO_STATUS] || 0) - prefilled);
    phased += c.count;
    withStatus += c.count - missing;
    if (c.count >= TIDY.NO_STATUS_FLOOR && missing / c.count > TIDY.NO_STATUS_RATIO) noStatus.push({ type: c.type, count: c.count, missing });
  }
  return { recognized, phased, withStatus, uncertain, noStatus };
}

/** 哪些文件链到了这份（搬了会断链）：普通链接按路径、带路径的双链按路径；只写名字的双链搬了也找得到 */
function linkersOf(texts, rel) {
  const plain = noExt(rel), file = base(rel), enc = encodeURI(file);
  return [...texts].filter(([r, t]) => r !== rel && (t.includes(`[[${plain}`) || t.includes(`](${enc})`) || t.includes(`](${file})`) || t.includes(`/${enc})`) || t.includes(`/${file})`) || t.includes(`/${file}>`))).map(([r]) => r);
}

/**
 * 只读分析：命中哪几条、库现在什么样、哪些地方混放、哪些文件要拆、各类怎么聚合。
 * 返回 { triggered, triggers, metrics, overview, mixed, multi, aggregate, roster }
 */
export function analyzeTidy(plan) {
  const root = plan.root;
  const metrics = summarize(plan);
  const pos = Object.fromEntries((plan.positions || []).map((p) => [p.key, p.path]));
  const blocked = [pos.原件, pos.报告, pos.收件箱, pos.助理, pos[LOG_KEY], ...(plan.exclude || [])].filter(Boolean);
  const files = allMarkdown(root, blocked);
  const objectsByClass = new Map();
  const objectRel = new Map();
  for (const c of plan.classes.filter((x) => x.count)) {
    const objs = listObjects(root, c, { logDir: pos[LOG_KEY] });
    objectsByClass.set(c.type, objs);
    for (const o of objs) objectRel.set(o.rel, { ...o, type: c.type, folderObject: /\/README\.md$/i.test(o.rel) });
  }
  const texts = new Map();
  const textOf = (rel) => { if (!texts.has(rel)) { try { texts.set(rel, readFileSync(join(root, rel), "utf8")); } catch { texts.set(rel, ""); } } return texts.get(rel); };
  // 一份写了好几个对象的
  const multi = [];
  for (const rel of files) {
    if (SYSTEM.test(base(rel)) && !objectRel.has(rel)) continue;
    if (SPLIT_DONE.test(textOf(rel))) continue; // 已经拆过了
    const secs = objectSections(textOf(rel));
    if (secs.length < TIDY.MULTI_MIN) continue;
    const owner = objectRel.get(rel);
    const objects = secs.map((s) => {
      const type = owner && owner.type !== "项目" ? owner.type : guessType(rel, s.heading, plan);
      return { ...s, type, target: targetFor(plan, type, s.name, rel, root) };
    });
    // 已经被认成一个对象的（一份写了 4 件事，却算成 1 件）：拆完它就不再算对象
    multi.push({ rel, objects, countedAs: owner?.type || null });
  }
  // 混放：放着认出的对象的文件夹里，还直接放了两份以上纪要、研究稿、草稿
  const mixed = [];
  const objectDirs = new Map();
  for (const [rel, o] of objectRel) {
    const dir = o.folderObject ? dirname(dirname(rel)) : dirname(rel);
    if (!objectDirs.has(dir)) objectDirs.set(dir, []);
    objectDirs.get(dir).push(o);
  }
  const multiRels = new Set(multi.map((m) => m.rel));
  let allTexts = null;
  const linkers = (rel) => linkersOf(allTexts ??= new Map(files.map((f) => [f, textOf(f)])), rel);
  for (const [dir, objs] of objectDirs) {
    const docLike = (o) => !o.folderObject && DOC_NAME.test(o.name) && o.status === NO_STATUS && !multiRels.has(o.rel);
    const real = objs.filter((o) => !docLike(o));
    const docs = [...files.filter((r) => dirname(r) === dir && !objectRel.has(r) && !SYSTEM.test(base(r)) && !isSummaryName(base(r)) && !multiRels.has(r)), ...objs.filter(docLike).map((o) => o.rel)];
    if (docs.length < 2 || !real.length) continue;
    mixed.push({ dir: dir === "." ? "" : dir, types: [...new Set(real.map((o) => o.type))], count: real.length, counted: objs.filter(docLike).map((o) => o.rel), docs: docs.sort().map((r) => {
      const name = noExt(base(r));
      const owner = real.find((o) => o.folderObject && o.name.length >= 2 && name.includes(o.name));
      const to = owner ? posix.join(dirname(owner.rel), "资料", base(r)) : posix.join(dir === "." ? "" : dir, "资料", base(r));
      return { rel: r, kind: docKind(name), to, linkers: linkers(r) };
    }) });
  }
  // 库现在什么样：每个顶层文件夹放了什么
  const tops = new Map();
  const bump = (rel, key, n = 1) => {
    const top = rel.includes("/") ? rel.split("/")[0] : "（最外层）";
    if (!tops.has(top)) tops.set(top, { top, files: 0, objects: {}, docs: {}, uncertain: 0 });
    const t = tops.get(top);
    if (key === "files") t.files += n; else if (key === "uncertain") t.uncertain += n; else if (key.startsWith("obj:")) t.objects[key.slice(4)] = (t.objects[key.slice(4)] || 0) + n; else t.docs[key] = (t.docs[key] || 0) + n;
  };
  for (const rel of files) {
    bump(rel, "files");
    const o = objectRel.get(rel);
    if (o) bump(rel, `obj:${o.type}`);
    else if (!SYSTEM.test(base(rel))) bump(rel, docKind(noExt(base(rel))));
  }
  for (const u of metrics.uncertain) bump(u, "uncertain");
  const overview = [...tops.values()].sort((a, b) => b.files - a.files);
  // 各类怎么聚合
  const aggregate = plan.classes.filter((c) => c.count).map((c) => {
    const objs = objectsByClass.get(c.type) || [];
    const singles = objs.filter((o) => !/\/README\.md$/i.test(o.rel));
    const ns = metrics.noStatus.find((x) => x.type === c.type);
    const category = categoryOf(c.type, c.names?.category);
    const asDocs = mixed.flatMap((m) => m.counted).filter((r) => objs.some((o) => o.rel === r));
    const split = multi.filter((m) => m.countedAs === c.type).map((m) => m.rel);
    const keep = singles.filter((o) => !asDocs.includes(o.rel) && !split.includes(o.rel));
    return { type: c.type, folder: c.folder, count: c.count, unit: UNIT[c.type] || (category === "人" ? "位" : "个"), people: category === "人", event: (category || "事") === "事" && !statusOff(c), recordOnly: statusOff(c), phases: classPhases(c), singles: keep.map((o) => o.rel), asDocs, split, missing: ns?.missing ?? 0, others: c.others || [], roster: c.roster || [] };
  });
  const roster = aggregate.flatMap((a) => a.roster.map((r) => ({ ...r, type: a.type, folder: a.folder })));
  // 命中哪几条
  const triggers = [];
  const u = metrics.uncertain.size;
  if (u > TIDY.UNSURE_MIN || (u >= TIDY.UNSURE_RATIO_FLOOR && metrics.recognized && u > metrics.recognized * TIDY.UNSURE_RATIO) || (u >= TIDY.UNSURE_RATIO_FLOOR && !metrics.recognized)) triggers.push(`拿不准的有 ${u} 处${metrics.recognized ? `，认出的对象才 ${metrics.recognized} 个` : ""}`);
  if (multi.length) triggers.push(`${multi.length} 份文件一份里写了 ${TIDY.MULTI_MIN} 个以上对象`);
  for (const x of metrics.noStatus) triggers.push(`${x.type}认出 ${x.count} 个，${x.missing} 个没有状态`);
  return { triggered: triggers.length > 0, triggers, metrics, overview, mixed, multi, aggregate, roster };
}

const UNIT = { 项目: "件", 客户: "家", 门店: "家" };
const short = (rel) => rel.length > 48 ? `…${rel.slice(-46)}` : rel;
const countText = (obj) => Object.entries(obj).map(([k, v]) => `${v} 份${k}`).join("、");

/** 第一屏结论后面那段“整理建议”：①你的库现在什么样 ②建议怎么聚合 ③哪些文件要拆；最后一行给下一步的话 */
export function tidyAdvice(a) {
  if (!a?.triggered) return [];
  const out = ["整理建议（你的库有点乱：" + a.triggers.join("；") + "。先整理再登记，工作台上认出的东西会多很多）：", ""];
  out.push("① 你的库现在什么样");
  for (const t of a.overview.slice(0, 8)) {
    const objs = Object.entries(t.objects).map(([k, v]) => `${v} 个${k}`).join("、");
    const docs = countText(t.docs);
    out.push(`- ${t.top}：${t.files} 份文件${objs ? `，认出 ${objs}` : "，没认出对象"}${docs ? `；其余是 ${docs}` : ""}${t.uncertain ? `；${t.uncertain} 处拿不准` : ""}`);
  }
  if (a.overview.length > 8) out.push(`- 另有 ${a.overview.length - 8} 个文件夹，文件少，没逐个列`);
  if (a.mixed.length) {
    out.push(`- 混放的有 ${a.mixed.length} 处：${a.mixed.slice(0, 3).map((m) => `${m.dir || "最外层"} 里 ${m.count} 个${m.types.join("、")}和 ${m.docs.length} 份${[...new Set(m.docs.map((d) => d.kind))].join("、")}放在一起（比如 ${m.docs.slice(0, 2).map((d) => short(d.rel)).join("、")}）`).join("；")}`);
  }
  out.push("", "② 建议怎么聚合（按你实际在管的几类；一个对象一个文件夹，主文件开头写状态）");
  for (const g of a.aggregate) {
    const real = g.count - g.asDocs.length - g.split.length;
    const parts = [`${g.type}（认出 ${g.count} ${g.unit}${real !== g.count ? `，其实是 ${real} ${g.unit}` : ""}）：都归到 ${g.folder === "." ? "现在各自的位置" : g.folder}`];
    if (g.asDocs.length) parts.push(`${g.asDocs.map((r) => noExt(base(r))).join("、")} 名字像纪要、研究稿、草稿，算成${g.type}不对，归进旁边的 资料/`);
    if (g.split.length) parts.push(`${g.split.map((r) => noExt(base(r))).join("、")} 一份里写了好几个，拆开（见③）`);
    if (g.recordOnly) parts.push("只记录和展示，不用状态，文件照原样放");
    if (g.event && g.singles.length) parts.push(`${g.singles.length} 个是单份文件，可以改成一${g.unit}一个文件夹（${short(g.singles[0])} → ${short(noExt(g.singles[0]))}/README.md），以后资料、产出都放进去`);
    if (g.people) parts.push(g.type === "客户" ? "一家一份" : "一人一份");
    if (g.missing) parts.push(`${g.missing} ${g.unit}还没写状态，整理时一起问你`);
    if (g.others.length) parts.push(`还散在 ${g.others.map((o) => o.folder).join("、")}，并到一处或原地多登记一处都行`);
    out.push(`- ${parts.join("；")}`);
  }
  const fresh = [...new Set(a.multi.flatMap((m) => m.objects.map((o) => o.type)).filter((t) => !a.aggregate.some((g) => g.type === t)))];
  for (const t of fresh) out.push(`- ${t}：现在没有单独的地方，拆出来的先放在原文件旁边，一个${t}一个文件夹`);
  for (const m of a.mixed.slice(0, 3)) out.push(`- ${m.dir || "最外层"} 里的 ${m.docs.length} 份纪要、研究稿、草稿归进旁边的 资料/（说的是哪件事，就放进那件事的 资料/）`);
  out.push("", "③ 哪些文件要拆（原文件保留，末尾加一行指向拆出的几份）");
  if (!a.multi.length && !a.roster.length) out.push("- 没有要拆的");
  for (const m of a.multi.slice(0, 10)) {
    out.push(`- ${m.rel}${m.countedAs ? `（现在被算成 1 个${m.countedAs}）` : ""} → 拆成 ${m.objects.length} 个：${m.objects.map((o) => o.target.exists ? `${o.name} 已有 ${o.target.rel}${o.status ? `，把“${o.status}”补到它开头` : "，不另拆"}` : `${o.name}${o.status ? `（${o.status}）` : ""} → ${o.target.rel}`).join("；")}`);
  }
  if (a.multi.length > 10) out.push(`- 另有 ${a.multi.length - 10} 份，整理方案里逐份列`);
  if (a.roster.length) out.push(`- ${a.roster[0].from} 名录里的 ${a.roster.length} 位（${a.roster.map((r) => r.name).join("、")}）→ 各拆一份放 ${a.roster[0].folder}/<名字>.md，只写名录里有的几项`);
  out.push("", "想先整理，就说：“帮我出一份整理方案”。我先列完整清单（搬哪些、拆哪些、补哪些状态），你逐类点头才动；默认在你原来的文件夹里整理、写前备份，也可以复制一份出来整理。", "");
  return out;
}
