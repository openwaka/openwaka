#!/usr/bin/env node
// Build an HTML report from .e2e/<run>/: report.html references screenshots and recordings in the directory.
// report.standalone.html embeds the assets in one file. pnpm e2e --report runs this automatically. To use output from another branch
// or workspace, run: node scripts/e2e/report.mjs .e2e/<run> [--story demo.md]
// --story takes the author's story file (per change: before / what changed / now); the report is then
// organized by change instead of by test. Format: see parseStory.
// See docs/testing.md#reports.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Above this size, link videos from the report directory. If still over the limit, link screenshots too. */
export const STANDALONE_LIMIT = 50 * 1024 * 1024;

const MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webm": "video/webm", ".mp4": "video/mp4" };

/** Test directory name: two-digit sequence plus alphanumerics from the test name. run.mjs creates it and the report uses it for lookup. */
export function testSlug(index, name) {
  return `${String(index + 1).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60)}`;
}

/** Screenshot filename: two-digit sequence plus the name with path separators removed. */
export function shotFileName(count, name) {
  return `${String(count).padStart(2, "0")}-${String(name).replace(/[/\\]+/g, "-")}.png`;
}

/** Return the branch, commit and dirty state of the repo containing the directory, or null outside Git. */
export function gitInfo(dir) {
  const git = (...args) => {
    const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const commit = git("rev-parse", "--short", "HEAD");
  if (!commit) return null;
  let branch = git("rev-parse", "--abbrev-ref", "HEAD");
  // For a detached HEAD (CI or temporary checkout), look for a local or remote branch pointing to the commit.
  if (branch === "HEAD") {
    branch = git("for-each-ref", "--points-at", "HEAD", "--format=%(refname:short)", "refs/heads", "refs/remotes")?.split("\n").find(Boolean) ?? "分离的 HEAD";
  }
  return { branch, commit, dirty: Boolean(git("status", "--porcelain", "--untracked-files=no")) };
}

/**
 * Collect report data from a run directory, including older output without shots.json or summary dir/videos/git
 * fields.
 * For older runs, sort and caption screenshots by filename, sort videos by mtime and read the current branch and
 * commit from the containing repo.
 */
export function loadRun(runDir) {
  const summary = JSON.parse(readFileSync(join(runDir, "summary.json"), "utf8"));
  const git = summary.git ?? gitInfo(runDir);
  const tests = summary.results.map((result, index) => {
    const dir = result.dir ?? testSlug(index, result.name);
    const abs = join(runDir, dir);
    return {
      ...result,
      dir,
      shots: readShots(abs).map((s) => ({ ...s, path: `${dir}/${s.file}` })),
      videos: readVideos(abs, result.videos).map((v) => ({ ...v, path: `${dir}/${v.file}` })),
    };
  });
  const specs = summary.specs ?? [...new Set(tests.map((t) => t.file).filter(Boolean))];
  const finishedAt = summary.finishedAt ?? statSync(join(runDir, "summary.json")).mtime.toISOString();
  return { runId: summary.runId ?? basename(runDir), git, specs, startedAt: summary.startedAt ?? null, finishedAt, total: summary.total ?? tests.length, tests };
}

function readShots(dir) {
  const sidecar = join(dir, "shots.json");
  if (existsSync(sidecar)) {
    return JSON.parse(readFileSync(sidecar, "utf8")).filter((s) => existsSync(join(dir, s.file)));
  }
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((file) => {
      const name = file.replace(/^\d+-/, "").replace(/\.png$/, "");
      const fail = /^fail-(\d+)$/.exec(name);
      return { file, name, caption: fail ? `失败时的页面 ${fail[1]}` : name };
    });
}

function readVideos(dir, recorded) {
  if (recorded?.length) return recorded.filter((v) => existsSync(join(dir, v.file)));
  const videoDir = join(dir, "video");
  if (!existsSync(videoDir)) return [];
  return readdirSync(videoDir)
    .filter((f) => MIME[extname(f)]?.startsWith("video/"))
    .map((f) => ({ file: `video/${f}`, at: statSync(join(videoDir, f)).birthtimeMs }))
    .sort((a, b) => a.at - b.at)
    .map(({ file }) => ({ file, label: null }));
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const href = (path) => path.split("/").map(encodeURIComponent).join("/");

/**
 * Parse the story Markdown subset: a level-one title, summary paragraphs and a level-two section per change.
 * Sections support paragraphs with **bold** text and repeatable test-name selectors for including screenshots and
 * recordings.
 * Optional comma-separated screenshot name prefixes select a subset when a test covers several changes. See
 * docs/testing.md#reports for the literal selector syntax.
 * A blank line starts a new paragraph.
 */
export function parseStory(text) {
  const story = { title: "", summary: [], changes: [] };
  let change = null;
  let para = [];
  const flush = () => {
    if (para.length) (change ? change.paragraphs : story.summary).push(para.join("\n"));
    para = [];
  };
  for (const line of text.split(/\r?\n/).map((l) => l.trim())) {
    let m;
    if (!change && !story.title && (m = /^#\s+(.+)$/.exec(line))) {
      flush();
      story.title = m[1];
    } else if ((m = /^##\s+(.+)$/.exec(line))) {
      flush();
      change = { heading: m[1], paragraphs: [], tests: [], shots: [] };
      story.changes.push(change);
    } else if (change && (m = /^用例\s*[:：]\s*(.+)$/.exec(line))) {
      flush();
      change.tests.push(m[1].trim());
    } else if (change && (m = /^截图\s*[:：]\s*(.+)$/.exec(line))) {
      flush();
      change.shots.push(...m[1].split(/[,，]/).map((p) => p.trim()).filter(Boolean));
    } else if (!line) flush();
    else para.push(line);
  }
  flush();
  return story;
}

/** A story paragraph: escaped, then **bold**; line breaks kept. */
const prose = (text) => esc(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/\n/g, "<br>");

/** Match each change to tests by case-insensitive substring using its test selectors. Return unmatched tests as others. */
function matchStory(story, tests, log) {
  const used = new Set();
  const changes = story.changes.map((c) => {
    const missing = [];
    const matched = [];
    for (const needle of c.tests) {
      const hits = tests.map((t, i) => ({ t, i })).filter(({ t }) => t.name.toLowerCase().includes(needle.toLowerCase()));
      if (!hits.length) missing.push(needle);
      for (const hit of hits) if (!matched.some((m) => m.i === hit.i)) matched.push(hit);
    }
    for (const { i } of matched) used.add(i);
    for (const needle of missing) log(`warning: 「${c.heading}」：没有用例的名字包含「${needle}」`);
    const pick = (s) => !c.shots.length || c.shots.some((p) => s.name.startsWith(p));
    return { ...c, missing, tests: matched.map(({ t }) => ({ ...t, shots: t.shots.filter(pick) })) };
  });
  const others = tests.map((t, i) => ({ t, i })).filter(({ i }) => !used.has(i));
  return { changes, others };
}

/** Build report HTML. asset(path) supplies screenshot and video src values as relative paths or embedded data URIs. */
export function renderReport(run, { asset = href, note = "", story = null, log = () => {} } = {}) {
  const passed = run.tests.filter((t) => t.ok).length;
  const failed = run.tests.length - passed;
  const notRun = run.total - run.tests.length;
  const when = new Date(run.finishedAt);
  const date = Number.isNaN(when.getTime()) ? run.finishedAt : when.toLocaleString("zh-CN", { hour12: false });
  const gitLine = run.git ? `<code>${esc(run.git.branch)}</code> · <code>${esc(run.git.commit)}</code>${run.git.dirty ? "（有未提交的改动）" : ""}` : "不在 git 仓库里";
  const counts = [`通过 ${passed}`, failed ? `<b class="bad">失败 ${failed}</b>` : "失败 0", notRun > 0 ? `未运行 ${notRun}` : ""].filter(Boolean).join(" · ");
  const dot = (ok) => `<span class="dot ${ok ? "ok" : "fail"}" aria-hidden="true"></span>`;
  let toc;
  let sections;
  let title = "Setall 改动演示";
  let lead = "";
  if (story) {
    const { changes, others } = matchStory(story, run.tests, log);
    title = story.title || title;
    lead = story.summary.map((p) => `<p class="lead">${prose(p)}</p>`).join("");
    const okOf = (c) => !c.missing.length && c.tests.every((t) => t.ok);
    toc = changes.map((c, k) => `<li><a href="#c${k + 1}">${dot(okOf(c))}${prose(c.heading)}</a></li>`).join("");
    sections = changes.map((c, k) => renderChange(c, k, okOf(c), asset)).join("");
    if (others.length) {
      const fails = others.filter(({ t }) => !t.ok).length;
      sections += `<details class="others"${fails ? " open" : ""}><summary>其他用例（${others.length}${fails ? `，<b class="bad">失败 ${fails}</b>` : ""}）</summary>${others.map(({ t, i }) => renderTest(t, i, asset)).join("")}</details>`;
    }
  } else {
    toc = run.tests.map((t, i) => `<li><a href="#t${i + 1}">${dot(t.ok)}${esc(t.name)}</a></li>`).join("");
    sections = run.tests.map((t, i) => renderTest(t, i, asset)).join("");
  }
  return `<!doctype html><html lang="zh-Hans"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
:root{--bg:#fbfbfb;--card:#fff;--fg:#111;--mut:#5e5e5e;--bd:#e5e5e5;--ok:#127a3a;--warn:#8a5300;--fail:#b42318;--code:#f2f2f2}
@media (prefers-color-scheme:dark){:root{--bg:#111;--card:#1a1a1a;--fg:#f4f4f4;--mut:#a3a3a3;--bd:#2e2e2e;--ok:#4cc27a;--warn:#e0a640;--fail:#f07065;--code:#232323}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:14px/1.5 Inter,system-ui,-apple-system,"PingFang SC",sans-serif}
main{max-width:1100px;margin:0 auto;padding:40px 16px 80px}h1{font-size:26px;margin:0 0 6px}
.sub{color:var(--mut);margin:0;overflow-wrap:anywhere}.sub+.sub{margin-top:2px}.bad{color:var(--fail)}.note{color:var(--warn);margin:8px 0 0}
nav{margin:24px 0 32px}nav ol{margin:0;padding-left:22px}nav li{margin:2px 0}nav a{color:inherit;text-decoration:none}nav a:hover{text-decoration:underline}
.dot{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:8px;vertical-align:middle}.dot.ok{background:var(--ok)}.dot.fail{background:var(--fail)}
.test{background:var(--card);border:1px solid var(--bd);padding:16px;margin:0 0 24px;scroll-margin-top:16px}.test.fail{border-color:var(--fail)}
.test>header{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap}.test h2{font-size:16px;margin:0;flex:1 1 240px;overflow-wrap:anywhere}
.n{color:var(--mut);font-variant-numeric:tabular-nums}.meta{color:var(--mut);margin:4px 0 12px;font-size:13px;overflow-wrap:anywhere}
.tag{font-size:12px;padding:1px 6px;border:1px solid var(--bd);white-space:nowrap}.tag.ok{color:var(--ok)}.tag.fail{color:var(--fail)}
h3{font-size:13px;color:var(--mut);font-weight:600;margin:16px 0 8px}
pre{background:var(--code);padding:10px;overflow-x:auto;font-size:12px;margin:0;white-space:pre}
ul.errs{margin:0;padding-left:18px;color:var(--warn);font-size:13px;overflow-wrap:anywhere}
.shots{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr))}.shots.wide{grid-template-columns:repeat(auto-fill,minmax(min(480px,100%),1fr))}
figure{margin:0}figure.zoom{grid-column:1/-1}figcaption{font-size:13px;margin:0 0 6px;overflow-wrap:anywhere}figcaption small{color:var(--mut);margin-left:6px}
img{width:100%;display:block;border:1px solid var(--bd);cursor:zoom-in}figure.zoom img{cursor:zoom-out}
.videos{display:grid;gap:16px;grid-template-columns:repeat(auto-fill,minmax(min(420px,100%),1fr))}
video{width:100%;display:block;border:1px solid var(--bd);background:#000}.videos a{color:inherit}
.empty{color:var(--mut);font-size:13px;margin:0}code{font-size:12px}
.lead{font-size:15px;margin:8px 0 12px;max-width:760px}.story p{margin:8px 0;max-width:760px;font-size:15px;line-height:1.65}
details>summary{cursor:pointer;color:var(--mut);font-size:13px;font-weight:600;margin:16px 0 8px}details.others>summary{font-size:15px;color:var(--fg);margin:32px 0 16px}
</style></head><body><main>
<h1>${esc(title)}</h1>
${lead}<p class="sub">${gitLine} · ${esc(date)}</p>
<p class="sub">${run.specs.map((s) => `<code>${esc(basename(s))}</code>`).join(" ")} · ${counts}</p>
${note ? `<p class="note">${esc(note)}</p>` : ""}
<nav aria-label="${story ? "改动" : "用例"}"><ol>${toc}</ol></nav>
${sections}
</main><script>
document.addEventListener("click",function(e){var img=e.target.closest("figure img");if(img)img.parentElement.classList.toggle("zoom")});
</script></body></html>`;
}

const renderShots = (shots, asset) =>
  shots
    .map(
      (s, k) =>
        `<figure><figcaption>${k + 1}. ${esc(s.caption ?? s.name)}${s.page ? `<small>${esc(s.page)}</small>` : ""}</figcaption><img src="${asset(s.path)}" alt="${esc(s.caption ?? s.name)}" loading="lazy"></figure>`,
    )
    .join("");

const renderVideos = (videos, asset) =>
  videos
    .map((v, k) => {
      const label = esc(v.label ?? `页面 ${k + 1}`);
      return `<figure><figcaption>${label}</figcaption><video src="${asset(v.path)}" controls muted playsinline preload="metadata"></video></figure>`;
    })
    .join("");

function renderFailure(t) {
  const errors = t.pageErrors ?? [];
  return `${t.error ? `<h3>失败原因</h3><pre>${esc(t.error)}</pre>` : ""}
${errors.length ? `<h3>页面报错（页面异常、console.error、5xx）</h3><ul class="errs">${errors.map((e) => `<li>${esc(e)}</li>`).join("")}</ul>` : ""}`;
}

function renderTest(t, i, asset) {
  const shots = renderShots(t.shots, asset);
  const videos = renderVideos(t.videos, asset);
  return `<section class="test ${t.ok ? "ok" : "fail"}" id="t${i + 1}">
<header><span class="n">${i + 1}</span><h2>${esc(t.name)}</h2><span class="tag ${t.ok ? "ok" : "fail"}">${t.ok ? "通过" : "失败"}</span></header>
<p class="meta">${t.file ? `<code>${esc(t.file)}</code> · ` : ""}${((t.ms ?? 0) / 1000).toFixed(1)}s</p>
${renderFailure(t)}
<h3>截图</h3>${shots ? `<div class="shots">${shots}</div>` : `<p class="empty">这个用例没有截图。</p>`}
${videos ? `<h3>录屏</h3><div class="videos">${videos}</div>` : ""}
</section>`;
}

/** One change from the story: its paragraphs, then the matched tests' screenshots, with recordings collapsed. Failure details only for failed tests (passing tests may cause page errors on purpose). */
function renderChange(c, k, ok, asset) {
  const shots = renderShots(c.tests.flatMap((t) => t.shots), asset);
  const videos = renderVideos(c.tests.flatMap((t) => t.videos), asset);
  const count = c.tests.reduce((n, t) => n + t.videos.length, 0);
  const source = c.tests.length ? `自动测试：${c.tests.map((t) => `${esc(t.name)}（${t.ok ? "通过" : "失败"}）`).join("；")}` : "";
  return `<section class="test change ${ok ? "ok" : "fail"}" id="c${k + 1}">
<header><span class="n">${k + 1}</span><h2>${prose(c.heading)}</h2>${c.tests.length ? `<span class="tag ${ok ? "ok" : "fail"}">${ok ? "测试通过" : "测试失败"}</span>` : ""}</header>
<div class="story">${c.paragraphs.map((p) => `<p>${prose(p)}</p>`).join("")}</div>
${c.missing.length ? `<p class="note">没有找到名字包含${c.missing.map((n) => `「${esc(n)}」`).join("、")}的用例。</p>` : ""}
${c.tests.filter((t) => !t.ok).map(renderFailure).join("")}
${shots ? `<div class="shots wide">${shots}</div>` : ""}
${videos ? `<details><summary>录屏（${count} 段）</summary><div class="videos">${videos}</div></details>` : ""}
${source ? `<p class="meta">${source}</p>` : ""}
</section>`;
}

/**
 * Write report.html and report.standalone.html in runDir and return their paths and the standalone file size.
 * Embed all assets initially. Above limit, link videos first and then screenshots if needed, and note this at the
 * top of the report.
 */
export function buildReport(runDir, { limit = STANDALONE_LIMIT, log = console.log, story: storyFile = null } = {}) {
  const dir = resolve(runDir);
  const run = loadRun(dir);
  const story = storyFile ? parseStory(readFileSync(storyFile, "utf8")) : null;
  const html = join(dir, "report.html");
  writeFileSync(html, renderReport(run, { story, log }));

  const size = (p) => statSync(join(dir, p)).size;
  const b64 = (n) => Math.ceil(n / 3) * 4;
  const shotBytes = run.tests.flatMap((t) => t.shots).reduce((n, s) => n + b64(size(s.path)), 0);
  const videoBytes = run.tests.flatMap((t) => t.videos).reduce((n, v) => n + b64(size(v.path)), 0);
  const embedVideos = shotBytes + videoBytes <= limit;
  const embedShots = embedVideos || shotBytes <= limit;
  let note = "";
  if (!embedVideos) {
    note = embedShots
      ? `录屏太大（约 ${mb(videoBytes)} MB），没有内嵌，引用的是同目录的文件，要和这个文件放在一起看。`
      : `截图和录屏太大（约 ${mb(shotBytes + videoBytes)} MB），都没有内嵌，引用的是同目录的文件，要和这个文件放在一起看。`;
    log(`warning: ${note}`);
  }
  const inline = (path) => {
    const isVideo = MIME[extname(path)]?.startsWith("video/");
    if (isVideo ? !embedVideos : !embedShots) return href(path);
    return `data:${MIME[extname(path)] ?? "application/octet-stream"};base64,${readFileSync(join(dir, path)).toString("base64")}`;
  };
  const standalone = join(dir, "report.standalone.html");
  writeFileSync(standalone, renderReport(run, { asset: inline, note, story }));
  return { html, standalone, bytes: statSync(standalone).size, run };
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--story");
  const story = at >= 0 ? args.splice(at, 2)[1] : null;
  const target = args[0];
  if (!target || target === "-h" || target === "--help" || (at >= 0 && !story)) {
    console.log("usage: node scripts/e2e/report.mjs <.e2e/<run> 目录> [--story <说明.md>]");
    process.exit(target === "-h" || target === "--help" ? 0 : 2);
  }
  try {
    const { html, standalone, bytes, run } = buildReport(target, { story });
    const shots = run.tests.reduce((n, t) => n + t.shots.length, 0);
    const videos = run.tests.reduce((n, t) => n + t.videos.length, 0);
    console.log(`${run.tests.length} tests, ${shots} screenshots, ${videos} videos`);
    console.log(`report ${relative(process.cwd(), html) || html}`);
    console.log(`standalone ${standalone} (${mb(bytes)} MB)`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
