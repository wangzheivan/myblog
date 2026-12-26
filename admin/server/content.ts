import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import TOML from "@iarna/toml";
import { atomic, safePath, digest, hash, walk, allowed } from "./files.js";
import { parse, update, values } from "./frontmatter.js";
import { CmsError, type Article, type Change } from "../shared/types.js";
import { GitService, command } from "./git.js";
import { urlMap } from "./urls.js";
import { State } from "./state.js";
export class Content {
  constructor(
    readonly root: string,
    readonly data: string,
    readonly state: State,
    readonly git: GitService,
  ) {}
  async read(rel: string): Promise<Article> {
    const file = await safePath(this.root, rel);
    if (!/\.(md|markdown)$/i.test(rel))
      throw new CmsError(400, "请选择 Markdown 文件");
    const raw = await fs.readFile(file, "utf8"),
      parsed = parse(raw);
    return {
      path: rel,
      hash: hash(raw),
      fields: parsed.fields,
      body: parsed.body,
      raw,
      format: parsed.format,
      bundle: /\/index\.(md|markdown)$/i.test(rel),
    };
  }
  async articles() {
    const paths = (await walk(this.root, "content/posts")).filter(
      (p) =>
        /\.(md|markdown)$/i.test(p) && !/(^|\/)_index\.(md|markdown)$/i.test(p),
    );
    return Promise.all(
      paths.map(async (p) => {
        try {
          const a = await this.read(p);
          return a;
        } catch (e: any) {
          return {
            path: p,
            hash: "",
            fields: { title: path.basename(p) },
            format: "invalid",
            bundle: false,
            error: e.message,
          } as Article;
        }
      }),
    );
  }
  private activeTransaction: string | undefined;
  private assertWritable() {
    if (
      this.state
        .all<any>("transaction")
        .some((t) => t.id !== this.activeTransaction)
    )
      throw new CmsError(409, "存在未完成批量操作，请先在系统设置恢复");
  }
  async write(
    rel: string,
    raw: string | Buffer,
    expected: string | null,
    group = rel,
  ) {
    this.assertWritable();
    const file = await safePath(this.root, rel),
      before = await digest(file);
    if (before !== expected)
      throw new CmsError(409, "文件已被其他操作修改，请重新加载或比较恢复草稿");
    if (hash(raw) === before) return before;
    // Write-ahead tracking makes a crash between disk write and DB update fail closed.
    const prior = this.state.get<Change>("change", rel);
    await this.state.set("change", rel, {
      path: rel,
      hash: hash(raw),
      baseHash: prior ? prior.baseHash : before,
      group: prior?.group || group,
    });
    await atomic(file, raw);
    return hash(raw);
  }
  async erase(rel: string, expected: string | null, group: string) {
    this.assertWritable();
    const file = await safePath(this.root, rel);
    if ((await digest(file)) !== expected)
      throw new CmsError(409, "文件已变化");
    await this.git.group([rel], group);
    const prior = this.state.get<Change>("change", rel),
      baseline = prior ? prior.baseHash : expected;
    await this.state.set("change", rel, {
      path: rel,
      hash: null,
      baseHash: baseline,
      group,
    });
    await fs.rm(file, { force: true });
    if (
      baseline === null &&
      !(await this.git.git(["ls-tree", "HEAD", "--", rel])).trim()
    )
      await this.state.remove("change", rel);
  }
  async save(input: {
    path: string;
    expected: string | null;
    fields: Record<string, any>;
    body: string;
    confirmUrlChange?: boolean;
  }) {
    return this.git.lock.run(async () => {
      const { path: rel, expected } = input;
      if (
        !rel.startsWith("content/posts/") ||
        !rel.match(/\.(md|markdown)$/i) ||
        /\/_index\./i.test(rel)
      )
        throw new CmsError(400, "文章必须位于 content/posts 下且不能是栏目页");
      const file = await safePath(this.root, rel),
        existing =
          expected === null ? null : parse(await fs.readFile(file, "utf8"));
      if (expected === null && (await digest(file)) !== null)
        throw new CmsError(409, "文章路径已存在");
      if (!String(input.fields.title || existing?.fields.title || "").trim())
        throw new CmsError(422, "标题不能为空");
      const patch = { ...input.fields };
      for (const field of ["date", "lastmod"])
        if (
          existing?.fields[field] instanceof Date &&
          typeof patch[field] === "string"
        ) {
          const parsed = new Date(patch[field]);
          if (!Number.isNaN(parsed.getTime())) patch[field] = parsed;
        }

      if (!existing) {
        patch.draft = patch.draft ?? true;
        patch.date = patch.date || new Date().toISOString();
        patch.author = patch.author || "Ivan";
        patch.cover = patch.cover || "/images/tech-cover.svg";
      }
      if (
        existing &&
        ["slug", "url", "aliases"].some(
          (k) => k in patch && !isDeepStrictEqual(existing.fields[k], patch[k]),
        ) &&
        !input.confirmUrlChange
      )
        throw new CmsError(409, "修改这些字段可能改变文章 URL，请确认后保存");
      if (patch.slug && /[\/\\?#\0]/.test(patch.slug))
        throw new CmsError(422, "slug 不能包含路径分隔符或查询字符");
      const all = await this.articles();
      if (
        patch.slug &&
        (!existing || patch.slug !== existing.fields.slug) &&
        all.some((a) => a.path !== rel && a.fields.slug === patch.slug)
      )
        throw new CmsError(409, "slug 已被其他文章使用");
      if (
        patch.cover !== undefined &&
        (!existing || patch.cover !== existing.fields.cover)
      )
        patch.image = patch.cover;
      const base = existing || parse("");
      let raw = update(base, patch, input.body);
      if (existing && raw === base.raw) return this.read(rel);
      patch.lastmod =
        existing?.fields.lastmod instanceof Date
          ? new Date()
          : new Date().toISOString();
      raw = update(base, patch, input.body);
      await this.write(rel, raw, expected);
      return this.read(rel);
    });
  }
  async copy(rel: string, expected: string) {
    return this.git.lock.run(async () => {
      const article = await this.read(rel);
      if (article.hash !== expected) throw new CmsError(409, "文章已变化");
      const suffix = "-copy-" + randomUUID().slice(0, 8),
        group = randomUUID();
      const destination = article.bundle
        ? path.posix.dirname(rel) + suffix + "/index.md"
        : rel.replace(/\.(md|markdown)$/i, suffix + ".md");
      const raw = update(parse(article.raw!), {
        title: String(article.fields.title) + "（副本）",
        slug:
          String(
            article.fields.slug || path.posix.basename(path.posix.dirname(rel)),
          ) + suffix,
        ...(article.fields.url ? { url: "" } : {}),
        ...(article.fields.aliases ? { aliases: [] } : {}),
        draft: true,
        date: new Date().toISOString(),
        lastmod: new Date().toISOString(),
      });
      await this.write(destination, raw, null, group);
      if (article.bundle)
        for (const resource of await walk(this.root, path.posix.dirname(rel))) {
          if (resource === rel) continue;
          const target =
            path.posix.dirname(destination) +
            resource.slice(path.posix.dirname(rel).length);
          await this.write(
            target,
            await fs.readFile(await safePath(this.root, resource)),
            null,
            group,
          );
        }
      return this.read(destination);
    });
  }
  async remove(rel: string, expected: string) {
    return this.git.lock.run(async () => {
      const article = await this.read(rel);
      if (article.hash !== expected) throw new CmsError(409, "文件已变化");
      const group = randomUUID(),
        paths = article.bundle
          ? await walk(this.root, path.posix.dirname(rel))
          : [rel];
      if (article.bundle) {
        const resources = new Set(paths.filter((p) => p !== rel)),
          directory = path.posix.dirname(rel);
        let publicPath = "";
        try {
          const urls = urlMap(
            await command(
              this.git.hugo,
              ["list", "all", "--source", this.root],
              this.root,
            ),
          );
          const url = urls.get(rel);
          if (url) publicPath = new URL(url).pathname;
        } catch {}
        for (const other of (await this.articles()).filter(
          (a) => a.path !== rel,
        )) {
          const refs = [
            ...String(other.body || "").matchAll(
              /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
            ),
          ]
            .map((m) => m[1])
            .concat(values(other.fields.image), values(other.fields.cover));
          for (const ref of refs) {
            let decoded: string;
            try {
              decoded = decodeURIComponent(ref.split(/[?#]/)[0]);
            } catch {
              continue;
            }
            const local = path.posix.normalize(
              path.posix.join(path.posix.dirname(other.path), decoded),
            );
            const absolute =
              publicPath &&
              [...resources].some((p) => {
                const resourceUrl = publicPath + p.slice(directory.length + 1);
                return (
                  decoded.endsWith(resourceUrl) ||
                  decodeURIComponent(resourceUrl) === decoded
                );
              });
            if (resources.has(local) || absolute)
              throw new CmsError(
                409,
                "Bundle 资源被其他文章引用，请先调整引用：" + other.path,
              );
          }
        }
      }
      const entries = [];
      for (const p of paths) {
        const file = await safePath(this.root, p);
        entries.push({
          path: p,
          data: (await fs.readFile(file)).toString("base64"),
          hash: await digest(file),
        });
      }
      const record = {
        id: group,
        created: new Date().toISOString(),
        title: article.fields.title,
        entries,
      };
      await this.state.set("trash", group, record);
      for (const e of entries) {
        await this.erase(e.path, e.hash, group);
      }
      return { id: group };
    });
  }
  async restoreTrash(id: string) {
    return this.git.lock.run(async () => {
      const record = this.state.get<any>("trash", id);
      if (!record) throw new CmsError(404, "回收记录不存在");
      for (const e of record.entries)
        if ((await digest(await safePath(this.root, e.path))) !== null)
          throw new CmsError(409, `恢复路径已存在：${e.path}`);
      for (const e of record.entries) {
        const prior = this.state.get<Change>("change", e.path);
        await this.write(e.path, Buffer.from(e.data, "base64"), null, id);
        if (prior && prior.baseHash === e.hash)
          await this.state.remove("change", e.path);
      }
      await this.state.remove("trash", id);
      return { ok: true };
    });
  }
  async termFile(kind: string, name: string) {
    if (!["categories", "tags", "series"].includes(kind))
      throw new CmsError(400, "未知分类法");
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "ivan-term-"));
    try {
      await fs.mkdir(path.join(directory, "layouts"));
      await fs.writeFile(
        path.join(directory, "hugo.toml"),
        TOML.stringify({
          disableKinds: ["taxonomy", "term", "RSS", "sitemap"],
          params: { cmsTerm: name },
        }),
      );
      await fs.writeFile(
        path.join(directory, "layouts/home.html"),
        "{{ .Site.Params.cmsTerm | urlize | safeHTML }}",
      );
      await command(
        this.git.hugo,
        [
          "--source",
          directory,
          "--destination",
          path.join(directory, "out"),
          "--quiet",
        ],
        directory,
      );
      const slug = decodeURIComponent(
        (
          await fs.readFile(path.join(directory, "out/index.html"), "utf8")
        ).trim(),
      );
      if (!slug || slug.startsWith("/"))
        throw new CmsError(422, "此名称无法生成有效归档路径");
      const rel = `content/${kind}/${slug}/_index.md`;
      await safePath(this.root, rel);
      return rel;
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }
  async createTerm(kind: string, name: string, description: string) {
    if ((await this.taxonomy(kind)).some((t) => t.name === name))
      throw new CmsError(409, "此条目已存在");
    const rel = await this.termFile(kind, name);
    await this.write(
      rel,
      update(parse(""), { title: name, description }),
      null,
    );
    return { ok: true };
  }
  async taxonomy(kind: string) {
    if (!["categories", "tags", "series"].includes(kind))
      throw new CmsError(400, "未知分类法");
    const map = new Map<
      string,
      { name: string; count: number; paths: string[]; metadata?: Article }
    >();
    for (const a of await this.articles())
      for (const v of values(a.fields[kind])) {
        const term = map.get(v) || { name: v, count: 0, paths: [] };
        term.paths.push(a.path);
        term.count++;
        map.set(v, term);
      }
    for (const p of await walk(this.root, "content/" + kind))
      if (/\/_index\.md$/.test(p) && p !== `content/${kind}/_index.md`) {
        const a = await this.read(p),
          name = String(
            a.fields.title || path.posix.basename(path.posix.dirname(p)),
          );
        const term = map.get(name) || { name, count: 0, paths: [] };
        term.metadata = a;
        map.set(name, term);
      }
    return [...map.values()];
  }
  async taxonomyPlan(kind: string, from: string, to: string) {
    const terms = await this.taxonomy(kind),
      old = terms.find((t) => t.name === from);
    if (from === to) throw new CmsError(400, "新名称与原名称相同");
    if (old?.metadata && terms.some((t) => t.name === to && t.metadata))
      throw new CmsError(
        409,
        "两个条目都包含独立元数据，请先明确保留哪一个归档页，不能自动覆盖",
      );
    if (!old) throw new CmsError(404, "分类条目不存在");
    const changes = [];
    for (const p of old.paths) {
      const a = await this.read(p),
        was = values(a.fields[kind]),
        next = [
          ...new Set(was.map((x) => (x === from ? to : x)).filter(Boolean)),
        ];
      const field = Array.isArray(a.fields[kind]) ? next : next[0] || "";
      const raw = update(parse(a.raw!), { [kind]: field });
      changes.push({ path: p, expected: a.hash, raw });
    }
    if (to) {
      const destination = await this.termFile(kind, to);
      const source = old.metadata?.path || (await this.termFile(kind, from));
      const oldUrl =
        "/" +
        source.replace(/^content\//, "").replace(/\/_index\.md$/, "") +
        "/";
      const original = old.metadata ? parse(old.metadata.raw!) : parse("");
      const aliases = [
        ...new Set([
          ...values(original.fields.aliases),
          ...(source !== destination ? [oldUrl] : []),
        ]),
      ];
      const raw = update(original, {
        title: to,
        aliases,
        ...(original.fields.slug ? { slug: to } : {}),
      });
      if (destination === old.metadata?.path)
        changes.push({ path: destination, expected: old.metadata.hash, raw });
      else {
        if ((await digest(await safePath(this.root, destination))) !== null)
          throw new CmsError(409, "目标归档元数据文件已存在，不能自动覆盖");
        changes.push({ path: destination, expected: null, raw });
        if (old.metadata)
          changes.push({
            path: old.metadata.path,
            expected: old.metadata.hash,
            raw: null,
          });
      }
    } else if (old.metadata)
      changes.push({
        path: old.metadata.path,
        expected: old.metadata.hash,
        raw: null,
      });
    return {
      kind,
      from,
      to,
      changes,
      urlWarning:
        "分类名称变化会调整归档路径；重命名将为旧归档路径创建 Hugo aliases。自定义 URL 和导航仍需检查，删除可能导致旧链接失效。",
    };
  }
  async applyPlan(id: string) {
    return this.git.lock.run(async () => {
      this.assertWritable();
      const plan = this.state.get<any>("plan", id);
      if (!plan) throw new CmsError(404, "变更预览已失效");
      for (const c of plan.changes)
        if ((await digest(await safePath(this.root, c.path))) !== c.expected)
          throw new CmsError(409, "受影响文件已变化，请重新预览");
      const rollback = [];
      for (const c of plan.changes)
        rollback.push({
          path: c.path,
          data:
            c.expected === null
              ? null
              : (await fs.readFile(await safePath(this.root, c.path))).toString(
                  "base64",
                ),
        });
      await this.state.set("rollback", id, {
        id,
        created: new Date().toISOString(),
        entries: rollback,
      });
      const transaction = {
        id,
        created: new Date().toISOString(),
        entries: rollback.map((e) => {
          const c = plan.changes.find((c: any) => c.path === e.path);
          return {
            ...e,
            after:
              c.raw === null
                ? null
                : hash(c.binary ? Buffer.from(c.raw, "base64") : c.raw),
          };
        }),
        priorChanges: this.state.all<Change>("change"),
      };
      await this.state.set("transaction", id, transaction);
      this.activeTransaction = id;
      try {
        for (const c of plan.changes)
          if (c.raw === null) {
            await this.erase(c.path, c.expected, id);
          } else
            await this.write(
              c.path,
              c.binary ? Buffer.from(c.raw, "base64") : c.raw,
              c.expected,
              id,
            );
        await this.git.group(
          plan.changes.map((c: any) => c.path),
          id,
        );
        await this.state.remove("plan", id);
        await this.state.remove("transaction", id);
        return { ok: true };
      } catch (error) {
        try {
          await this.recoverTransaction(id);
        } catch {
          throw new CmsError(
            500,
            "批量写入未完成，恢复也遇到错误；已保留原始副本，请先在系统设置恢复",
          );
        }
        throw error;
      } finally {
        this.activeTransaction = undefined;
      }
    });
  }
  async recoverTransaction(id: string) {
    const transaction = this.state.get<any>("transaction", id);
    if (!transaction) throw new CmsError(404, "恢复记录不存在");
    for (const e of transaction.entries) {
      const current = await digest(await safePath(this.root, e.path));
      const before =
        e.data === null ? null : hash(Buffer.from(e.data, "base64"));
      if (current !== before && current !== e.after)
        throw new CmsError(
          409,
          "文件在批量操作后被外部修改，不能覆盖：" + e.path,
        );
    }
    for (const e of transaction.entries) {
      const target = await safePath(this.root, e.path);
      if (e.data === null) await fs.rm(target, { force: true });
      else await atomic(target, Buffer.from(e.data, "base64"));
    }
    for (const c of this.state.all<Change>("change"))
      await this.state.remove("change", c.path);
    for (const c of transaction.priorChanges)
      await this.state.set("change", c.path, c);
    await this.state.remove("transaction", id);
    return { ok: true };
  }
  async media() {
    const files = await walk(this.root, "static/uploads");
    const articles = await this.articles();
    const corpus = articles.map((a) => a.raw || "").join("\n");
    const media: any[] = await Promise.all(
      files
        .filter((p) => !p.endsWith(".gitkeep"))
        .map(async (p) => {
          const stat = await fs.stat(await safePath(this.root, p));
          const url = p.slice(6);
          return {
            path: p,
            url,
            size: stat.size,
            hash: await digest(await safePath(this.root, p)),
            reference: corpus.includes(url)
              ? "发现直接引用"
              : "未发现直接引用（相对路径或 Shortcode 需人工确认）",
          };
        }),
    );
    let urls = new Map<string, string>();
    try {
      urls = urlMap(
        await command(
          this.git.hugo,
          ["list", "all", "--source", this.root],
          this.root,
        ),
      );
    } catch {}
    for (const article of articles.filter((a) => a.bundle)) {
      const directory = path.posix.dirname(article.path);
      for (const p of await walk(this.root, directory)) {
        if (!/\.(png|jpe?g|webp|gif|svg)$/i.test(p)) continue;
        const file = await safePath(this.root, p),
          relative = p.slice(directory.length + 1),
          publicUrl = urls.get(article.path);
        media.push({
          path: p,
          bundle: article.path,
          relative,
          previewUrl: "/media/bundle/" + p.slice("content/posts/".length),
          url: publicUrl ? new URL(publicUrl).pathname + relative : "",
          size: (await fs.stat(file)).size,
          hash: await digest(file),
          reference: "Bundle 专属资源，删除和恢复随文章处理",
        });
      }
    }
    return media;
  }
  async upload(name: string, bytes: Buffer) {
    return this.git.lock.run(async () => {
      if (bytes.length > 15 * 1024 * 1024)
        throw new CmsError(413, "图片不能超过 15 MB");
      const ext = path.extname(name).toLowerCase(),
        signatures: Record<string, boolean> = {
          ".png": bytes
            .subarray(0, 8)
            .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
          ".jpg": bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
          ".jpeg": bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255,
          ".gif": /^GIF8[79]a/.test(bytes.subarray(0, 6).toString()),
          ".webp":
            bytes.subarray(0, 4).toString() === "RIFF" &&
            bytes.subarray(8, 12).toString() === "WEBP",
          ".svg": /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(
            bytes.toString("utf8"),
          ),
        };
      if (!signatures[ext])
        throw new CmsError(422, "图片扩展名与文件内容不匹配或类型不支持");
      const existing = (await this.media()).find(
        (m) => !m.bundle && m.hash === hash(bytes),
      );
      if (existing) return existing;
      const date = new Date(),
        rel = `static/uploads/${date.getUTCFullYear()}/${String(date.getUTCMonth() + 1).padStart(2, "0")}/${hash(bytes).slice(0, 20)}${ext}`;
      await this.write(rel, bytes, null);
      return { path: rel, url: rel.slice(6), size: bytes.length };
    });
  }
  async check() {
    const articles = await this.articles(),
      issues: { path: string; level: string; message: string }[] = [];
    for (const a of articles) {
      const add = (level: string, message: string) =>
        issues.push({ path: a.path, level, message });
      if (a.error) {
        add("error", a.error);
        continue;
      }
      if (!a.fields.title) add("error", "缺少标题");
      if (!a.fields.description) add("warning", "建议补充摘要");
      if (!a.fields.slug) add("warning", "未设置 slug，将沿用 Hugo 默认路径");
      if (values(a.fields.tags).length !== new Set(values(a.fields.tags)).size)
        add("warning", "标签有重复");
      for (const match of (a.body || "").matchAll(
        /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g,
      )) {
        const ref = match[1];
        if (/^(https?:|mailto:|data:|#)/i.test(ref)) continue;
        if (
          ref.startsWith("/uploads/") ||
          ref.startsWith("/images/") ||
          !ref.startsWith("/")
        ) {
          try {
            const rel = ref.startsWith("/")
              ? "static" + ref
              : path.posix.join(
                  path.posix.dirname(a.path),
                  decodeURIComponent(ref.split("#")[0]),
                );
            const f = await safePath(this.root, rel, false);
            await fs.access(f);
          } catch {
            add("warning", `本地资源可能不存在：${ref}`);
          }
        }
      }
      if (a.fields.draft)
        add("warning", "文章仍为草稿，直接发布文件不会将其显示到线上");
    }
    return issues;
  }
  async backup() {
    return this.git.lock.run(async () => {
      const entries = [];
      for (const prefix of ["content", "static/uploads", "config/_default"])
        for (const p of await walk(this.root, prefix)) {
          if (!allowed(p)) continue;
          entries.push({
            path: p,
            data: (await fs.readFile(await safePath(this.root, p))).toString(
              "base64",
            ),
          });
        }
      const id = randomUUID();
      await atomic(
        path.join(this.data, "backups", id + ".json"),
        JSON.stringify({
          version: 1,
          created: new Date().toISOString(),
          entries,
        }),
      );
      return { id, count: entries.length };
    });
  }
  async backupPlan(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new CmsError(400, "备份标识错误");
    const backup = JSON.parse(
      await fs.readFile(path.join(this.data, "backups", id + ".json"), "utf8"),
    );
    const changes = [];
    for (const e of backup.entries) {
      const f = await safePath(this.root, e.path),
        bytes = Buffer.from(e.data, "base64");
      if (!/\.(md|markdown|toml)$/i.test(e.path)) {
        // Binary restores use a separate base64 field, not lossy UTF-8.
        const expected = await digest(f);
        if (hash(bytes) !== expected)
          changes.push({
            path: e.path,
            expected,
            raw: bytes.toString("base64"),
            binary: true,
          });
      } else {
        const expected = await digest(f);
        if (hash(bytes) !== expected)
          changes.push({ path: e.path, expected, raw: bytes.toString("utf8") });
      }
    }
    return { changes };
  }
  async settings() {
    const files = ["hugo.toml", "languages.zh-cn.toml", "params.toml"];
    const result = [];
    for (const name of files) {
      const rel = "config/_default/" + name,
        raw = await fs.readFile(await safePath(this.root, rel), "utf8");
      result.push({ path: rel, hash: hash(raw), fields: TOML.parse(raw) });
    }
    return result;
  }
}
