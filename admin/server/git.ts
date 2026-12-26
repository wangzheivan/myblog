import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import type { Config, Change, Job } from "../shared/types.js";
import { CmsError } from "../shared/types.js";
import { safePath, atomic, digest, Mutex } from "./files.js";
import { State } from "./state.js";
export async function command(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv = {},
  timeout = 120000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const inherited = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        /^(PATH|HOME|TMPDIR|TEMP|TMP|LANG|LC_.*|SystemRoot|SYSTEMROOT|COMSPEC|PATHEXT|USERPROFILE|HUGO_.*|GIT_.*|NODE_.*|CMS_CREDENTIAL_FILE)$/.test(
          key,
        ),
      ),
    );
    const child = spawn(bin, args, {
      cwd,
      env: { ...inherited, ...env },
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "",
      error = "",
      overflow = false;
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeout);
    child.stdout.on("data", (b) => {
      if (output.length < 4e6) output += b;
      else {
        overflow = true;
        child.kill("SIGKILL");
      }
    });
    child.stderr.on("data", (b) => {
      if (error.length < 100000) error += b;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(new CmsError(500, `无法运行 ${path.basename(bin)}：${e.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || overflow)
        reject(
          new CmsError(
            422,
            `${path.basename(bin)} 执行失败：${(error || output || "超时或进程终止").slice(-12000)}`,
          ),
        );
      else resolve(output);
    });
  });
}
export class GitService {
  readonly lock = new Mutex();
  busy = false;
  constructor(
    readonly root: string,
    readonly data: string,
    readonly state: State,
    readonly config: () => Config,
    readonly hugo = process.env.HUGO_BIN || "hugo",
  ) {}
  async env() {
    // The executable never contains the token; it reads a protected server-side file.
    const helper = path.join(this.data, "askpass.cjs");
    await atomic(
      helper,
      `#!/usr/bin/env node
const fs=require("fs");
const prompt=process.argv[2]||"";
const address=prompt.match(/https:\\/\\/[^\\s'" ]+/);
if(!address||new URL(address[0]).hostname!=="github.com")process.exit(1);
const c=JSON.parse(fs.readFileSync(process.env.CMS_CREDENTIAL_FILE,"utf8"));
process.stdout.write(/username/i.test(prompt)?"x-access-token":c.token);
`,
      0o700,
    );
    await fs.chmod(helper, 0o700);
    return {
      GIT_ASKPASS: helper,
      GIT_TERMINAL_PROMPT: "0",
      CMS_CREDENTIAL_FILE: path.join(this.data, "config.json"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "credential.helper",
      GIT_CONFIG_VALUE_0: "",
    };
  }
  async git(args: string[], cwd = this.root, extra: NodeJS.ProcessEnv = {}) {
    return command("git", args, cwd, { ...(await this.env()), ...extra });
  }
  async blob(object: string): Promise<Buffer> {
    const env = await this.env();
    return new Promise((resolve, reject) => {
      const child = spawn("git", ["cat-file", "blob", object], {
        cwd: this.root,
        env: { ...process.env, ...env },
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const chunks: Buffer[] = [];
      let size = 0;
      const timer = setTimeout(() => child.kill("SIGKILL"), 30000);
      child.stdout.on("data", (b: Buffer) => {
        size += b.length;
        if (size > 30 * 1024 * 1024) child.kill("SIGKILL");
        else chunks.push(b);
      });
      child.stderr.resume();
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        code === 0
          ? resolve(Buffer.concat(chunks))
          : reject(new CmsError(422, "无法读取 Git 文件内容"));
      });
    });
  }
  async initialize(c: Config) {
    await fs.mkdir(this.data, { recursive: true, mode: 0o700 });
    const staging = path.join(this.data, "clone-" + randomUUID());
    try {
      await this.git(
        [
          "clone",
          "--branch",
          c.branch,
          "--single-branch",
          "--",
          `https://github.com/${c.repository}.git`,
          staging,
        ],
        this.data,
      );
      await this.git(["submodule", "update", "--init", "--recursive"], staging);
      await this.git(["config", "user.name", c.name], staging);
      await this.git(["config", "user.email", c.email], staging);
      await fs.access(path.join(staging, "config/_default/hugo.toml"));
      await fs.rename(staging, this.root);
    } finally {
      await fs.rm(staging, { recursive: true, force: true });
    }
  }
  async status() {
    return {
      branch: (await this.git(["branch", "--show-current"])).trim(),
      changes: await this.git(["status", "--porcelain=v1"]),
      origin: (await this.git(["remote", "get-url", "origin"])).trim(),
    };
  }
  async guard() {
    const s = await this.status(),
      c = this.config();
    if (
      s.branch !== c.branch ||
      s.origin !== `https://github.com/${c.repository}.git`
    )
      throw new CmsError(409, "当前分支或远端与初始化配置不一致");
    if ((await this.git(["diff", "--cached", "--name-only"])).trim())
      throw new CmsError(409, "检测到外部暂存修改，已停止发布以保护 Git index");
    return s;
  }
  async fetch() {
    await this.git(["fetch", "origin", this.config().branch]);
  }
  async sync() {
    return this.lock.run(async () => {
      if (this.busy) throw new CmsError(409, "发布进行中");
      const s = await this.guard();
      await this.fetch();
      const head = (await this.git(["rev-parse", "HEAD"])).trim(),
        remote = (await this.git(["rev-parse", "FETCH_HEAD"])).trim();
      if (head === remote) return { message: "已是最新版本" };
      if (
        s.changes ||
        this.state.all<Change>("change").length ||
        this.state
          .all<Job>("job")
          .some((j) => j.state === "push-failed" || j.state === "needs-review")
      )
        throw new CmsError(
          409,
          "存在本地修改或未完成发布，停止同步；请先处理待发布内容",
        );
      try {
        await this.git(["merge-base", "--is-ancestor", head, remote]);
      } catch {
        throw new CmsError(409, "分支发生分叉，不能自动合并");
      }
      await this.git(["merge", "--ff-only", remote]);
      await this.git(["submodule", "update", "--init", "--recursive"]);
      return { message: "已快进同步远端" };
    });
  }
  async group(paths: string[], id: string) {
    const rows = this.state.all<Change>("change");
    const groups = new Set(
      rows.filter((c) => paths.includes(c.path)).map((c) => c.group),
    );
    for (const row of rows)
      if (paths.includes(row.path) || groups.has(row.group))
        await this.state.set("change", row.path, { ...row, group: id });
  }
  async mark(rel: string, baseHash: string | null, group = rel) {
    const file = await safePath(this.root, rel);
    const current = await digest(file);
    const previous = this.state.get<Change>("change", rel);
    const baseline = previous ? previous.baseHash : baseHash;
    if (current === baseline) await this.state.remove("change", rel);
    else
      await this.state.set("change", rel, {
        path: rel,
        hash: current,
        baseHash: baseline,
        group: previous?.group || group,
      });
  }
  async build(directory: string, output: string, drafts = false) {
    return command(
      this.hugo,
      [
        "--source",
        directory,
        "--destination",
        output,
        "--cacheDir",
        path.join(output, ".cache"),
        "--noBuildLock",
        ...(drafts
          ? ["--buildDrafts", "--buildFuture", "--baseURL", "/preview/"]
          : ["--minify"]),
      ],
      directory,
    );
  }
  async snapshot(changes: Change[]) {
    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ivan-cms-")),
      repo = path.join(temp, "repo");
    try {
      await this.git(
        ["clone", "--no-hardlinks", "--shared", "--", this.root, repo],
        temp,
      );
      // Use the initialized, read-only theme contents; a local snapshot never changes the submodule.
      await fs.cp(path.join(this.root, "themes"), path.join(repo, "themes"), {
        recursive: true,
        filter: (s) => path.basename(s) !== ".git",
      });
      for (const change of changes) {
        const from = await safePath(this.root, change.path),
          to = await safePath(repo, change.path);
        if ((await digest(from)) !== change.hash)
          throw new CmsError(409, `文件已改变：${change.path}`);
        if (change.hash === null) await fs.rm(to, { force: true });
        else {
          await fs.mkdir(path.dirname(to), { recursive: true });
          await fs.copyFile(from, to);
        }
      }
      return { temp, repo };
    } catch (e) {
      await fs.rm(temp, { recursive: true, force: true });
      throw e;
    }
  }
  async publish(paths: string[]) {
    if (this.busy) throw new CmsError(409, "已有发布任务进行中");
    if (this.state.all("transaction").length)
      throw new CmsError(409, "存在未完成批量操作，请先在系统设置恢复");
    if (
      this.state
        .all<Job>("job")
        .some((j) => ["push-failed", "needs-review"].includes(j.state))
    )
      throw new CmsError(409, "请先重试或核查上一次未完成的发布");
    this.busy = true;
    const job: Job = {
      id: randomUUID(),
      created: new Date().toISOString(),
      state: "validating",
      paths,
      logs: [],
    };
    try {
      await this.state.set("job", job.id, job);
    } catch (e) {
      this.busy = false;
      throw e;
    }
    // Keep the lifecycle alive independently of the HTTP request.
    void this.lock.run(async () => {
      let snapshot: Awaited<ReturnType<GitService["snapshot"]>> | undefined;
      const index = path.join(this.data, "index-" + job.id);
      try {
        const changes = paths.map((p) => {
          const c = this.state.get<Change>("change", p);
          if (!c) throw new CmsError(409, "所选文件不在受管待发布列表中");
          return c;
        });
        if (!changes.length) throw new CmsError(400, "请选择待发布文件");
        const groups = new Set(changes.map((c) => c.group));
        if (
          this.state
            .all<Change>("change")
            .some((c) => groups.has(c.group) && !paths.includes(c.path))
        )
          throw new CmsError(409, "批量操作和 Bundle 必须作为完整文件组发布");
        await this.guard();
        await this.fetch();
        const head = (await this.git(["rev-parse", "HEAD"])).trim(),
          remote = (await this.git(["rev-parse", "FETCH_HEAD"])).trim();
        if (head !== remote)
          throw new CmsError(
            409,
            "远端已变化或本地存在未处理提交，请先同步或核查",
          );
        for (const c of changes) {
          // Only a CMS-observed version of an otherwise clean tracked file may be committed.
          const baseline = await this.git(["ls-tree", "HEAD", "--", c.path]);
          let baseHash: string | null = null;
          if (baseline) {
            const blob = baseline.split(/\s+/)[2];
            const bytes = await this.blob(blob);
            const { hash } = await import("./files.js");
            baseHash = hash(bytes);
          }
          if (baseHash !== c.baseHash)
            throw new CmsError(409, `文件包含后台接管前的外部修改：${c.path}`);
        }
        for (const c of changes)
          if (
            c.hash &&
            c.path.startsWith("content/posts/") &&
            /\.(md|markdown)$/.test(c.path) &&
            !/\/_index\./.test(c.path)
          ) {
            const { parse } = await import("./frontmatter.js");
            const article = parse(
              await fs.readFile(await safePath(this.root, c.path), "utf8"),
            );
            if (!String(article.fields.title || "").trim())
              throw new CmsError(422, `文章标题不能为空：${c.path}`);
          }
        snapshot = await this.snapshot(changes);
        job.logs.push(
          await this.build(snapshot.repo, path.join(snapshot.temp, "public")),
        );
        job.state = "committing";
        await this.state.set("job", job.id, job);
        await this.guard();
        const gitEnv = { GIT_INDEX_FILE: index };
        await this.git(["read-tree", head], this.root, gitEnv);
        for (const c of changes) {
          const file = await safePath(this.root, c.path);
          if ((await digest(file)) !== c.hash)
            throw new CmsError(409, `构建期间文件已改变：${c.path}`);
          if (c.hash === null)
            await this.git(
              ["update-index", "--force-remove", "--", c.path],
              this.root,
              gitEnv,
            );
          else {
            const blob = (
              await this.git(["hash-object", "-w", "--", file])
            ).trim();
            await this.git(
              [
                "update-index",
                "--add",
                "--cacheinfo",
                `100644,${blob},${c.path}`,
              ],
              this.root,
              gitEnv,
            );
          }
        }
        const tree = (await this.git(["write-tree"], this.root, gitEnv)).trim();
        await this.fetch();
        if ((await this.git(["rev-parse", "FETCH_HEAD"])).trim() !== remote)
          throw new CmsError(409, "远端在验证期间变化，已停止提交");
        const sha = (
          await this.git([
            "commit-tree",
            tree,
            "-p",
            head,
            "-m",
            `cms: publish ${paths.length} managed file(s)`,
          ])
        ).trim();
        // Record SHA before moving HEAD: a crash here can be reconciled on restart.
        job.sha = sha;
        job.state = "committing";
        await this.state.set("job", job.id, job);
        await this.git(["update-ref", "HEAD", sha, head]);
        // The default index was clean at preflight. Update only selected entries, retaining others.
        await this.git(["reset", "--quiet", sha, "--", ...paths]);
        job.state = "pushing";
        await this.state.set("job", job.id, job);
        await this.git([
          "push",
          "origin",
          `${sha}:refs/heads/${this.config().branch}`,
        ]);
        job.state = "pushed";
        job.deployment =
          this.config().cloudflare?.token || process.env.CLOUDFLARE_API_TOKEN
            ? "等待构建"
            : "未配置";
        for (const c of changes) {
          if ((await digest(await safePath(this.root, c.path))) === c.hash)
            await this.state.remove("change", c.path);
        }
      } catch (e: any) {
        job.state = job.sha ? "push-failed" : "failed";
        job.error = e.message;
      } finally {
        await fs.rm(index, { force: true });
        if (snapshot)
          await fs.rm(snapshot.temp, { recursive: true, force: true });
        await this.state.set("job", job.id, job);
        this.busy = false;
      }
    });
    return job;
  }
  async settle(job: Job) {
    if (!job.sha) return;
    for (const p of job.paths) {
      const c = this.state.get<Change>("change", p);
      if (!c) continue;
      const tree = await this.git(["ls-tree", job.sha, "--", p]);
      const { hash } = await import("./files.js");
      const committed = tree
        ? hash(await this.blob(tree.split(/\s+/)[2]))
        : null;
      const current = await digest(await safePath(this.root, p));
      if (current === committed && c.hash === committed)
        await this.state.remove("change", p);
      else await this.state.set("change", p, { ...c, baseHash: committed });
    }
  }
  async retry(id: string) {
    return this.lock.run(async () => {
      const job = this.state.get<Job>("job", id);
      if (!job?.sha || !["push-failed", "needs-review"].includes(job.state))
        throw new CmsError(409, "此记录不能重试推送");
      await this.guard();
      await this.fetch();
      const head = (await this.git(["rev-parse", "HEAD"])).trim(),
        remote = (await this.git(["rev-parse", "FETCH_HEAD"])).trim();
      if (head !== job.sha)
        throw new CmsError(409, "HEAD 与失败记录不一致，需要人工核查");
      if (remote !== job.sha) {
        try {
          await this.git(["merge-base", "--is-ancestor", remote, job.sha]);
        } catch {
          throw new CmsError(409, "远端分叉，不能自动重试");
        }
        await this.git([
          "push",
          "origin",
          `${job.sha}:refs/heads/${this.config().branch}`,
        ]);
      }
      await this.settle(job);
      job.state = "pushed";
      job.deployment =
        this.config().cloudflare?.token || process.env.CLOUDFLARE_API_TOKEN
          ? "等待构建"
          : "未配置";
      job.error = undefined;
      await this.state.set("job", id, job);
      return job;
    });
  }
  async reconcile() {
    for (const job of this.state.all<Job>("job"))
      if (["validating", "committing", "pushing"].includes(job.state)) {
        job.state = job.sha ? "needs-review" : "failed";
        job.error = "后台在任务执行期间退出；请核查后重试，不会自动重复推送";
        await this.state.set("job", job.id, job);
      }
  }
  async deployment(job: Job) {
    const c = this.config().cloudflare;
    const token = process.env.CLOUDFLARE_API_TOKEN || c?.token,
      account = process.env.CLOUDFLARE_ACCOUNT_ID || c?.account,
      project = process.env.CLOUDFLARE_PROJECT_NAME || c?.project;
    if (!token || !account || !project || !job.sha) return { status: "未配置" };
    try {
      const r = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/pages/projects/${encodeURIComponent(project)}/deployments?per_page=25`,
        {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(15000),
        },
      );
      const data: any = await r.json();
      if (!r.ok || !data.success) throw Error();
      const d = data.result.find(
        (d: any) =>
          d.deployment_trigger?.metadata?.commit_hash === job.sha &&
          d.environment === "production",
      );
      const status = d
        ? d.latest_stage?.status === "success"
          ? d.latest_stage?.name === "deploy"
            ? "部署成功"
            : "正在构建"
          : {
              failure: "部署失败",
              active: "正在构建",
              idle: "等待构建",
              canceled: "部署取消",
            }[d.latest_stage?.status as string] || "状态未知"
        : "等待部署记录";
      job.deployment = status;
      await this.state.set("job", job.id, job);
      return { status };
    } catch {
      job.deployment = "无法查询部署状态，请检查 Cloudflare 配置或网络";
      await this.state.set("job", job.id, job);
      return { status: job.deployment };
    }
  }
}
