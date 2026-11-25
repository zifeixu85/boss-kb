// 搭老板知识库的新骨架（2026-11-26 起新建的库默认用它）：
//   00-收件箱、01-关于我、02-项目、03-生意、05-方法与资料、10-客户、90-日志与报告、99-原始材料，
//   加最外层的 AGENTS.md、CLAUDE.md、index.md、知识库档案.md。
// 和旧骨架（init.mjs 的九层）的差别：不带“老板知识库 v2”标记，靠最外层的 知识库档案.md 认；不设 01-AI协作 这一层
// （建库档案并进 知识库档案.md，协作偏好放 01-关于我）；各样东西在哪、项目和客户怎么认，建库时就登记好（对照表，见 mapping.mjs）；
// 助理不在这里建。只补缺的，不覆盖已有文件。
import { existsSync, mkdirSync, writeFileSync, readdirSync, lstatSync, readFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { LOG_KEY, ROOT_PROFILE, TYPE_LIBRARY, PHASES, isNewSkeleton } from "./mapping.mjs";
import { profileSections, agentsBlock, emptyReadme } from "./upgrade.mjs";
import { today, realInside, KB_MARK } from "./access-lib.mjs";

export const NEW_FORMAT = "老板知识库/3";
/** 新骨架的几层：文件夹、放什么、什么时候读。原来九层的名字各对到哪，见 references/新结构.md */
export const NEW_LAYERS = [
  { id: "00-收件箱", what: "拿不准放哪的、还没整理的、等我确认的", when: "整理新材料时" },
  { id: "01-关于我", what: "我是谁、怎么跟我说话和配合、哪些东西不能碰", when: "替我起草、拿不准我的偏好时" },
  { id: "02-项目", what: "有终点的事，一件一份；近期要事也在这", when: "推进、检查某件事时" },
  { id: "03-生意", what: "生意总览、产品与服务（价格在这）、品牌与口吻", when: "报价、写方案、写内容时" },
  { id: "05-方法与资料", what: "做事的方法、判断规则和样本、参考资料", when: "做一类工作之前" },
  { id: "10-客户", what: "付钱或可能付钱的人和公司，一位一份", when: "跟进、回复客户时" },
  { id: "90-日志与报告", what: "日志、周报、待确认的发现、体检报告、写不进原文件的往来记录", when: "复盘、看最近改了什么时" },
  { id: "99-原始材料", what: "聊天、通话、会议、采访的原件，只增不改", when: "核对原话和数字时" },
];
const SUB_DIRS = ["03-生意/产品与服务", "99-原始材料/采访记录"];
/** 建库时登记的三类：项目、客户、产品（产品不单独成一层，留在生意里） */
const NEW_CLASSES = [["项目", "02-项目"], ["客户", "10-客户"], ["产品", "03-生意/产品与服务"]];

/** 新骨架的登记：给 profileSections / agentsBlock 用的一份“已经都对得上”的草案 */
export function newPlan(root = "") {
  const position = (key, path, state = "对得上") => ({ key, path, state });
  return {
    root, kind: "已有登记", ours: true, profile: ROOT_PROFILE, profileTarget: ROOT_PROFILE,
    positions: [
      position("关于我", "01-关于我"), position("你是谁这一页", "01-关于我/USER.md", "没有"), position("助理", "01-关于我/助理", "没有"),
      position("报告", "90-日志与报告"), position("原件", "99-原始材料"), position("收件箱", "00-收件箱"), position(LOG_KEY, "90-日志与报告/往来记录"),
    ],
    classes: NEW_CLASSES.map(([type, folder]) => ({ type, folder, confirm: "已确认", state: "对得上", count: 1, patterns: [], nameFrom: "", statusField: "状态", statusMap: {}, names: { sections: {}, fields: {}, stripDate: false, writable: false } })),
  };
}

const labels = (type) => PHASES.map((p) => { const own = Object.entries(TYPE_LIBRARY[type]).filter(([, v]) => v === p).map(([k]) => k); return own.length ? `${own.join("、")}（${p}）` : null; }).filter(Boolean).join("，");

function profileText({ date, name, shop }) {
  const secs = profileSections(newPlan());
  return `---
类型: 知识库档案
格式: ${NEW_FORMAT}
建库方式: 快速版进行中
更新: ${date}
确认: 已确认
隐私: 内部
来源: 老板知识库 Skill 建骨架
---

# 知识库档案

${name || "<称呼>"}${shop ? `（${shop}）` : ""}的知识库，${date} 建。这份是登记：各样东西在哪、每类怎么认、建到哪一步了。AI 和工作台都按这份来读。

## 类型画像
（第 2 题后填：主类型 + 叠加）

## 老板最关心（工作台首页按这个排）
1. （第 10 题后填）

## 位置

${secs["位置"]}

## 我关注的

${secs["我关注的"]}

状态怎么写：用你自己的叫法就行，只要说得清它算哪个阶段（${PHASES.join("、")}）。默认叫法——项目：${labels("项目")}；客户：${labels("客户")}；产品：${labels("产品")}。想用别的叫法，在上面那张表的“状态对照”里写“我的叫法=阶段”，多个用分号隔开。

## 候选类型

| 是什么 | 出现次数 | 记于 |
|---|---|---|

## 已完成
- ${date} 搭好骨架

## 还缺什么
- 快慢选择和本轮要问的主题还没记录

## 冲突
- 暂无

## 下次补访
从第 0 题开始（先问哪些东西不放进来；继续时说“继续建库”）
`;
}

function agentsText({ name, shop }) {
  const rows = NEW_LAYERS.map((l) => `| ${l.id} | ${l.what} | ${l.when} |`).join("\n");
  return `# ${name || "<称呼>"}的知识库：地图和规矩

## 我和我的生意
${name || "<称呼>"}${shop ? `，${shop}` : ""}。<一句话：做什么生意、卖给谁>

## 地图
| 文件夹 | 放什么 | 什么时候读 |
|---|---|---|
${rows}

最外层还有两份：\`index.md\`（总目录，每层一句话、每个对象一行）、\`知识库档案.md\`（登记：各样东西在哪、每类怎么认、建到哪一步）。

## 怎么读
- 先读这份，再看 \`知识库档案.md\` 的登记；进到某一层先看那里的 README，只打开最相关的三到八份。
- \`99-原始材料\` 只用来核对原话和数字；\`00-收件箱\` 里没整理的只当“待看”，不当结论。
- 回答写明用了哪份文件；标着“待确认”的要说出来；找不到就说没找到，不编。

## 怎么写
- 我说“帮我记住……”或亲口定了一件事：先列出记什么、记到哪，我说“确认”就直接记进该去的地方（偏好进叫到的那个助理的 MEMORY.md，没有助理就进 \`01-关于我/协作偏好.md\`；客户、项目的事进它的往来记录），不放收件箱。
- 改价格、规则、“关于我”、已确认的内容：先列要写什么、写到哪，我说“确认”再写。
- 你替我做的方案、报价、稿子直接存成草稿：放在那个客户或项目旁边的 \`草稿/\` 文件夹里（如 \`10-客户/草稿/\`），开头写 \`类型: 草稿\`、关于哪个客户或项目、\`确认: 待确认\`，不用问。
- 收件箱只放两种：拿不准放哪的；AI 自己整理出来、还没人确认的。
- 只新增和追加，不覆盖、不移动、不改名、不删除我的文件。
- 客户、项目、产品一个一份文件：开头写类型、名称、状态、更新、确认、隐私、来源；正文四节：现在、下一步、往来记录、来源。
- 状态用我自己的叫法，说得清算哪个阶段就行（未开始、进行中、已结束；先放着的算已结束，想接着做再改回来）；新的叫法登记进 \`知识库档案.md\` 的“状态对照”。
- AI 记的都标“待确认”、写明来源。跟我说话不提工具和流程的名字。
- 指到别的文件写双链：\`[[从最外层写起的路径，不带 .md]]\`。

## 隐私
- 以文件开头写的“隐私”为准：私密只帮你理解我，不进任何给别人看的东西；内部可以进我和团队的草稿；可公开才能对外。
- 没写的按内部；\`99-原始材料\`、\`00-收件箱\`、\`01-关于我\` 里没写的按私密。密码、验证码、密钥不存。

## 跟我说话
<第 10 题后填：先结论还是先过程、长短、称呼>

${agentsBlock(newPlan())}

## 我加的规矩
（我自己的补充写在这里）
`;
}

/** 约定 11.2：新建的空文件夹各放一份三行以内的说明：放什么、谁往里放、对应工作台哪一页 */
const LAYER_README = {
  "00-收件箱": "收件箱", "01-关于我": "关于我", "02-项目": "项目", "10-客户": "客户", "90-日志与报告": "报告", "99-原始材料": "原件",
};
const readmeText = (layer) => emptyReadme(LAYER_README[layer.id]) || `# ${layer.id}\n${layer.what}。\n${layer.when}读；工作台不出单独的页面。\n`;

const indexText = ({ name }) => `# 总目录

${name || "<称呼>"}的知识库。每层一句话；每个对象一行，建一个加一行。

${NEW_LAYERS.map((l) => `- [[${l.id}/README]]：${l.what}`).join("\n")}

## 项目

## 客户

## 产品
`;

const interviewText = ({ date, name }) => `---
类型: 采访记录
日期: ${date}
说话人: ${name || "（第 1 题后填）"}
记录人: AI
隐私: 私密
---

# ${name ? `${name}｜` : ""}建库采访 ${date}

> 原话一字不改；每问完一题就追加，不用等确认。AI 的理解写在括号里。
`;

/** 这个文件夹能不能建新骨架：已经是老板知识库（旧骨架或新骨架）的不重复建；里面有别的资料的，请走梳理或升级检查 */
/** 以前九层骨架建的库：有 01-AI协作/ 文件夹，或 AGENTS.md 里有“老板知识库 v2”标记 */
export function isOldSkeleton(root) {
  if (existsSync(join(root, "01-AI协作"))) return true;
  try { return KB_MARK.test(readFileSync(join(root, "AGENTS.md"), "utf8")); } catch { return false; }
}

function refuse(root) {
  if (isOldSkeleton(root)) return "这个文件夹已经是按以前的九层骨架建的知识库：接着用就行；要接工作台，说“检查一下我的知识库”。";
  if (existsSync(join(root, ROOT_PROFILE)) && !isNewSkeleton(root)) return `这个文件夹里已经有一份“${ROOT_PROFILE}”，不是新骨架写的：不在这里建。要登记你原有的结构，说“检查一下我的知识库”。`;
  return null;
}

const lexists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
/** 写之前查一遍：每个位置都在知识库里面（顺着链接也不出去）；该是文件夹的不是文件、不是链接。有一处不对就整体不做，不留建了一半的骨架 */
function preflight(root, actions) {
  for (const a of actions) {
    const abs = join(root, a.path);
    if (!realInside(root, abs)) throw new Error(`${a.path} 指到了知识库外面（可能是一个链接），这次什么都不建：告诉老板。`);
    if (a.kind === "mkdir" && lexists(abs)) {
      const st = lstatSync(abs);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`${a.path} 已经有一个同名的文件或链接，不是文件夹，这次什么都不建：问老板这是什么，挪开以后再来。`);
    }
  }
}

/** 列出要建的东西（只补缺的）。返回 { root, actions: [{ kind: "mkdir"|"write"|"skip", path, content? }], notes } */
export function planInitNew(rootArg, opts = {}) {
  const root = resolve(rootArg);
  const why = refuse(root);
  if (why) throw new Error(why);
  const date = opts.date || today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`--date 要写成 2026-10-27（现在是 ${date}）`);
  const ctx = { date, name: opts.name || "", shop: opts.shop || "" };
  const actions = [];
  const notes = [];
  const file = (path, content) => actions.push(lexists(join(root, path)) ? { kind: "skip", path } : { kind: "write", path, content });
  for (const d of [...NEW_LAYERS.map((l) => l.id), ...SUB_DIRS]) {
    const abs = join(root, d);
    if (!lexists(abs)) actions.push({ kind: "mkdir", path: d });
    else if (lstatSync(abs).isSymbolicLink() || !lstatSync(abs).isDirectory()) actions.push({ kind: "mkdir", path: d }); // 交给 preflight 报出来
  }
  for (const l of NEW_LAYERS) file(`${l.id}/README.md`, readmeText(l));
  file("AGENTS.md", agentsText(ctx));
  file("CLAUDE.md", "@AGENTS.md\n");
  file("index.md", indexText(ctx));
  file(ROOT_PROFILE, profileText(ctx));
  // 采访记录已经有了（以前建过）就不再多建一份空的
  let interviews = [];
  try { interviews = readdirSync(join(root, "99-原始材料", "采访记录")).filter((n) => n.endsWith(".md")); } catch { /* 还没有 */ }
  if (!interviews.length) file(`99-原始材料/采访记录/${date}-建库采访.md`, interviewText(ctx));
  if (actions.some((a) => a.kind === "skip" && a.path === "AGENTS.md")) notes.push("AGENTS.md 已经有了，没动它：里面还没写各样东西在哪的话，说“检查一下我的知识库”可以在末尾补一段。");
  let others = [];
  try { others = readdirSync(root).filter((n) => !n.startsWith(".") && !NEW_LAYERS.some((l) => l.id === n) && !["AGENTS.md", "CLAUDE.md", "index.md", ROOT_PROFILE, "工作台"].includes(n)); } catch { /* 文件夹还不存在 */ }
  if (others.length) notes.push(`这个文件夹里原来就有东西（${others.slice(0, 6).join("、")}${others.length > 6 ? " 等" : ""}）：没动它们。它们要是你原有的资料，先说“帮我梳理一下我的资料”或“检查一下我的知识库”，按你的放法登记，不用搬进新文件夹。`);
  preflight(root, actions);
  return { root, format: NEW_FORMAT, date, actions, notes };
}

export function runInitNew(rootArg, opts = {}) {
  const plan = planInitNew(rootArg, opts);
  if (!opts.dryRun) {
    for (const a of plan.actions) {
      const abs = join(plan.root, a.path);
      if (a.kind === "mkdir") mkdirSync(abs, { recursive: true });
      else if (a.kind === "write") { mkdirSync(dirname(abs), { recursive: true }); writeFileSync(abs, a.content, { flag: "wx" }); }
    }
  }
  return {
    root: plan.root, format: plan.format, dry_run: Boolean(opts.dryRun),
    created: plan.actions.filter((a) => a.kind !== "skip").map((a) => a.path), skipped: plan.actions.filter((a) => a.kind === "skip").map((a) => a.path),
    notes: plan.notes,
  };
}
