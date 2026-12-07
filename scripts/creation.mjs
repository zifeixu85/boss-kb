#!/usr/bin/env node
// 老板知识库：登记创作资料（2026-12-08）。老板说“这份是我小红书的写法 / 人设 / 风格，以后写稿都用上”时用。
// 只登记库里已有的文件或文件夹；不在库里的，请老板先放进库里。登记写在 AGENTS.md 登记里的“创作资料”一节，工作台写稿时读它。
//
// 用法：
//   node creation.mjs "<知识库>"                                         只读：已登记的 + 库里找到的候选
//   node creation.mjs "<知识库>" --add "<文件或文件夹>" --use 写法 [--for 小红书]   预览要加的一行
//   node creation.mjs "<知识库>" --add … --use … --write [--backup-root …]        写进登记（写前备份）
//   node creation.mjs "<知识库>" --remove "<文件或文件夹>" [--write]               去掉一行
// 退出码：0 正常，1 参数不对或写不了，2 文件夹不存在。
import { existsSync, statSync, mkdirSync, mkdtempSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve, relative, isAbsolute, sep } from "node:path";
import { readCreation, cleanPath, safeRel, CREATION_SECTION, CREATION_USES } from "./mapping.mjs";
import { creationCandidates, creationTable, creationSay } from "./upgrade-creation.mjs";
import { upsertSections, scan, finalize } from "./upgrade.mjs";
import { resolveRegistration, putRegistration, AGENTS } from "./registration.mjs";
import { writeTextAtomic, realInside, stamp, locations, normalizeInputPath, isMainModule, readRuleText } from "./access-lib.mjs";

const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };

/** 老板给的路径（绝对或相对）换成知识库里的相对路径；不在库里返回 null */
export function inLibrary(root, input) {
  const given = String(input || "").trim();
  if (!given) return null;
  // 绝对路径（含 ~、盘符）按老板给的；相对路径一律从知识库算起，不跟当前目录走
  const abs = isAbsolute(given) || /^~|^[A-Za-z]:[\\/]|^file:/i.test(given) ? normalizeInputPath(given) : join(root, cleanPath(given));
  const rel = relative(root, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  const clean = rel.split(sep).join("/");
  if (!safeRel(clean) || !existsSync(abs) || !realInside(root, abs)) return null;
  return clean;
}

/** 读现在的登记：{ source, rows }。还没登记过的库（没做过升级检查）不在这里新建登记 */
export function currentCreation(root) {
  const source = resolveRegistration(root, (p) => readRuleText(join(root, p)));
  if (!source.path) throw new Error("这个库还没有登记（没做过升级检查）。先说“检查一下我的知识库”，登记好了再来登记创作资料。");
  const read = readCreation(source.text);
  if (read.problems.length) throw new Error(`登记里的“${CREATION_SECTION}”有问题，先改好：${read.problems.join("；")}`);
  return { source, rows: read.rows };
}

/** 改完的登记行 → 要写的文件和全文 */
export function creationWrite(root, source, rows) {
  const secs = { [CREATION_SECTION]: creationTable(rows) };
  if (source.path === AGENTS) {
    const agents = readRuleText(join(root, AGENTS));
    return { path: AGENTS, text: putRegistration(agents, upsertSections(source.text, secs), { old: source.old }) };
  }
  return { path: source.path, text: upsertSections(readRuleText(join(root, source.path)), secs) };
}

export function addRow(rows, row) {
  const same = rows.find((r) => r.path === row.path && r.use === row.use);
  if (same) return { rows: rows.map((r) => (r === same ? { ...r, for: row.for || r.for, confirm: "已确认" } : r)), changed: same.confirm !== "已确认" || (row.for && row.for !== same.for), existed: true };
  return { rows: [...rows, { ...row, confirm: "已确认" }], changed: true, existed: false };
}

function backup(root, rel, backupRoot) {
  mkdirSync(backupRoot, { recursive: true });
  const dir = mkdtempSync(join(backupRoot, `${stamp()}-创作资料-`));
  copyFileSync(join(root, rel), join(dir, rel.split("/").pop()));
  writeFileSync(join(dir, "说明.txt"), `登记创作资料之前留的备份，知识库：${root}\n要恢复，把 ${rel.split("/").pop()} 复制回 ${rel}。\n`, "utf8");
  return dir;
}

const USAGE = `用法：node creation.mjs "<知识库>" [--add "<文件或文件夹>" --use <用途> [--for <平台>]] [--remove "<文件或文件夹>"] [--write] [--backup-root "<备份文件夹>"]
  用途常用：${CREATION_USES.join("、")}；也可以用老板自己的叫法。不带 --write 只预览。`;

export function main(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--write") o.write = true;
    else if (["--add", "--use", "--for", "--remove", "--backup-root"].includes(a)) o[a.slice(2)] = argv[++i] ?? "";
    else if (a === "-h" || a === "--help") { console.log(USAGE); return 0; }
    else if (!a.startsWith("--") && !o.kb) o.kb = a;
    else throw new Error(`看不懂这个参数：${a}\n\n${USAGE}`);
  }
  if (!o.kb) { console.log(USAGE); return 1; }
  const root = resolve(normalizeInputPath(o.kb));
  if (!isDir(root)) { console.log(`找不到这个文件夹：${root}`); return 2; }
  const { source, rows } = currentCreation(root);

  if (o.add === undefined && o.remove === undefined) {
    const found = creationCandidates(root, { classes: finalize(scan(root)).classes, registered: rows });
    console.log([
      rows.length ? `已登记的创作资料 ${rows.length} 份：` : "还没有登记创作资料。",
      ...rows.map((r) => `- ${creationSay(r)}（${r.confirm}）`),
      ...(found.length ? ["", `库里还找到 ${found.length} 份像是写稿要用的：`, ...found.map((r) => `- ${creationSay(r)}：${r.why}`), "", "要登记哪份，就说“这份是我的X，以后写稿都用上”。"] : []),
    ].join("\n"));
    return 0;
  }

  let next, say;
  if (o.remove !== undefined) {
    const rel = cleanPath(o.remove);
    if (!rows.some((r) => r.path === rel)) { console.log(`登记里没有 ${rel}，不用去。`); return 0; }
    next = rows.filter((r) => r.path !== rel);
    say = `从创作资料里去掉 ${rel}：以后写稿不再参考它（文件本身不动）。`;
  } else {
    const rel = inLibrary(root, o.add);
    if (!rel) { console.log(`这份不在知识库里（${o.add}）。先把它放进库里——比如放到“关于我”或“方法”下面——放好再说一次，我再登记。`); return 1; }
    const use = String(o.use || "").trim();
    if (!use || /[|\r\n]/.test(use)) throw new Error(`要说清这份是做什么用的：--use ${CREATION_USES.join("/")}（或老板自己的叫法）。`);
    const forWhat = String(o.for || "").trim().replace(/[|\r\n]/g, "");
    const r = addRow(rows, { use, path: rel, for: forWhat });
    if (!r.changed) { console.log(`已经登记过了：${creationSay({ use, path: rel, for: forWhat })}，不用再写。`); return 0; }
    next = r.rows;
    say = `${r.existed ? "确认" : "登记"}创作资料：${creationSay({ use, path: rel, for: forWhat })}。下次在工作台写稿，“参考了”那一行会列出这份。`;
  }
  const w = creationWrite(root, source, next);
  if (!o.write) { console.log([`预览：${say}`, "", `要写进 ${w.path} 的“${CREATION_SECTION}”：`, "", creationTable(next), "", "（给 AI：老板同意就加 --write。）"].join("\n")); return 0; }
  const dir = backup(root, w.path, o["backup-root"] ? normalizeInputPath(o["backup-root"]) : locations().backupRoot);
  writeTextAtomic(join(root, w.path), w.text);
  console.log([`好了。${say}`, `改之前的 ${w.path} 备份在：${dir}`].join("\n"));
  return 0;
}

if (isMainModule(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.log(e.message); process.exitCode = 1; }
}
