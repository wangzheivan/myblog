import type { FastifyInstance } from "fastify";
import { promises as fs } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { GitService, command } from "./git.js";
import { Content } from "./content.js";
import { State } from "./state.js";
import { CmsError, type Change } from "../shared/types.js";
import { safePath, digest, hash } from "./files.js";
import { parse, update } from "./frontmatter.js";
import { urlMap } from "./urls.js";
const fileSchema = z
  .object({
    path: z.string().max(500),
    expected: z.string().nullable(),
    fields: z
      .object({
        title: z.string().max(500).optional(),
        slug: z.string().max(250).optional(),
        description: z.string().max(10000).optional(),
        author: z.string().max(500).optional(),
        draft: z.boolean().optional(),
        featured: z.boolean().optional(),
        categories: z
          .union([z.string(), z.array(z.string()).max(200)])
          .optional(),
        tags: z.union([z.string(), z.array(z.string()).max(500)]).optional(),
        series: z.union([z.string(), z.array(z.string()).max(100)]).optional(),
        date: z.union([z.string(), z.number()]).optional(),
        lastmod: z.union([z.string(), z.number()]).optional(),
        cover: z.string().max(2000).optional(),
        weight: z.number().nullable().optional(),
      })
      .catchall(z.unknown()),
    body: z.string().max(5e6),
    confirmUrlChange: z.boolean().optional(),
  })
  .strict();
export function registerContentRoutes(
  app: FastifyInstance,
  {
    content,
    git,
    state,
    root,
  }: { content: Content; git: GitService; state: State; root: string },
) {
  app.get("/api/articles", async () => {
    const articles = await content.articles();
    try {
      const urls = urlMap(
        await command(git.hugo, ["list", "all", "--source", root], root),
      );
      for (const a of articles) a.url = urls.get(a.path);
    } catch {
      /* Invalid site config must not prevent editing articles to repair it. */
    }
    for (const article of articles)
      article.pending = !!state.get("change", article.path);
    return articles;
  });
  app.get("/api/article", async (req) =>
    content.read(z.string().parse((req.query as any).path)),
  );
  app.post("/api/article", async (req) =>
    content.save(fileSchema.parse(req.body)),
  );
  app.post("/api/articles/plan", async (req) => {
    const body = z
      .object({
        items: z
          .array(
            z.object({
              path: z.string().startsWith("content/posts/"),
              expected: z.string(),
            }),
          )
          .min(1)
          .max(500),
        fields: z
          .object({
            categories: z.array(z.string()).optional(),
            tags: z.array(z.string()).optional(),
            series: z.string().optional(),
          })
          .strict(),
      })
      .parse(req.body);
    const changes = [];
    for (const item of body.items) {
      const article = await content.read(item.path);
      if (article.hash !== item.expected)
        throw new CmsError(409, "文章已变化，请刷新列表");
      const patch: any = { ...body.fields, lastmod: new Date().toISOString() };
      if (patch.series !== undefined && Array.isArray(article.fields.series))
        patch.series = patch.series ? [patch.series] : [];
      changes.push({
        path: item.path,
        expected: item.expected,
        raw: update(parse(article.raw!), patch),
      });
    }
    const id = randomUUID();
    await state.set("plan", id, { changes });
    return { id, changes };
  });
  app.post("/api/article/copy", async (req) => {
    const b = z
      .object({
        path: z.string().startsWith("content/posts/"),
        expected: z.string(),
      })
      .parse(req.body);
    return content.copy(b.path, b.expected);
  });
  app.post("/api/article/delete", async (req) => {
    const b = z
      .object({
        path: z.string().startsWith("content/posts/"),
        expected: z.string(),
      })
      .parse(req.body);
    return content.remove(b.path, b.expected);
  });
  app.post("/api/import/parse", async (req) => {
    const b = z
      .object({
        raw: z.string().max(5e6),
        name: z.string().regex(/\.(md|markdown)$/i),
      })
      .parse(req.body);
    const p = parse(b.raw);
    return { fields: p.fields, body: p.body, format: p.format, name: b.name };
  });
  app.get("/api/trash", async () =>
    state.all<any>("trash").map(({ entries, ...r }) => ({
      ...r,
      paths: entries.map((e: any) => e.path),
    })),
  );
  app.post("/api/trash/restore", async (req) =>
    content.restoreTrash(
      z.object({ id: z.string().uuid() }).parse(req.body).id,
    ),
  );
  app.post("/api/trash/purge", async (req) => {
    await state.remove(
      "trash",
      z.object({ id: z.string().uuid() }).parse(req.body).id,
    );
    return { ok: true };
  });
  app.get(
    "/api/draft",
    async (req) =>
      state.get("draft", z.string().parse((req.query as any).path)) || null,
  );
  app.post("/api/draft", async (req) => {
    const b = z
      .object({
        path: z.string(),
        baseHash: z.string().nullable(),
        fields: z
          .object({
            title: z.string().max(500).optional(),
            slug: z.string().max(250).optional(),
            description: z.string().max(10000).optional(),
            author: z.string().max(500).optional(),
            draft: z.boolean().optional(),
            featured: z.boolean().optional(),
            categories: z
              .union([z.string(), z.array(z.string()).max(200)])
              .optional(),
            tags: z
              .union([z.string(), z.array(z.string()).max(500)])
              .optional(),
            series: z
              .union([z.string(), z.array(z.string()).max(100)])
              .optional(),
            date: z.union([z.string(), z.number()]).optional(),
            lastmod: z.union([z.string(), z.number()]).optional(),
            cover: z.string().max(2000).optional(),
            weight: z.number().nullable().optional(),
          })
          .catchall(z.unknown()),
        body: z.string().max(5e6),
      })
      .parse(req.body);
    await safePath(root, b.path);
    await state.set("draft", b.path, {
      ...b,
      updated: new Date().toISOString(),
    });
    return { ok: true };
  });
  app.post("/api/draft/discard", async (req) => {
    await state.remove(
      "draft",
      z.object({ path: z.string() }).parse(req.body).path,
    );
    return { ok: true };
  });
  app.get("/api/taxonomy/:kind", async (req) =>
    content.taxonomy((req.params as any).kind),
  );
  app.post("/api/taxonomy/:kind", async (req) =>
    git.lock.run(async () => {
      const kind = z
          .enum(["categories", "tags", "series"])
          .parse((req.params as any).kind),
        b = z
          .object({
            name: z.string().trim().min(1).max(100),
            description: z.string().max(3000).default(""),
          })
          .parse(req.body);
      return content.createTerm(kind, b.name, b.description);
    }),
  );
  app.post("/api/taxonomy/:kind/plan", async (req) => {
    const b = z
      .object({ from: z.string(), to: z.string().max(100) })
      .parse(req.body);
    const plan = await content.taxonomyPlan(
      (req.params as any).kind,
      b.from,
      b.to,
    );
    const id = randomUUID();
    await state.set("plan", id, plan);
    return { id, ...plan };
  });
  app.post("/api/plan/apply", async (req) =>
    content.applyPlan(z.object({ id: z.string().uuid() }).parse(req.body).id),
  );
  app.post("/api/taxonomy/metadata", async (req) =>
    git.lock.run(async () => {
      const b = z
        .object({
          path: z
            .string()
            .regex(/^content\/(categories|tags|series)\/.+\/_index\.md$/),
          expected: z.string(),
          description: z.string(),
          cover: z.string().optional(),
        })
        .parse(req.body);
      const a = await content.read(b.path);
      await content.write(
        b.path,
        update(parse(a.raw!), {
          description: b.description,
          ...(b.cover ? { cover: b.cover } : {}),
        }),
        b.expected,
      );
      return { ok: true };
    }),
  );
  app.get("/api/media", async () => content.media());
  app.post("/api/media", async (req) => {
    const part = await req.file();
    if (!part) throw new CmsError(400, "请选择图片");
    const bytes = await part.toBuffer();
    if (part.file.truncated) throw new CmsError(413, "图片太大");
    return content.upload(part.filename, bytes);
  });
  app.post("/api/media/delete", async (req) =>
    git.lock.run(async () => {
      const b = z
        .object({
          path: z.string().startsWith("static/uploads/"),
          expected: z.string(),
          confirmed: z.literal(true),
        })
        .parse(req.body);
      const file = await safePath(root, b.path);
      if ((await digest(file)) !== b.expected)
        throw new CmsError(409, "图片已变化");
      const id = randomUUID();
      await state.set("trash", id, {
        id,
        created: new Date().toISOString(),
        title: b.path,
        entries: [
          {
            path: b.path,
            data: (await fs.readFile(file)).toString("base64"),
            hash: b.expected,
          },
        ],
      });
      await content.erase(b.path, b.expected, id);
      return { ok: true };
    }),
  );
  app.get("/media/*", async (req, reply) => {
    const rel = z.string().parse((req.params as any)["*"]);
    if (
      !rel.startsWith("uploads/") &&
      !rel.startsWith("bundle/") &&
      !rel.startsWith("images/")
    )
      throw new CmsError(404, "资源不存在");
    const p = rel.startsWith("bundle/")
      ? "content/posts/" + rel.slice(7)
      : "static/" + rel;
    const file = await safePath(root, p, !rel.startsWith("images/"));
    const ext = path.extname(file).toLowerCase(),
      mime: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".webp": "image/webp",
        ".svg": "image/svg+xml",
      };
    if (!mime[ext]) throw new CmsError(400, "资源类型不支持");
    return reply
      .header("Content-Security-Policy", "sandbox; default-src 'none'")
      .type(mime[ext])
      .send(await fs.readFile(file));
  });
}
