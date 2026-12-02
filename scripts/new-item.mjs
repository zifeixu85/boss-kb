// 已确认要建这个对象时调用。只创建整套新文件，不接管已有对象。
import { mkdirSync, writeFileSync, lstatSync, existsSync, rmdirSync, unlinkSync } from "node:fs";
import { join, resolve, posix } from "node:path";
import { parseArgs } from "node:util";
import { outputFolder } from "./output-folder.mjs";
import { resolveRegistration } from "./registration.mjs";
import { readMapping, handbookFormat, writable, safeRel } from "./mapping.mjs";
import { realInside, today, isMainModule } from "./access-lib.mjs";
import { resolveLayout, inFolder } from "./lib.mjs";

export function newItem(rootArg, { type, name, domain, source, status = "未开始" }) {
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

if (isMainModule(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: Object.fromEntries(
      ["type", "domain", "name", "source", "status"].map(key => [key, { type: "string" }])) });
    if (positionals.length !== 1) throw new Error("用法：new-item.mjs <知识库> --type 项目 --domain <领域> --name <名称> --source <来源>");
    console.log(newItem(positionals[0], values));
  } catch (err) { console.error(err.message); process.exitCode = 1; }
}
