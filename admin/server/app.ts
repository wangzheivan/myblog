import Fastify from "fastify";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { registerContentRoutes } from "./content-routes.js";
import { accessPolicy } from "./access.js";
import { State } from "./state.js";
import { GitService, command } from "./git.js";
import { Content } from "./content.js";
import { atomic, safePath, walk, digest, hash } from "./files.js";
import { parse, patchToml } from "./frontmatter.js";
import {
  CmsError,
  type Config,
  type Job,
  type Change,
} from "../shared/types.js";
const configSchema = z
  .object({
    repository: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
    branch: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9_/-]*$/)
      .refine((s) => !s.includes("..") && !s.includes("//")),
    name: z
      .string()
      .min(1)
      .max(100)
      .refine((s) => !/[\r\n<>]/.test(s)),
    email: z.string().email(),
    token: z.string().min(10).max(500),
  })
  .strict();
export async function createApp(
  dataDir: string,
  options: {
    root?: string;
    config?: Config;
    clientDir?: string;
    hugo?: string;
  } = {},
) {
  const access = accessPolicy();
  const data = path.resolve(dataDir);
  await fs.mkdir(data, { recursive: true, mode: 0o700 });
  await fs.access(data, fs.constants.W_OK);
  const state = await State.open(data),
    configFile = path.join(data, "config.json");
  let config = options.config;
  if (!config)
    try {
      config = JSON.parse(await fs.readFile(configFile, "utf8"));
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
  const root = options.root || path.join(data, "repo");
  let ready = false;
  try {
    await fs.access(path.join(root, ".git"));
    ready = !!config;
  } catch {}
  const git = new GitService(
    root,
    data,
    state,
    () => {
      if (!config) throw new CmsError(409, "请先初始化");
      return config;
    },
    options.hugo,
  );
  const content = new Content(root, data, state, git);
  await git.reconcile();
  const app = Fastify({
    logger: false,
    bodyLimit: 22 * 1024 * 1024,
    requestTimeout: 120000,
  });
  await app.register(cookie);
  await app.register(multipart, {
    limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  });
  const sessions = new Map<string, { csrf: string; expires: number }>();
  let initializing = false;
  const redact = (message: string) => {
    let out = message;
    for (const secret of [
      config?.token,
      config?.cloudflare?.token,
      process.env.CLOUDFLARE_API_TOKEN,
    ])
      if (secret) out = out.split(secret).join("[REDACTED]");
    return out.replace(/https:\/\/[^\s/@]+:[^\s/@]+@/g, "https://[REDACTED]@");
  };
  app.setErrorHandler((error: any, _req, reply) => {
    const status =
      error instanceof z.ZodError
        ? 400
        : error.statusCode || (error.code === "ENOENT" ? 404 : 500);
    reply.status(status).send({
      error:
        error instanceof z.ZodError
          ? "输入格式不正确：" +
            error.issues
              .map((i: any) => i.path.join(".") + " " + i.message)
              .join("；")
          : redact(
              (
                {
                  EACCES: "文件权限不足，请检查数据卷权限",
                  EPERM: "操作权限不足",
                  ENOSPC: "磁盘空间不足，文件未能保存",
                  ENOTDIR: "目标路径的父级不是目录",
                } as Record<string, string>
              )[error.code] ||
                error.message ||
                "操作失败",
            ),
    });
  });
  app.addHook("onRequest", async (req, reply) => {
    const host = req.headers.host || "";
    access.host(host);
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("Cache-Control", "no-store");
    if (req.url.startsWith("/preview/")) {
      reply.header(
        "Content-Security-Policy",
        "sandbox allow-scripts; default-src 'self' data: blob: 'unsafe-inline'; connect-src 'none'; frame-ancestors 'self'",
      );
      return;
    }
    if (req.url === "/health") return;
    const origin = req.headers.origin;
    access.origin(host, origin, req.protocol);
    if (req.headers["sec-fetch-site"] === "cross-site")
      throw new CmsError(403, "拒绝跨站请求");
    if (req.url.startsWith("/api/") && req.url !== "/api/session") {
      const session = sessions.get(req.cookies.cms_session || "");
      if (!session || session.expires < Date.now())
        throw new CmsError(401, "本地会话已过期，请刷新页面");
      if (!["GET", "HEAD"].includes(req.method)) {
        const received = String(req.headers["x-csrf-token"] || "");
        if (
          received.length !== session.csrf.length ||
          !timingSafeEqual(Buffer.from(received), Buffer.from(session.csrf))
        )
          throw new CmsError(403, "CSRF 校验失败");
      }
      if (!ready && !["/api/setup", "/api/system"].includes(req.url))
        throw new CmsError(409, "请先完成初始化");
    }
  });
  app.get("/health", async () => ({ ok: true, initialized: ready }));
  app.get("/api/session", async (req, reply) => {
    let id = req.cookies.cms_session,
      session = id ? sessions.get(id) : undefined;
    if (!session || session.expires < Date.now()) {
      for (const [key, s] of sessions)
        if (s.expires < Date.now()) sessions.delete(key);
      if (sessions.size > 1000) throw new CmsError(429, "会话过多");
      id = randomBytes(32).toString("hex");
      session = {
        csrf: randomBytes(32).toString("hex"),
        expires: Date.now() + 24 * 3600000,
      };
      sessions.set(id, session);
    }
    reply.setCookie("cms_session", id!, {
      httpOnly: true,
      sameSite: "strict",
      path: "/",
    });
    return { csrf: session.csrf, initialized: ready, initializing };
  });
  app.post("/api/setup", async (req) => {
    if (ready || initializing) throw new CmsError(409, "已初始化或正在初始化");
    const next = configSchema.parse(req.body);
    initializing = true;
    try {
      config = next;
      await atomic(configFile, JSON.stringify(config));
      await git.initialize(next);
      ready = true;
      return { ok: true };
    } catch (e) {
      config = undefined;
      await fs.rm(configFile, { force: true });
      throw e;
    } finally {
      initializing = false;
    }
  });
  app.get("/api/system", async () => {
    const tool = async (bin: string, args: string[]) => {
      try {
        return (await command(bin, args, data)).trim();
      } catch {
        return "不可用";
      }
    };
    return {
      initialized: ready,
      repository: config?.repository,
      branch: config?.branch,
      name: config?.name,
      email: config?.email,
      node: process.version,
      git: await tool("git", ["--version"]),
      hugo: await tool(git.hugo, ["version"]),
      dataDirectory: data,
      autoPublish: false,
      cloudflareConfigured: !!(
        config?.cloudflare?.token || process.env.CLOUDFLARE_API_TOKEN
      ),
      autoSaveSeconds: config?.autoSaveSeconds || 15,
    };
  });
  app.post("/api/system", async (req) => {
    const body = z
      .object({
        token: z.string().min(10).optional(),
        autoSaveSeconds: z.number().int().min(5).max(300).optional(),
        cloudflare: z
          .object({
            token: z.string().min(10),
            account: z.string().regex(/^[a-f0-9]{32}$/i),
            project: z.string().regex(/^[a-z0-9-]+$/),
          })
          .optional(),
      })
      .strict()
      .parse(req.body);
    config = { ...config!, ...body };
    await atomic(configFile, JSON.stringify(config));
    return { ok: true };
  });
  app.post("/api/auth/check", async () => {
    try {
      const response = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${config!.token}`,
          Accept: "application/vnd.github+json",
        },
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok)
        return {
          ok: false,
          message: "GitHub 身份验证失败，请检查 Token 是否有效或过期",
        };
      const user: any = await response.json();
      return {
        ok: true,
        message: `GitHub 已验证：${user.login}；实际推送仍受仓库权限和分支保护限制`,
      };
    } catch {
      return { ok: false, message: "无法连接 GitHub，请检查网络" };
    }
  });
  registerContentRoutes(app, { content, git, state, root });
  app.get("/api/changes", async () => state.all("change"));
  app.get("/api/git", async () => git.status());
  app.post("/api/sync", async () => git.sync());
  app.get("/api/diff", async (req) => {
    const rel = z.string().parse((req.query as any).path);
    await safePath(root, rel);
    let diff = await git.git(["diff", "HEAD", "--", rel]);
    if (!diff) {
      const c = state.get<Change>("change", rel);
      if (c?.baseHash === null)
        diff =
          "新文件：" +
          rel +
          "\n" +
          (/\.(md|toml|markdown)$/.test(rel)
            ? await fs.readFile(await safePath(root, rel), "utf8")
            : "二进制资源");
    }
    return { diff: redact(diff) };
  });
  app.post("/api/publish", async (req) => {
    const b = z
      .object({ paths: z.array(z.string()).min(1).max(500) })
      .parse(req.body);
    return git.publish([...new Set(b.paths)]);
  });
  app.get("/api/jobs", async () =>
    state.all<Job>("job").map((j) => ({
      ...j,
      error: j.error ? redact(j.error) : undefined,
      logs: j.logs.map(redact),
    })),
  );
  app.post("/api/jobs/:id/retry", async (req) =>
    git.retry(
      z
        .string()
        .uuid()
        .parse((req.params as any).id),
    ),
  );
  app.post("/api/jobs/:id/deployment", async (req) => {
    const job = state.get<Job>(
      "job",
      z
        .string()
        .uuid()
        .parse((req.params as any).id),
    );
    if (!job) throw new CmsError(404, "记录不存在");
    return git.deployment(job);
  });
  app.get("/api/history", async (req) => {
    const rel = z.string().parse((req.query as any).path);
    await safePath(root, rel);
    return {
      log: await git.git(["log", "-20", "--format=%H %aI %s", "--", rel]),
    };
  });
  app.post("/api/history/restore", async (req) =>
    git.lock.run(async () => {
      const b = z
        .object({
          path: z
            .string()
            .startsWith("content/posts/")
            .regex(/\.(md|markdown)$/),
          sha: z.string().regex(/^[a-f0-9]{40}$/),
          expected: z.string().nullable(),
        })
        .parse(req.body);
      await safePath(root, b.path);
      const raw = await git.git(["show", `${b.sha}:${b.path}`]);
      parse(raw);
      await content.write(b.path, raw, b.expected);
      return { ok: true };
    }),
  );
  app.get("/api/check", async () => content.check());
  app.post("/api/preview", async () =>
    git.lock.run(async () => {
      const changes = state.all<Change>("change"),
        snapshot = await git.snapshot(changes);
      const target = path.join(data, "preview-" + randomUUID());
      try {
        await git.build(snapshot.repo, target, true);
        const list = await command(
          git.hugo,
          ["list", "all", "--source", snapshot.repo],
          snapshot.repo,
          { HUGO_BASEURL: "/preview/" },
        );
        const old = state.get<string>("meta", "preview");
        await state.set("meta", "preview", target);
        if (old) await fs.rm(old, { recursive: true, force: true });
        return { url: "/preview/", list };
      } catch (e) {
        await fs.rm(target, { recursive: true, force: true });
        throw e;
      } finally {
        await fs.rm(snapshot.temp, { recursive: true, force: true });
      }
    }),
  );
  app.get("/preview/*", async (req, reply) => {
    const dir = state.get<string>("meta", "preview");
    if (!dir) throw new CmsError(404, "请先生成 Hugo 预览");
    let rel = (req.params as any)["*"] || "index.html";
    if (rel.endsWith("/")) rel += "index.html";
    const file = await safePath(dir, rel, false);
    const ext = path.extname(file);
    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css",
      ".js": "application/javascript",
      ".json": "application/json",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".webp": "image/webp",
      ".jpg": "image/jpeg",
      ".woff2": "font/woff2",
      ".xml": "application/xml",
    };
    return reply
      .type(mime[ext] || "application/octet-stream")
      .send(await fs.readFile(file));
  });
  app.get("/api/settings", async () => content.settings());
  app.post("/api/settings", async (req) =>
    git.lock.run(async () => {
      const b = z
        .object({
          path: z.enum([
            "config/_default/hugo.toml",
            "config/_default/languages.zh-cn.toml",
            "config/_default/params.toml",
            "config/_default/menus.zh-cn.toml",
          ]),
          expected: z.string(),
          patch: z.record(z.string(), z.unknown()).optional(),
          raw: z.string().optional(),
        })
        .parse(req.body);
      const file = await safePath(root, b.path),
        raw = await fs.readFile(file, "utf8");
      if (b.raw !== undefined) {
        const TOML = await import("@iarna/toml");
        TOML.parse(b.raw);
        await content.write(b.path, b.raw, b.expected);
      } else {
        const permitted: Record<string, string[]> = {
          "hugo.toml": ["title"],
          "languages.zh-cn.toml": ["title"],
          "params.toml": ["description", "favicon", "mainSections"],
        };
        if (
          Object.keys(b.patch || {}).some(
            (k) => !permitted[path.basename(b.path)]?.includes(k),
          )
        )
          throw new CmsError(400, "该字段请通过高级源码编辑");
        await content.write(b.path, patchToml(raw, b.patch || {}), b.expected);
      }
      return { ok: true };
    }),
  );
  app.get("/api/settings/raw", async (req) => {
    const rel = z
      .enum([
        "config/_default/hugo.toml",
        "config/_default/languages.zh-cn.toml",
        "config/_default/params.toml",
        "config/_default/menus.zh-cn.toml",
      ])
      .parse((req.query as any).path);
    const raw = await fs.readFile(await safePath(root, rel), "utf8");
    return { path: rel, hash: hash(raw), raw };
  });
  app.get("/api/transactions", async () =>
    state.all<any>("transaction").map((t) => ({
      id: t.id,
      created: t.created,
      paths: t.entries.map((e: any) => e.path),
    })),
  );
  app.post("/api/transactions/recover", async (req) =>
    git.lock.run(() =>
      content.recoverTransaction(
        z.object({ id: z.string().uuid() }).parse(req.body).id,
      ),
    ),
  );
  app.post("/api/backup", async () => content.backup());
  app.get("/api/backups", async () => {
    const entries = await walk(data, "backups");
    return entries
      .filter((p) => p.endsWith(".json"))
      .map((p) => ({ id: path.basename(p, ".json") }));
  });
  app.post("/api/backups/plan", async (req) => {
    const b = z.object({ id: z.string().uuid() }).parse(req.body);
    const plan = await content.backupPlan(b.id),
      id = randomUUID();
    await state.set("plan", id, plan);
    return { id, ...plan };
  });
  const client =
    options.clientDir || fileURLToPath(new URL("../client/", import.meta.url));
  try {
    await fs.access(path.join(client, "index.html"));
    await app.register(fastifyStatic, {
      root: client,
      prefix: "/",
      index: ["index.html"],
    });
  } catch {}
  app.setNotFoundHandler((_req, reply) =>
    reply.status(404).send({ error: "资源不存在" }),
  );
  let syncing = false;
  const timer = setInterval(() => {
    if (!ready || git.busy || syncing) return;
    syncing = true;
    void git
      .sync()
      .catch((e) =>
        state.set("meta", "sync", {
          error: redact(e.message),
          time: new Date().toISOString(),
        }),
      )
      .finally(() => {
        syncing = false;
      });
  }, 60000);
  timer.unref();
  app.get("/api/sync-status", async () => state.get("meta", "sync") || null);
  let querying = false;
  const deploymentTimer = setInterval(() => {
    if (!ready || querying) return;
    querying = true;
    void (async () => {
      for (const job of state
        .all<Job>("job")
        .filter(
          (j) =>
            j.state === "pushed" &&
            j.sha &&
            ![
              "部署成功",
              "部署失败",
              "部署取消",
              "未配置",
              "查询超时，请手动刷新",
            ].includes(j.deployment || ""),
        )
        .slice(0, 5)) {
        if (Date.now() - Date.parse(job.created) > 15 * 60000) {
          job.deployment = "查询超时，请手动刷新";
          await state.set("job", job.id, job);
        } else await git.deployment(job);
      }
    })().finally(() => {
      querying = false;
    });
  }, 30000);
  deploymentTimer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
    clearInterval(deploymentTimer);
  });
  return { app, git, content, state };
}
