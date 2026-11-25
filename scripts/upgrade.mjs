#!/usr/bin/env node
// 老板知识库：升级检查（约定“骨架与对象格式”9.6）。读已有的知识库，对出和工作台要的结构的差异，
// 登记对照表、补老板同意的那几项、在 AGENTS.md 里加一段。不搬、不改名；默认只读，带 --write 才写。
// 只看目录和每类几份文件的开头，不通读。读对照表用 mapping.mjs；先看目录请老板划范围、读正文出“我看到的你”是梳理（references/梳理已有资料.md），不在这里。
//
// 用法：
//   node upgrade.mjs "<知识库>"                         只读：出差异清单（三种）和草案
//   node upgrade.mjs "<知识库>" --json                  草案写成 JSON（给 AI 改：位置、每类怎么认、状态对照、叫法）
//   node upgrade.mjs "<知识库>" --plan "<草案.json>"    按改过的草案再出一遍清单（还是只读），要写的全文都打出来
//   node upgrade.mjs "<知识库>" [--plan …] --write [--accept 建-收件箱,补状态-项目] [--no-map]
//       老板确认后才带 --write：写对照表；AGENTS.md 加一段（--no-map 不加）；--accept 里点名的补和建才做（all 是全部）
// 退出码：0 正常，1 参数或草案不对，2 文件夹不存在。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, lstatSync, writeFileSync, copyFileSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import {
  TYPE_LIBRARY, ROOT_PROFILE, LOG_KEY, POSITION_KEYS, POSITION_HEAD, FOCUS_HEAD, NAMES_HEAD, SECTION_KEYS, FIELD_KEYS,
  STRIP_DATE_KEY, WRITABLE_KEY, DATED_HEADINGS, DEFAULT_STATUS_FIELD, NO_STATUS, UNSORTED, PHASES, hasPhases, defaultLabels, toPhase,
  readMapping, listObjects, matchFiles, isSummaryName, head, readHead, sections, formatStatusMap, cleanPath, writable, safeRel, OLD_PROFILE, OLD_CLASS,
} from "./mapping.mjs";
import { resolveLayout, locations, normalizeInputPath, isMainModule, stamp, today, writeTextAtomic, realInside, readRuleText } from "./access-lib.mjs";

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

/** 文件夹名像哪一样东西 */
const POS_HINT = {
  关于我: /关于我|自我说明|自我介绍|个人档案|说明书|我是谁|about[-_ ]?me|^me$/i,
  收件箱: /收件箱|inbox|待整理|待处理|临时|草稿/i,
  原件: /原始材料|原件|原始|附件|^raw$|attachments?/i,
  报告: /日志与报告|报告|周报|复盘|reports?|journal/i,
};
const ASSISTANT_HINT = /^(助理|assistants?|agents|角色)$/i;
const USER_PAGE = [/^user\.md$/i, /^基本情况\.md$/, /我是谁|关于我|自我说明|自我介绍/];
const CLASS_HINT = {
  项目: /项目|正在做|在做的事|进行中的事|projects?/i,
  客户: /客户|商机|线索|clients?|customers?|crm/i,
  产品: /产品|products?/i,
  案例: /案例|cases?/i,
  作品: /作品|已发布|posts?/i,
};
/** 位置没有时，说清它是做什么用的。助理、你是谁这一页不在这里：那两样归助理和工作台那边管，知识库这边不问、不建，已经有的才登记 */
const POS_PAGE = {
  关于我: "让 AI 了解你是谁、怎么跟你说话的地方",
  报告: "工作台的报告页（日报、周报）",
  收件箱: "工作台驾驶舱里“要你确认的资料”，也是拿不准放哪的东西先放的地方",
  原件: "核对原话和数字时用的原件",
};
/** 知识库这边不管的位置：没有就不提 */
const NOT_OURS = new Set(["助理", "你是谁这一页"]);
const CLASS_NEW_FOLDER = { 项目: "02-项目", 客户: "10-客户" };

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
/** 老板定过的几种说法，先认（2026-11-26：“报了价没回”算未开始） */
const DECIDED = [[/报了?价|报过价|发了?方案|等.*回(复|话)?$/, "未开始"]];
const guessPhase = (value) => DECIDED.find(([re]) => re.test(value))?.[1] || (UNSURE.test(value) && !SURE.has(value) ? null : PHASE_SYNONYM.find(([re]) => re.test(value))?.[1] || null);
const STATUS_KEYS = ["状态", "status", "阶段", "opportunity_stage", "stage"];
const FIELD_SYNONYM = {
  更新: /^(更新|last_reviewed|last_updated|updated(_at)?|modified|date[-_ ]?modified|修改日期|更新日期)$/i,
  隐私: /^(隐私|sensitivity|privacy|密级)$/i,
  工作文件夹: /^(工作文件夹|external_folder_path|repo_url|repo_path|folder_path|local_path|code_path)$/i,
  确认: /^(确认|confirmed|verified)$/i,
  来源: /^(来源|sources?)$/i,
};
const SECTION_SYNONYM = {
  现在: /^(现在|当前状态|现状|当前进展|当前情况|当前判断与下一步|状态)/,
  下一步: /^(下一步|待办|todo|next)/i,
  往来记录: /^(往来记录|关键进展|过程日志|跟进记录|沟通记录|进展记录|时间线|日志)/,
  来源: /^(来源|参考|证据)/,
};
const DATED = /^\d{4}[-./年]\d{1,2}/;

/** 列出知识库里的文件夹（到第 depth 层）：相对路径、层数。跳过点开头的、工作台、老板登记“不读”的 */
function listDirs(root, depth, noRead) {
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
  walk("", 1);
  return out;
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
  for (const f of files) {
    const parts = f.split("/");
    if (parts.length < 2) continue;
    const key = `${parts.length}|${parts[parts.length - 1]}`;
    groups.set(key, (groups.get(key) || 0) + 1);
  }
  let best = null;
  for (const [key, n] of groups) {
    const [depth, name] = [Number(key.split("|")[0]), key.slice(key.indexOf("|") + 1)];
    if (/^readme-知识库\.md$/i.test(name) || (/^(index|索引)\.md$/i.test(name))) continue;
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
    if (prefix && n >= 2 && n >= direct.length * 0.6) return { patterns: [`${prefix}*.md`], nameFrom: `文件名去掉“${prefix}”`, hintText: prefix };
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
    if (!hasPhases(type) || TYPE_LIBRARY[type][v]) continue; // 默认叫法本来就认得
    const phase = guessPhase(v);
    if (phase) statusMap[v] = phase; else unmapped.push(v);
  }
  const names = { sections: {}, fields: {}, stripDate: false, writable: false };
  for (const key of SECTION_KEYS) { const h = top(headingCount[key]); if (h) names.sections[key] = h; }
  if (!names.sections.往来记录 && dated && dated >= Math.ceil(sample.length / 2)) names.sections.往来记录 = DATED_HEADINGS;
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
  for (const d of dirs.filter((x) => x.level <= 2 && CLASS_HINT[type].test(base(x.rel)))) {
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
  const seen = detectNames(root, type, main.objects);
  const names = seen.names;
  if (main.lay.nameFrom.includes("上一级") && main.objects.filter((o) => /^\d{4}-?\d{2}-?\d{2}/.test(o.rel.split("/").slice(-2)[0])).length >= main.objects.length / 2) names.stripDate = true;
  return {
    type, folder: main.folder, confirm: "待确认", patterns: main.lay.patterns, nameFrom: main.lay.nameFrom,
    statusField: seen.statusField || DEFAULT_STATUS_FIELD, statusMap: seen.statusMap, names,
    state: "叫法不一样", unmapped: seen.unmapped, noStatus: !seen.statusField, sampled: seen.sampled,
    others: cands.slice(1).map((c) => ({ folder: c.folder, count: c.objects.length, latest: day(c.latest) })),
  };
}

/** 一样东西是不是用了默认写法（不用往对照表后四列里写） */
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
  const exists = (p) => existsSync(join(root, p));
  const kind = mapping.old ? "旧结构" : mapping.profile ? "已有登记" : "自己的结构";

  // 位置
  const positions = [];
  const pick = (key) => positions.find((p) => p.key === key);
  const findDir = (re, under = null) => dirs.filter((d) => (under ? d.rel.startsWith(`${under}/`) && d.level <= under.split("/").length + 1 : d.level <= 2) && re.test(base(d.rel)))
    .sort((a, b) => a.level - b.level || a.rel.length - b.rel.length)[0]?.rel || null;
  for (const key of ["关于我", "收件箱", "原件", "报告"]) {
    const cur = mapping.positions[key];
    if (cur.from === "登记") positions.push({ key, path: cur.path, state: exists(cur.path) ? "已登记" : "登记的找不到了" });
    else if (exists(cur.path)) positions.push({ key, path: cur.path, state: "对得上" });
    else { const g = findDir(POS_HINT[key]); positions.push(g ? { key, path: g, state: "叫法不一样" } : { key, path: cur.path, state: "没有" }); }
  }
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
    else {
      const own = `${me.path}/助理`;
      const g = exists(own) ? own : (me.state !== "没有" && findDir(ASSISTANT_HINT, me.path)) || findDir(/^(助理|assistants?)$/i);
      positions.push(g ? { key: "助理", path: g, state: g === cur.path ? "对得上" : "叫法不一样" } : { key: "助理", path: own, state: "没有" });
    }
  }
  {
    const cur = mapping.positions[LOG_KEY];
    const report = pick("报告");
    const path = cur.from === "登记" ? cur.path : `${report.path}/往来记录`;
    positions.push({ key: LOG_KEY, path, state: cur.from === "登记" ? "已登记" : "用到时再建" });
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
      const extra = [...new Set(objects.map((o) => o.raw).filter((v) => v && !cls.statusMap[v] && !TYPE_LIBRARY[c.type][v] && v !== "未知"))];
      for (const v of extra) { const phase = guessPhase(v); if (phase) cls.statusMap[v] = phase; else cls.unmapped.push(v); }
      cls.sampled = seen.sampled;
    }
    classes.push(cls);
  }
  const taken = [...positions.filter((p) => !["没有", "用到时再建"].includes(p.state) && p.key !== "你是谁这一页").map((p) => p.path), ...classes.map((c) => c.folder)];
  for (const type of Object.keys(CLASS_HINT)) {
    if (classes.some((c) => c.type === type)) continue;
    const std = CLASS_NEW_FOLDER[type];
    if (std && exists(std) && !mapping.old) {
      const cls = { type, folder: std, confirm: "待确认", patterns: [], nameFrom: "", statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: { sections: {}, fields: {}, stripDate: false, writable: false }, state: "对得上", unmapped: [], noStatus: false, others: [] };
      classes.push(cls);
      taken.push(std);
      continue;
    }
    const found = draftClass(root, type, dirs, taken);
    if (found) { classes.push(found); taken.push(found.folder); } else if (std) classes.push({ type, folder: std, confirm: "待确认", patterns: [], nameFrom: "", statusField: DEFAULT_STATUS_FIELD, statusMap: {}, names: { sections: {}, fields: {}, stripDate: false, writable: false }, state: "没有", unmapped: [], noStatus: false, others: [] });
  }
  return { 说明: "升级检查的草案。可以改：位置的 path；每类的 folder、patterns（文件怎么认）、nameFrom（名称取自）、statusField、statusMap（状态对照）、names（叫法）、confirm；fills 里给每份文件填上状态。state 不用改。", root, kind, profile: mapping.profile?.path || null, problems: mapping.problems, positions, classes };
}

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
    if (!TYPE_LIBRARY[c.type]) bad(`的“${c.type}”不在类型库里`);
    if (seen.has(c.type)) bad(`“${c.type}”写了两次`);
    seen.add(c.type);
    if (!plain(c.folder) || abs(c.folder) || !cleanPath(c.folder) || !inside(cleanPath(c.folder))) bad(`${c.type}的文件夹要写知识库里面的（现在是 ${c.folder || "空的"}）`);
    for (const pat of c.patterns || []) if (!plain(pat) || abs(pat) || /[；;]/.test(pat) || !safeRel(cleanPath(pat).replace(/\*/g, "x"))) bad(`${c.type}的“文件怎么认”写法不对：${pat}`);
    for (const v of [c.nameFrom || "", c.statusField || "", c.confirm || ""]) if (!plain(v)) bad(`${c.type}有一格里带了换行或竖线`);
    if (c.statusField && /[:：\s]/.test(c.statusField)) bad(`${c.type}的状态看哪一行，写的不像一个名字：${c.statusField}`);
    for (const [k, v] of Object.entries(c.statusMap || {})) if (!PHASES.includes(v) && toPhase(c.type, v)) c.statusMap[k] = toPhase(c.type, v); // 以前的登记写的是状态名
    for (const [k, v] of Object.entries(c.statusMap || {})) {
      if (!plain(k) || /[=；;]/.test(k) || !k.trim()) bad(`${c.type}的状态对照里有个值写法不对：${k}`);
      if (!PHASES.includes(v)) bad(`${c.type}的状态对照“${k}=${v}”：右边要写三个阶段之一（${PHASES.join("、")}）`);
    }
    for (const v of [...Object.values(c.names?.sections || {}), ...Object.values(c.names?.fields || {}).flat()]) if (!plain(v) || !v.trim()) bad(`${c.type}的叫法里有一格带了换行或竖线`);
  }
}

export function finalize(draft) {
  const root = resolve(draft.root);
  const exists = (p) => existsSync(join(root, p));
  const plan = structuredClone(draft);
  // 知识库是哪种、登记写在哪，按磁盘上的来，不信草案
  const now = readMapping(root);
  plan.kind = now.old ? "旧结构" : now.profile ? "已有登记" : "自己的结构";
  plan.profile = now.profile?.path || null;
  if (plan.profile && ![ROOT_PROFILE, OLD_PROFILE].includes(plan.profile)) throw new Error("登记只能写在 知识库档案.md 或 01-AI协作/建库档案.md。");
  checkDraft(root, plan);
  plan.profileTarget = plan.profile || ROOT_PROFILE;
  const logDir = plan.positions.find((p) => p.key === LOG_KEY)?.path || null;
  const items = [];
  for (const p of plan.positions) {
    p.path = cleanPath(p.path);
    if (NOT_OURS.has(p.key)) continue;
    if (p.state === "登记的找不到了") items.push({ id: `建-${p.key}`, kind: "没有", say: `${p.key}：档案里登记在 ${p.path}，现在找不到了。搬到别处了就告诉我新位置；要重新建，我在原位置建一个空文件夹`, mkdir: p.path });
    else if (p.state === "没有") items.push({ id: `建-${p.key}`, kind: "没有", say: `${p.key}：没找到。它是${POS_PAGE[p.key]}。要建的话，我只建一个空文件夹 ${p.path}`, mkdir: p.path });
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
    // 汇总类的文件（原话集、价格表……）不算对象：列出来请老板核对
    c.summaries = matchFiles(root, c.folder, ["*.md", "*/*.md", ...(c.patterns || [])]).filter((r) => isSummaryName(r.split("/").pop()));
    const none = hasPhases(c.type) ? objects.filter((o) => o.status === NO_STATUS) : [];
    if (none.length) {
      const known = new Map((c.fills || []).map((f) => [f.rel, f.value || ""]));
      // 状态写在正文里的（“状态：暂停”），照着提一个，老板确认才加
      // 正文里有一行“状态：暂停”的，照着填；“当前状态”这一节第一行是一句话的（“有点悬”），只念给老板听，不替他填
      const bodyOf = (rel) => readHead(join(root, rel)).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/^---\n[\s\S]*?\n---/, "");
      const fromBody = (rel) => (bodyOf(rel).match(/^\s*[-*]?\s*(?:状态|进度|阶段)\s*[:：]\s*([^\s|，。,；;]{1,12})/m) || [])[1] || "";
      const nowTitle = c.names?.sections?.现在;
      const hintOf = (rel) => {
        const sec = sections(bodyOf(rel)).find((x) => (nowTitle && x.title === nowTitle) || /^(现在|当前状态|现状|当前进展)/.test(x.title));
        const line = sec && sec.body.split("\n").map((l) => l.trim()).find(Boolean);
        return line && line.length <= 14 ? line : ""; // 长的是一段说明，不是状态
      };
      c.fills = none.map((o) => ({ rel: o.rel, value: known.get(o.rel) || fromBody(o.rel), seen: fromBody(o.rel), hint: fromBody(o.rel) ? "" : hintOf(o.rel) }));
      c.fillable = none.map((o) => o.rel);
      for (const f of c.fills) if (f.value && !toPhase(c.type, f.value) && !c.statusMap[f.value]) { const g = guessPhase(f.value); if (g) c.statusMap[f.value] = g; else if (!c.unmapped?.includes(f.value)) (c.unmapped ||= []).push(f.value); }
      const field = c.statusField || DEFAULT_STATUS_FIELD;
      const seen = c.fills.filter((f) => f.seen);
      const phaseOf = (v) => { const p = c.statusMap[v] || toPhase(c.type, v); return p ? `算${p}` : "不知道算哪个阶段，要你说"; };
      const list = none.slice(0, 8).map((o) => { const f = c.fills.find((x) => x.rel === o.rel); return f.seen ? `${o.name}（正文里写着“${f.seen}”，${phaseOf(f.seen)}）` : f.hint ? `${o.name}（正文里写着“${f.hint}”，要你说算哪个阶段）` : `${o.name}（没写）`; }).join("；");
      items.push({ id: `补状态-${c.type}`, kind: "缺一块", type: c.type,
        say: `${c.type}有 ${none.length} 份开头没写状态，工作台“我关注的”里会显示“没标”、分不出哪些还在做。补的办法是在每份开头加一行“${field}: <你说的状态>”${seen.length ? `，其中 ${seen.length} 份正文里写了，我照着填` : ""}；没写的你说一下各算哪个阶段（未开始、进行中、已结束；暂停、搁着的算已结束，以后可以改回来）。别的一个字不动：${list}${none.length > 8 ? ` 等 ${none.length} 份` : ""}` });
    } else { delete c.fills; delete c.fillable; }
  }
  const agents = join(root, "AGENTS.md");
  plan.hasAgents = isFile(agents);
  plan.hasBlock = plan.hasAgents && MAP_START_RE.test(readFileSync(agents, "utf8"));
  const listed = plan.classes.filter((c) => c.state !== "没有" || exists(c.folder));
  if (!exists("index.md") && plan.kind === "自己的结构" && listed.some((c) => c.count)) {
    items.push({ id: "补总目录", kind: "缺一块", say: `没有一张总表。要补的话，我在最外层新建一份 index.md，每个${listed.filter((c) => c.count).map((c) => c.type).join("、")}一行（名称、状态、链到原文件），以后查起来不用一个个翻` });
  }
  plan.items = items;
  // 登记要不要动：和档案里现在写的比一比（已经登记好的库，不再问“同意写登记吗”）
  const profAbs = join(root, plan.profileTarget);
  plan.profileChanges = true;
  if (isFile(profAbs)) { try { const cur = readFileSync(profAbs, "utf8"); plan.profileChanges = upsertSections(cur, profileSections(plan)) !== cur; } catch { /* 写的时候会报 */ } }
  return plan;
}

const cell = (s) => String(s ?? "").replace(/\|/g, "／");
const mdTable = (headRow, rows) => [`| ${headRow.join(" | ")} |`, `|${headRow.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");

/** 要写进档案的几个小节：{ 标题: 正文 }。位置只写确实有的（和要建的），没有的留给默认 */
export function profileSections(plan, accept = new Set()) {
  const out = {};
  const willExist = (p) => !["没有", "登记的找不到了"].includes(p.state) || (!NOT_OURS.has(p.key) && (accept.has(`建-${p.key}`) || accept.has("all")));
  // “你是谁这一页”是助理那边的说法：这里不登记；档案里本来就登记过的照留
  const keep = (p) => willExist(p) && (p.key !== "你是谁这一页" || p.state === "已登记");
  out["位置"] = mdTable(POSITION_HEAD, plan.positions.filter(keep).map((p) => [p.key, p.path]));
  const classes = plan.classes.filter((c) => c.state !== "没有" || accept.has(`建-${c.type}`) || accept.has("all") || existsSync(join(plan.root, c.folder)));
  out["我关注的"] = mdTable(FOCUS_HEAD, classes.map((c) => (isDefaultClass(c)
    ? [c.type, c.folder, c.confirm || "待确认", "", "", "", ""]
    : [c.type, c.folder, c.confirm || "待确认", c.patterns.join("；"), c.nameFrom || "", c.statusField && c.statusField !== DEFAULT_STATUS_FIELD ? c.statusField : "", formatStatusMap(c.statusMap)])));
  for (const c of classes) {
    const rows = [];
    for (const k of SECTION_KEYS) if (c.names.sections?.[k]) rows.push([k, c.names.sections[k]]);
    for (const k of FIELD_KEYS) if (c.names.fields?.[k]?.length) rows.push([`${k}（字段）`, c.names.fields[k].join("、")]);
    if (c.names.stripDate) rows.push([STRIP_DATE_KEY, "是"]);
    if (c.names.writable) rows.push([WRITABLE_KEY, "是"]);
    if (rows.length) out[`叫法：${c.type}`] = mdTable(NAMES_HEAD, rows);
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
const SECTION_HEADS = { 位置: POSITION_HEAD, 我关注的: FOCUS_HEAD.slice(0, 3) };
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
      if (lines.slice(sec.start + 1, sec.end).some((l) => l.trim())) throw new Error(`档案里已经有一节叫“${title}”，里面不是登记的那张表。为了不盖掉它，这次不改：问老板这一节是做什么的，改个名字或挪开以后再来。`);
      lines = [...lines.slice(0, sec.start + 1), "", ...bodyText.split("\n"), "", ...lines.slice(sec.end)];
      continue;
    }
    const want = SECTION_HEADS[title] || NAMES_HEAD;
    const got = rowCells(lines[first]);
    if (want.some((h, i) => got[i] !== h)) throw new Error(`档案里“${title}”这一节的表头是“${got.join(" | ")}”，不是登记用的“${want.join(" | ")}”。为了不盖掉它，这次不改：问老板这张表是做什么的。`);
    let last = first;
    while (last + 1 < sec.end && lines[last + 1].trim().startsWith("|")) last += 1;
    lines = [...lines.slice(0, first), ...bodyText.split("\n"), ...lines.slice(last + 1)];
  }
  let out = lines.join("\n").replace(/\n+$/, "\n");
  for (const [title, bodyText] of toAdd) out += `${out.endsWith("\n") ? "" : "\n"}\n## ${title}\n\n${bodyText}\n`;
  return bom + (eol === "\n" ? out : out.replace(/\n/g, eol));
}

const NEW_PROFILE = (d) => `# 知识库档案\n\n这份知识库的登记：各样东西在哪、每类怎么认。${d} 由老板知识库的升级检查写下；原有的文件夹和文件没有改名、没有搬动。AI 和工作台都按这份来读。\n`;

const statusSay = (c) => {
  const field = c.statusField || DEFAULT_STATUS_FIELD;
  if (!hasPhases(c.type)) return `状态看开头的“${field}”，照原样显示`;
  const map = { ...TYPE_LIBRARY[c.type], ...(c.statusMap || {}) };
  const groups = PHASES.map((phase) => [phase, Object.entries(map).filter(([, v]) => v === phase).map(([k]) => k)]).filter(([, from]) => from.length);
  return `状态看开头的“${field}”：${groups.map(([phase, from]) => `${from.join("、")}${/[\x00-\x7f]$/.test(from[from.length - 1]) ? " " : ""}算${phase}`).join("；")}`;
};

/** 这一类的新往来能不能直接记在对象自己的文件里：默认写法的、本 Skill 旧结构建的、老板标了可写的 */
const direct = (c, plan) => isDefaultClass(c) || plan.kind === "旧结构" || writable(c);

/** 要加进 AGENTS.md 的那一段（全文）：各样东西在哪、状态有哪几种、往来记录记在哪 */
export function agentsBlock(plan, accept = new Set()) {
  const pos = Object.fromEntries(plan.positions.map((p) => [p.key, p]));
  const has = (p) => !["没有", "登记的找不到了"].includes(p.state) || (!NOT_OURS.has(p.key) && (accept.has(`建-${p.key}`) || accept.has("all")));
  const where = ["关于我", "助理", "收件箱", "原件", "报告"].filter((k) => has(pos[k])).map((k) => `${k}在 \`${pos[k].path}\``);
  const lines = [
    MAP_START,
    "## 我的资料在哪（给 AI 看）",
    `- 这一段是摘要，登记在 \`${plan.profileTarget}\`（各样东西在哪、每类怎么认、状态怎么对、各自的叫法），以那份为准。我原有的文件夹和文件没有改名、没有搬动。`,
  ];
  if (where.length) lines.push(`- ${where.join("；")}。`);
  const classes = plan.classes.filter((c) => c.count || c.state !== "没有" || accept.has(`建-${c.type}`) || accept.has("all"));
  for (const c of classes) {
    const how = c.patterns.length ? `认 \`${c.patterns.join("；")}\`${c.nameFrom ? `，名称取${c.nameFrom}` : ""}` : "一个一份文件（或一个文件夹里的 README.md）";
    const s = c.names.sections || {};
    const read = [s.现在 && `现在看“${s.现在}”`, s.下一步 && `下一步看“${s.下一步}”`, s.往来记录 && (s.往来记录 === DATED_HEADINGS ? "往来是一串带日期的小标题" : `往来记在“${s.往来记录}”`)].filter(Boolean);
    lines.push(`- ${c.type}：在 \`${c.folder}\`，${how}。${statusSay(c)}。${read.length ? `${read.join("，")}。` : ""}`);
  }
  const log = pos[LOG_KEY].path;
  const inFile = classes.filter((c) => direct(c, plan)).map((c) => c.type);
  const apart = classes.filter((c) => !direct(c, plan)).map((c) => c.type);
  const parts = [];
  if (inFile.length) parts.push(`${inFile.join("、")}的新往来记在各自文件的“往来记录”末尾，只加一行`);
  if (apart.length) parts.push(`${apart.join("、")}是我原有的文件，AI 只读不改，新的往来写到 \`${log}/<类型>-<名称>.md\``);
  if (!parts.length) parts.push(`写不进原文件的往来，放到 \`${log}/<类型>-<名称>.md\``);
  lines.push(`- 往来记录记在哪：${parts.join("；")}。写之前先列给我看，我确认再写。`);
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
 * 给老板看的清单（人话），按“先结论、再要他定的事、最后明细”排：第一屏就知道结果和要回答什么，想核对再往下看。
 * full：把要写的全文也放在最后。助理、你是谁这一页不归知识库管：有就登记，没有不提。
 */
export function report(plan, { full = false, accept = new Set() } = {}) {
  const same = [];
  const renamed = [];
  const decide = []; // 不答就定不下来的
  const optional = []; // 可以不答，有默认
  const renamedNames = [];
  for (const p of plan.positions) {
    if (p.key === "你是谁这一页") continue;
    if (["对得上", "已登记", "旧结构"].includes(p.state)) same.push(`${p.key}：${p.path}`);
    else if (p.state === "叫法不一样") { renamed.push(`${p.key}：在 ${p.path}`); renamedNames.push(p.key); }
  }
  const seen = plan.classes.filter((c) => !(c.state === "没有" && !c.count));
  for (const c of seen) {
    const how = c.patterns.length ? `认“${c.patterns.join("；")}”${c.nameFrom ? `，名称取${c.nameFrom}` : ""}${c.names.stripDate ? "（去掉前面的日期）" : ""}` : "一个一份文件";
    const by = Object.entries(c.by || {}).map(([k, v]) => `${k} ${v}`).join("、");
    const s = c.names.sections || {};
    const called = [...SECTION_KEYS.filter((k) => s[k] && s[k] !== k).map((k) => (s[k] === DATED_HEADINGS ? "往来是一串带日期的小标题" : `“${k}”你叫“${s[k]}”`)), ...FIELD_KEYS.filter((k) => c.names.fields?.[k]?.length).map((k) => `“${k}”你写成 ${c.names.fields[k].join("、")}`)];
    const line = `${c.type}：在 ${c.folder}，${c.count} 个（${by || "空的"}）；${how}；${statusSay(c)}${called.length ? `；${called.join("，")}` : ""}${c.examples?.length ? `。例：${c.examples.join("、")}` : ""}`;
    if (c.state === "已登记" || (c.state === "对得上" && isDefaultClass(c))) same.push(line); else { renamed.push(line); renamedNames.push(c.type); }
    if (c.unmapped?.length) decide.push(`${c.type}的状态里这几个值我对不上：${c.unmapped.join("、")}。它们各算${PHASES.join("、")}里的哪一个阶段？（不说的话，工作台上归到“${UNSORTED}”）`);
    if (c.others?.length) decide.push(`${c.type}散在几处：我先按最多的 ${c.folder}（${c.count} 个）登记。另外还有 ${c.others.map((o) => `${o.folder}（${o.count} 个，最近 ${o.latest} 改过）`).join("、")}。一类只能登记一个文件夹：这几处是并过去（要搬文件，我会单独列清单、你逐项同意才搬）、另算一类，还是先不管？`);
    const missing = SECTION_KEYS.filter((k) => !s[k]);
    if (c.state !== "已登记" && c.count && missing.length && !isDefaultClass(c)) optional.push(`${c.type}的文件里我没认出这几块：${missing.join("、")}。有的话告诉我小标题叫什么；没有就留空，工作台上这一块不显示`);
    if (c.sampled && c.count > c.sampled) optional.push(`${c.type}我只抽了 ${c.sampled} 份看叫法，别的文件里要是有别的状态值，以后遇到再补`);
  }
  for (const c of seen) if (c.summaries?.length) decide.push(`${c.summaries.map((r) => r.split("/").pop().replace(/\.md$/i, "")).join("、")}看起来是汇总（一份里写着很多个），我没算成${c.type}，当一篇资料看。对吗？`);
  for (const x of plan.problems || []) decide.push(x);
  const lack = plan.items.filter((i) => i.kind === "缺一块");
  const none = plan.items.filter((i) => i.kind === "没有");
  const mapLine = plan.hasBlock ? "[地图] AGENTS.md 里已经有“我的资料在哪”那一段：按这次的登记整段换新，别的内容不动" : plan.hasAgents ? "[地图] 你的 AGENTS.md 里还没写各样东西在哪：在它末尾加一段（全文在最后），原有内容一字不动" : "[地图] 最外层还没有 AGENTS.md（给 AI 看的地图）：新建一份，只写最后那一段";

  // 一、结论
  const counted = seen.filter((c) => c.count);
  const empty = seen.filter((c) => !c.count).map((c) => c.type);
  const have = counted.length ? `${counted.map((c) => `${c.type} ${c.count} 个`).join("、")}我都认出来了` : empty.length ? `${empty.join("、")}放哪已经清楚，只是里面现在还是空的` : "项目、客户这些我一类也没认出来";
  const settled = !plan.profileChanges && !lack.length && !none.length && !decide.length;
  const allSet = settled && plan.hasBlock;
  const verdict = allSet ? `都对得上，不用改什么。${have}。`
    : settled ? `各样东西在哪已经登记好了，可以直接接工作台。${have}。只剩一件小事要你定。`
    : `不用搬、不用改名，把各样东西在哪登记一下就能接工作台。${have}${renamedNames.length ? `；${renamedNames.join("、")}只是放的地方或叫法和默认的不一样` : ""}${none.length ? `；${none.map((i) => i.id.replace(/^建-/, "")).join("、")}现在没有` : ""}。`;
  // 登记好以后，工作台哪几页能用、哪几页还要先建东西（约定 9.6：说清每一块对应工作台哪一页）
  const has = (k) => { const p = plan.positions.find((x) => x.key === k); return p && !["没有", "登记的找不到了"].includes(p.state); };
  const canPages = [counted.length ? `“我关注的”（${counted.map((c) => c.type).join("、")}）` : null, has("报告") ? "报告页" : null, has("收件箱") ? "驾驶舱里“要你确认的资料”" : null].filter(Boolean);
  const notPages = [!has("报告") ? "报告页（要先有放报告的文件夹）" : null, !has("收件箱") ? "驾驶舱里“要你确认的资料”（要先有收件箱）" : null].filter(Boolean);
  const pagesLine = `登记好以后，工作台上${canPages.length ? `能用的：${canPages.join("、")}` : "还没有能用的页面"}${notPages.length ? `；还用不了：${notPages.join("、")}` : ""}。`;
  const out = [`结论：${verdict}`, pagesLine, `（知识库：${plan.root}。我只看了目录和每类几份文件的开头，没有通读，也没有改任何东西。）`, ""];

  // 二、要你定的
  const asks = [...decide];
  out.push("要你定的：");
  asks.forEach((x, i) => out.push(`${i + 1}. ${x}`));
  let n = asks.length;
  if (plan.profileChanges) out.push(`${++n}. 同意我把登记写下来吗？写进 ${plan.profileTarget}${plan.profile ? "（只动登记那几节，别的内容不动）" : "（新建这份文件）"}。`);
  if (!allSet) out.push(`${++n}. 同意我动 AGENTS.md 吗？${mapLine.replace("[地图] ", "")}。不同意也行，登记照写，只是别的对话里的 AI 不会自动知道各样东西在哪。`);
  if (lack.length) { out.push(`${++n}. 有，但缺一块（提议补上，你同意哪项做哪项）：`); for (const i of lack) out.push(`   - [${i.id}] ${i.say}`); }
  if (none.length) { out.push(`${++n}. 完全没有（要不要现在建）：`); for (const i of none) out.push(`   - [${i.id}] ${i.say}`); }
  if (!n) out.push("（没有）");
  out.push("", "你确认以后我才动手。可以说“都按你说的办”，也可以只挑几项（比如“登记可以，别的先不要”）。", "");

  // 三、明细
  out.push("—— 下面是明细，想核对再看 ——", "");
  out.push("对得上的（不用动）", ...(same.length ? same.map((x) => `- ${x}`) : ["- （没有）"]), "");
  out.push("有，叫法不一样（只登记，不改你的文件）", ...(renamed.length ? renamed.map((x) => `- ${x}`) : ["- （没有）"]), "");
  if (optional.length) out.push("可以不答的小事", ...optional.map((x) => `- ${x}`), "");
  if (full) {
    const secs = profileSections(plan, accept);
    out.push(`要写进 ${plan.profileTarget} 的登记${plan.profile ? "（只动这几节，别的内容不动）" : "（新建这份文件）"}：`, "");
    for (const [t, b2] of Object.entries(secs)) out.push(`## ${t}`, "", b2, "");
    out.push("要加进 AGENTS.md 的全文：", "", agentsBlock(plan, accept), "");
  }
  return out.join("\n").replace(/\n+$/, "\n");
}

/** 在文件开头加一行状态。开头那几行的认法和读的时候一样（两行单独的 ---）；BOM 和换行符照原样。改不了的抛错，不硬改 */
export function insertStatus(original, field, value) {
  const bom = original.startsWith("\uFEFF") ? "\uFEFF" : "";
  const t = bom ? original.slice(1) : original;
  const eol = t.includes("\r\n") ? "\r\n" : "\n";
  const lines = t.split(/\r?\n/);
  const close = lines[0] === "---" ? lines.findIndex((l, i) => i > 0 && l === "---") : -1;
  if (close < 0) {
    if (lines[0] === "---") throw new Error("开头有一行 --- 但没找到结束的那一行，我不敢动");
    return `${bom}---${eol}${field}: ${value}${eol}---${eol}${eol}${t}`;
  }
  const at = lines.findIndex((l, i) => i > 0 && i < close && new RegExp(`^${field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`).test(l));
  if (at > 0) {
    const empty = lines[at].slice(field.length + 1).trim() === "" && !/^\s+-\s/.test(lines[at + 1] || "");
    if (!empty) throw new Error(`开头已经有“${field}”这一行了，写法我认不出，不重复加`);
    lines[at] = `${field}: ${value}`;
  } else lines.splice(close, 0, `${field}: ${value}`);
  return bom + lines.join(eol);
}

function indexText(plan, root, logDir) {
  // 用 Obsidian 的写双链，不用的写普通链接
  const link = (o) => (existsSync(join(root, ".obsidian")) ? `[[${o.rel.replace(/\.md$/i, "")}]]` : `[${cell(o.name)}](<${o.rel}>)`);
  const lines = ["# 总目录", "", `${today()} 由老板知识库的升级检查生成：每个对象一行，链到原文件。原文件没有动；对象多了少了，再做一次升级检查会重新生成这份。`, ""];
  for (const c of plan.classes.filter((x) => x.count)) {
    lines.push(`## ${c.type}`, "", `| 名称 | 状态 | 文件 |`, "|---|---|---|");
    for (const o of countClass(root, c, logDir).objects) lines.push(`| ${cell(o.name)} | ${o.raw && o.raw !== o.status ? `${o.status}（${cell(o.raw)}）` : o.status} | ${link(o)} |`);
    lines.push("");
  }
  return lines.join("\n");
}

/**
 * 动手（老板确认以后）。accept：同意的补和建（id 的集合，"all" 是全部）；map：加不加 AGENTS.md 那一段。
 * 改已有文件之前先备份到 backupRoot。dryRun 只返回会做什么。
 */
export function apply(plan, { accept = new Set(), map = true, dryRun = false, backupRoot = locations().backupRoot } = {}) {
  const root = plan.root;
  const ok = (id) => accept.has("all") || accept.has(id);
  const unknown = [...accept].filter((id) => id !== "all" && !plan.items.some((i) => i.id === id));
  if (unknown.length) throw new Error(`这几项不在清单里：${unknown.join("、")}（清单里有：${plan.items.map((i) => i.id).join("、") || "没有可选的项"}）`);
  const todo = [];
  const logDir = plan.positions.find((p) => p.key === LOG_KEY)?.path || null;
  for (const i of plan.items) if (i.mkdir && ok(i.id)) todo.push({ op: "mkdir", path: i.mkdir, say: `建文件夹 ${i.mkdir}` });
  const profAbs = join(root, plan.profileTarget);
  const strict = (rel) => { try { return readRuleText(join(root, rel)); } catch (e) { throw new Error(`${rel}：${e.message}`); } };
  const before = isFile(profAbs) ? strict(plan.profileTarget) : null;
  const after = upsertSections(before ?? NEW_PROFILE(today()), profileSections(plan, accept));
  if (after !== before) todo.push({ op: "write", path: plan.profileTarget, text: after, say: before === null ? `新建 ${plan.profileTarget}，写下登记` : `在 ${plan.profileTarget} 里写下登记（只动“位置”“我关注的”“叫法”这几节）` });
  for (const c of plan.classes) {
    if (!ok(`补状态-${c.type}`) || !c.fills) continue;
    const field = c.statusField || DEFAULT_STATUS_FIELD;
    const allowed = new Set([...defaultLabels(c.type), ...Object.keys(c.statusMap || {})]);
    for (const f of c.fills) {
      if (!f.value) continue;
      if (!allowed.has(f.value)) throw new Error(`${f.rel} 要补的状态“${f.value}”不认识（${c.type}可以写：${[...allowed].join("、")}）`);
      if (!c.fillable?.includes(f.rel)) throw new Error(`${f.rel} 不在这次要补状态的文件里`);
      let text;
      try { text = insertStatus(strict(f.rel), field, f.value); } catch (e) { throw new Error(`${f.rel} 补不了状态：${e.message.replace(`${f.rel}：`, "")}`); }
      todo.push({ op: "write", path: f.rel, text, say: `在 ${f.rel} 开头加一行“${field}: ${f.value}”` });
    }
  }
  if (ok("补总目录") && plan.items.some((i) => i.id === "补总目录")) todo.push({ op: "write", path: "index.md", text: indexText(plan, root, logDir), say: "新建 index.md（总目录）" });
  if (map) {
    const file = join(root, "AGENTS.md");
    const old = isFile(file) ? strict("AGENTS.md") : "";
    const next = upsertAgents(old, agentsBlock(plan, accept));
    if (next !== old) todo.push({ op: "write", path: "AGENTS.md", text: next, say: old ? (plan.hasBlock ? "AGENTS.md 里那一段换成新的" : "在 AGENTS.md 末尾加一段") : "新建 AGENTS.md" });
  }
  // 写之前再查一遍：每个位置都在知识库里面（顺着链接也不出去），同一份文件只改一次
  const paths = new Set();
  for (const t of todo) {
    const abs = join(root, t.path);
    if (!safeRel(cleanPath(t.path)) || !realInside(root, abs)) throw new Error(`${t.path} 不在知识库里面（或者是一个指到外面的链接），不动它。`);
    if (paths.has(abs)) throw new Error(`${t.path} 这次要改两回，不对劲，先停下。`);
    paths.add(abs);
  }
  if (dryRun) return { todo, backupDir: null };
  // 先把要改的原文件全部备份好、写好说明，再动手
  const olds = todo.filter((t) => t.op === "write" && isFile(join(root, t.path)));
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
      if (t.op === "write") writeTextAtomic(abs, t.text);
    } catch (e) {
      throw new Error(`做到“${t.say}”时出错了（${e.code || e.message}）。已经做完的：${done.join("；") || "还没有"}。${backupDir ? `改之前的原文件都在 ${backupDir}。` : ""}`);
    }
    done.push(t.say);
  }
  return { todo, backupDir };
}

const USAGE = `用法：node upgrade.mjs "<知识库>" [--json] [--plan "<草案.json>"] [--write [--accept 项1,项2|all] [--no-map]]
  不带 --write 只读：出差异清单。--json 把草案打成 JSON（改好以后用 --plan 带回来）。
  --write 老板确认以后才带：写对照表、AGENTS.md 加一段（--no-map 不加）；--accept 点名的补和建才做。`;

function parseArgs(argv) {
  const o = { kb: null, json: false, plan: null, write: false, accept: new Set(), map: true, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") o.json = true;
    else if (a === "--plan") o.plan = argv[++i];
    else if (a === "--write") o.write = true;
    else if (a === "--accept") for (const x of String(argv[++i] || "").split(/[,，]/)) { if (x.trim()) o.accept.add(x.trim()); }
    else if (a === "--no-map") o.map = false;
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
  const draft = o.plan ? { ...JSON.parse(readFileSync(o.plan, "utf8")), root } : scan(root);
  const plan = finalize(draft);
  if (o.json && !o.write) {
    // 草案带上没写状态的每一份文件（清单里只列前几份），好让 AI 逐份填老板说的值
    const withFills = { ...draft, classes: draft.classes.map((c) => { const f = plan.classes.find((x) => x.type === c.type)?.fills; return f ? { ...c, fills: f } : c; }) };
    console.log(JSON.stringify(withFills, null, 2));
    return 0;
  }
  if (!o.write) { console.log(report(plan, { full: true, accept: o.accept })); return 0; }
  const { todo, backupDir } = apply(plan, { accept: o.accept, map: o.map });
  const done = finalize({ ...draft, profile: plan.profileTarget });
  console.log([
    todo.length ? `结论：登记好了，改了 ${todo.length} 处，你原有的文件夹和文件没有搬、没有改名。` : "结论：没有要改的，登记已经是最新的。",
    "",
    "下一步：要搭工作台的话，把下面这段话发给 AI（改了 AGENTS.md 的，要新开对话才生效）：",
    nextWords(done),
    ...(todo.length ? ["", "—— 下面是明细 ——", "做了这些：", ...todo.map((t, i) => `${i + 1}. ${t.say}`)] : []),
    ...(backupDir ? [`改之前的原文件备份在：${backupDir}`] : []),
    ...(o.map ? [] : ["AGENTS.md 这次没加那一段：AI 在别的对话里不会自动知道各样东西在哪，工作台照常能读登记。"]),
  ].join("\n"));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.log(e.message); process.exitCode = 1; }
}
