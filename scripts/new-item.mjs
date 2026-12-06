// 已确认要建这个对象时调用。只创建整套新文件，不接管已有对象。
import { mkdirSync, writeFileSync, lstatSync, existsSync, rmdirSync, unlinkSync } from "node:fs";
import { join, resolve, posix } from "node:path";
import { parseArgs } from "node:util";
import { outputFolder } from "./output-folder.mjs";
import { resolveRegistration } from "./registration.mjs";
import { readMapping, handbookFormat, writable, safeRel } from "./mapping.mjs";
import { realInside, today, isMainModule, normalizeInputPath } from "./access-lib.mjs";
import { resolveLayout, inFolder } from "./lib.mjs";

export function newItem(rootArg, { type, name, domain, source, status = "未开始", dryRun = false }) {
  const root = resolve(rootArg);
  const registration = resolveRegistration(root);
  if (!handbookFormat(registration.text)) throw new Error("此命令只用于航海手册结构的新库。");
  const output = outputFolder(registration.text);
  const mapping = readMapping(root);
  const cls = mapping.classes.find(c => c.type === type);
  const project = type === "项目";
  if (!cls || !writable(cls) || !cls.patterns.includes(project ? "*/*/README.md" : "*/README.md")) throw new Error("请按 AGENTS.md 里的登记核对类型、文件位置和可写约定。");
  if (!project && domain) throw new Error("只有项目需要指定领域。");
  for (const part of [name, ...(project ? [domain] : [])]) {
    if (!part || !safeRel(part) || /[\\/:*?"<>|\x00-\x1f]/.test(part) || part !== part.trim()) throw new Error("名称和领域各写一个文件夹名。");
  }
  if (![source, status].every(v => typeof v === "string" && v.trim() && !/[\r\n]/.test(v))) throw new Error("请写明实际来源和状态，各占一行。");
  const parent = project ? posix.join(cls.folder, domain) : cls.folder;
  const rel = posix.join(parent, name);
  const path = join(root, rel);
  const layout = resolveLayout(root);
  if (!realInside(root, path) || [...layout.readonly, ...layout.noread].some(d => inFolder(rel, d))) throw new Error("这个位置不在可写范围内。");
  // 不顺着库内别名写到其他目录。
  let ancestor = root;
  for (const segment of rel.split("/")) {
    ancestor = join(ancestor, segment);
    if (lstatSync(ancestor, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error("不能往链接里建事项。");
  }
  if (existsSync(path)) throw new Error("已有同名文件夹或文件，请打开原件。");
  if (dryRun) return posix.join(rel, "README.md"); // 预演：检查都做完，什么都不建
  mkdirSync(join(root, parent), { recursive: true });
  mkdirSync(path); // 非递归创建，两个同名请求只有一个能取得目录。
  const made = [];
  const file = (name, text) => { writeFileSync(join(path, name), text, { flag: "wx" }); made.push(name); };
  try {
    for (const dir of ["资料", output]) { mkdirSync(join(path, dir)); made.push(dir); }
    file("动态.md", "# 动态\n");
    file("README.md", `---
类型: ${JSON.stringify(type)}
名称: ${JSON.stringify(name)}
状态: ${JSON.stringify(status)}
更新: ${today()}
确认: 待确认
隐私: ${type === "客户" ? "私密" : "内部"}
来源:
  - ${JSON.stringify(source)}
---

# ${name}

## 为什么做

## 当前情况

## 下一步

## 资料与成果入口

- [资料](资料/)
- [成果](<${output}/>)
- [动态](动态.md)
`);
  } catch (err) {
    for (const name of made.reverse()) {
      const entry = join(path, name);
      if (name.endsWith(".md")) unlinkSync(entry);
      else rmdirSync(entry);
    }
    rmdirSync(path);
    throw err;
  }
  return posix.join(rel, "README.md");
}

export const USAGE = `用法：node new-item.mjs "<知识库>" --type <项目|客户…> --name <名称> --source <来源> [--domain <领域>] [--status <状态>] [--dry-run]
  老板确认要建这个对象以后才用；只用于航海手册结构的新库，只新建整套文件，不接管已有的。
  --type    登记过的类型（AGENTS.md 里“我关注的”那几类），比如 项目、客户
  --name    文件夹名，比如 云栖民宿
  --domain  只有项目要写：放在哪个领域下面，比如 产品
  --source  实际来源，比如 “哆啦口述 2026-12-06”
  --status  状态，不写就是“未开始”
  --dry-run 预演：照样检查，只说会建哪些文件，什么都不建
  --help    看这段说明
例子：node new-item.mjs "~/哆啦的知识库" --type 客户 --name 云栖民宿 --source "哆啦口述" --dry-run`;

const VALUE_KEYS = ["type", "domain", "name", "source", "status"];
/** 读命令行。Node 自带的 parseArgs 出错只给英文，这里换成中文并附上用法（外测 P2） */
export function readArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { ...Object.fromEntries(VALUE_KEYS.map(key => [key, { type: "string" }])), help: { type: "boolean", short: "h" }, "dry-run": { type: "boolean" } } });
  } catch (err) {
    const bad = String(err.message).match(/'(-{1,2}[^'\s]+)/)?.[1];
    throw new Error(`${bad ? `看不懂这个参数：${bad}` : `参数写法不对（${err.code || "参数"}）`}\n\n${USAGE}`);
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new Error(`要写且只写一个知识库文件夹（现在写了 ${positionals.length} 个）。\n\n${USAGE}`);
  const options = Object.fromEntries(VALUE_KEYS.filter(k => values[k] !== undefined).map(k => [k, values[k]]));
  return { kb: normalizeInputPath(positionals[0]), options: { ...options, dryRun: Boolean(values["dry-run"]) } };
}

if (isMainModule(import.meta.url)) {
  try {
    const args = readArgs(process.argv.slice(2));
    if (args.help) console.log(USAGE);
    else {
      const rel = newItem(args.kb, args.options);
      if (!args.options.dryRun) console.log(rel);
      else {
        const dir = posix.dirname(rel);
        console.log([`预演（什么都没建）：会新建 ${dir}/，里面有：`, `- ${rel}（开头写好类型、名称、状态、来源）`, `- ${dir}/动态.md`, `- ${dir}/资料/`, `- ${dir}/${outputFolder(resolveRegistration(resolve(args.kb)).text)}/`, "老板确认后，去掉 --dry-run 再跑一次。"].join("\n"));
      }
    }
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
