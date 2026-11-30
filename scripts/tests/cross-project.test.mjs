// 跨项目入口按需开启、撤掉；全部用临时 HOME，不碰日常配置。
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, rmSync, realpathSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { pathFromRules, BLOCK_START } from "../access-lib.mjs";
import { CORE_RULES, PROMPT_MARK } from "../mine-skill.mjs";

const scripts = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(p, "utf8");
const noNudge = /我的知识库-提示词版|贴《我的知识库》|让别的项目|my-kb|--with-mine|全局规则/;
function snapshot(root, dir = root) {
  return Object.fromEntries(readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? Object.entries(snapshot(root, p)) : [[relative(root, p), read(p)]];
  }));
}
function setup(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "boss-kb-on-demand-")));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, "home");
  const kb = join(base, "小知识库");
  const project = join(base, "别的项目");
  for (const p of [home, kb, project, join(home, ".claude"), join(home, ".codex")]) mkdirSync(p, { recursive: true });
  const env = { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: join(home, ".codex"), CLAUDE_CONFIG_DIR: join(home, ".claude"), BOSS_KB_PATH: "" };
  const run = (name, args = [], from = scripts) => {
    const r = spawnSync(process.execPath, [join(from, name), ...args], { cwd: project, env, encoding: "utf8" });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  assert.equal(run("init.mjs", [kb, "--how", "空"]).code, 0);
  return { home, kb, project, run, mine: join(home, ".agents/skills/my-kb"), boss: join(home, ".agents/skills/boss-kb"), rule: join(home, ".codex/AGENTS.md") };
}

test("默认安装、三种建库和检查都不催开启，未启用也不列缺项", (t) => {
  const s = setup(t);
  for (const args of [["--skill-only"], ["--kb", s.kb]]) {
    const r = s.run("install.mjs", args);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, noNudge);
  }
  for (const how of ["梳理", "采访", "空"]) {
    const kb = join(s.home, `建库-${how}`);
    const init = s.run("init.mjs", [kb, "--how", how]);
    assert.equal(init.code, 0, init.out);
    assert.doesNotMatch(init.out + JSON.stringify(snapshot(kb)), noNudge);
    for (const command of ["check.mjs", "upgrade.mjs"]) {
      const r = s.run(command, [kb]);
      assert.equal(r.code, 0, r.out);
      assert.doesNotMatch(r.out, noNudge);
    }
  }
  const found = s.run("find_kb.mjs", ["--cwd", s.kb]);
  assert.equal(found.code, 0, found.out);
  assert.doesNotMatch(found.out, noNudge);
  assert.equal(existsSync(s.mine), false);
  assert.equal(existsSync(s.rule), false);
  const status = s.run("install.mjs", ["--status"]);
  assert.match(status.out, /未启用（可选）/);
  assert.doesNotMatch(status.out, /还没生成|还没记知识库|运行安装（--kb）会生成|提醒.*(?:my-kb|全局规则)/);
});

test("开启预览不写；确认后生成两边入口，能在库外找回原库", (t) => {
  const s = setup(t);
  const before = snapshot(s.home), kbBefore = snapshot(s.kb);
  const preview = s.run("install.mjs", ["--kb", s.kb, "--with-mine", "--dry-run"]);
  assert.equal(preview.code, 0, preview.out);
  assert.match(preview.out, /什么都没改/);
  for (const p of [s.mine, s.rule, join(s.home, ".claude/skills/my-kb"), join(s.home, ".claude/CLAUDE.md")]) assert.ok(preview.out.includes(p));
  assert.match(preview.out, /老板看过这一屏说“确认”后/);
  assert.match(preview.out, /--remove-mine 撤掉/);
  assert.deepEqual(snapshot(s.home), before);
  // 模拟老板看过预览并确认；命令由技能运行。
  const written = s.run("install.mjs", ["--kb", s.kb, "--with-mine"]);
  assert.equal(written.code, 0, written.out);
  for (const p of [s.mine, join(s.home, ".claude/skills/my-kb")]) {
    assert.ok(read(join(p, "SKILL.md")).includes(s.kb));
    assert.ok(read(join(p, "SKILL.md")).includes(CORE_RULES.replace(/^## /gm, "### ")));
    assert.ok(existsSync(join(p, "agents/openai.yaml")));
  }
  const found = JSON.parse(s.run("find_kb.mjs", ["--cwd", s.project, "--json"]).out);
  assert.equal(found.root, s.kb);
  assert.equal(found.from, "Codex 全局规则");
  assert.deepEqual(snapshot(s.kb), kbBefore);
});

test("撤掉先预览；装好的技能能撤自身入口，保留老板规则、知识库和 boss-kb，重复撤掉没副作用", (t) => {
  const s = setup(t);
  const rules = [s.rule, join(s.home, ".codex/AGENTS.override.md"), join(s.home, ".claude/CLAUDE.md")];
  for (const p of rules) writeFileSync(p, "# 老板自己的规则\n\n- 用中文\n");
  assert.equal(s.run("install.mjs", ["--kb", s.kb, "--with-mine"]).code, 0);
  const homeBefore = snapshot(s.home), kbBefore = snapshot(s.kb), bossBefore = snapshot(s.boss);
  const installed = join(s.boss, "scripts");
  const dry = s.run("install.mjs", ["--remove-mine", "--dry-run"], installed);
  assert.equal(dry.code, 0, dry.out);
  for (const p of rules) assert.ok(dry.out.includes(p));
  assert.match(dry.out, /老板看过说“确认”后/);
  assert.deepEqual(snapshot(s.home), homeBefore);
  const off = s.run("install.mjs", ["--remove-mine"], installed);
  assert.equal(off.code, 0, off.out);
  assert.match(off.out, /跨项目入口已撤掉，回读检查通过/);
  for (const p of rules) assert.equal(read(p), "# 老板自己的规则\n\n- 用中文\n");
  for (const p of [s.mine, join(s.home, ".claude/skills/my-kb")]) assert.equal(existsSync(p), false);
  assert.deepEqual(snapshot(s.boss), bossBefore);
  assert.deepEqual(snapshot(s.kb), kbBefore);
  assert.ok(Object.values(snapshot(join(s.home, ".boss-kb/备份"))).some((s) => s.includes(CORE_RULES.replace(/^## /gm, "### "))));
  assert.equal(s.run("find_kb.mjs", ["--cwd", s.project]).code, 3);
  assert.equal(s.run("find_kb.mjs", ["--cwd", s.kb]).code, 0);
  const after = snapshot(s.home);
  assert.equal(s.run("install.mjs", ["--remove-mine"], installed).code, 0);
  assert.deepEqual(snapshot(s.home), after);
});

test("照提示词生成的旧技能也能单独撤掉", (t) => {
  const s = setup(t);
  assert.equal(s.run("install.mjs", ["--kb", s.kb, "--with-mine"]).code, 0);
  writeFileSync(join(s.mine, "SKILL.md"), `---\nname: my-kb\n---\n\n${PROMPT_MARK}\n\n老板的旧内容\n`);
  assert.equal(s.run("install.mjs", ["--remove-mine"]).code, 0);
  assert.equal(existsSync(s.mine), false);
  assert.equal(pathFromRules(read(s.rule)), null);
});

test("同名自建技能不误删，也不报已经全部关闭", (t) => {
  const s = setup(t);
  mkdirSync(s.mine, { recursive: true });
  writeFileSync(join(s.mine, "SKILL.md"), "# 老板自己写的\n");
  const preview = s.run("install.mjs", ["--remove-mine", "--dry-run"]);
  assert.match(preview.out, /先给老板看清内容/);
  const r = s.run("install.mjs", ["--remove-mine"]);
  assert.equal(r.code, 1, r.out);
  assert.doesNotMatch(r.out, /跨项目入口已撤掉/);
  assert.equal(read(join(s.mine, "SKILL.md")), "# 老板自己写的\n");
});

test("关闭遇到技能链接不跟随删除", { skip: process.platform === "win32" }, (t) => {
  const s = setup(t);
  const target = join(s.home, "自己放的技能");
  mkdirSync(target);
  writeFileSync(join(target, "SKILL.md"), "# 自己的\n");
  mkdirSync(dirname(s.mine), { recursive: true });
  symlinkSync(target, s.mine);
  const r = s.run("install.mjs", ["--remove-mine"]);
  assert.equal(r.code, 1, r.out);
  assert.equal(read(join(target, "SKILL.md")), "# 自己的\n");
  assert.ok(existsSync(s.mine));
});

test("关闭遇到不成对规则先停，技能和规则都不动", (t) => {
  const s = setup(t);
  assert.equal(s.run("install.mjs", ["--kb", s.kb, "--with-mine"]).code, 0);
  writeFileSync(s.rule, `# 自己的\n${BLOCK_START}\n`);
  const before = snapshot(s.home);
  assert.equal(s.run("install.mjs", ["--remove-mine"]).code, 2);
  assert.deepEqual(snapshot(s.home), before);
});

test("关闭参数不和安装、卸载或指定单边混用", (t) => {
  const s = setup(t);
  for (const extra of [["--with-mine"], ["--skill-only"], ["--uninstall"], ["--status"], ["--kb", s.kb], ["--force"], ["--for", "codex"]]) {
    const r = s.run("install.mjs", ["--remove-mine", ...extra]);
    assert.equal(r.code, 2, r.out);
  }
  assert.equal(existsSync(s.mine), false);
});

test("无关项目叫内容助理：登记入口找到原花名册，生成规则包含配工具与内容工作台路由", (t) => {
  const s = setup(t);
  const roster = join(s.kb, "01-关于我/助理/花名册.md");
  mkdirSync(dirname(roster), { recursive: true });
  writeFileSync(roster, "| 名字 | 职责 |\n|---|---|\n| [[01-关于我/助理/内容助理-橙子/IDENTITY\\|橙子]] | 内容助理 |\n");
  const identity = join(dirname(roster), "内容助理-橙子/IDENTITY.md");
  mkdirSync(dirname(identity), { recursive: true });
  writeFileSync(identity, "---\n名字: 橙子\n---\n## 我是谁\n然姐的内容助理。\n");
  assert.equal(s.run("install.mjs", ["--kb", s.kb, "--with-mine", "--dry-run"]).code, 0);
  assert.equal(s.run("install.mjs", ["--kb", s.kb, "--with-mine"]).code, 0);
  const found = JSON.parse(s.run("find_kb.mjs", ["--cwd", s.project, "--json"]).out);
  assert.equal(found.root, s.kb);
  assert.match(read(join(found.root, "01-关于我/助理/花名册.md")), /橙子/);
  const skill = read(join(s.mine, "SKILL.md"));
  for (const phrase of ["叫<助理名字>", "花名册", "会用的家伙", "workbench_capabilities", "不重复落稿", "WORKBENCH_DB"]) assert.ok(skill.includes(phrase), phrase);
  assert.match(read(s.rule), /给助理配工具/);
  assert.equal(existsSync(join(s.project, "助理")), false, "不会在无关项目再建助理");
});
