import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fixture } from "./helpers.js";
import { safePath, hash } from "../server/files.js";
test("文章扫描排除栏目首页，支持 Bundle、中文及正文", async () => {
  const f = await fixture();
  try {
    await fs.writeFile(
      path.join(f.root, "content/posts/linux/_index.md"),
      "---\ntitle: Linux\n---\n",
    );
    await fs.mkdir(path.join(f.root, "content/posts/linux/bundle"));
    await fs.writeFile(
      path.join(f.root, "content/posts/linux/bundle/index.md"),
      "---\ntitle: Bundle\n---\n",
    );
    const rows = await f.content.articles();
    assert.equal(rows.length, 3);
    assert.equal(rows.filter((r) => r.bundle).length, 1);
  } finally {
    await f.cleanup();
  }
});
test("保存局部内容保留元数据，拒绝陈旧版本及路径冲突", async () => {
  const f = await fixture();
  try {
    const a = await f.content.read("content/posts/linux/a.md");
    const saved = await f.content.save({
      path: a.path,
      expected: a.hash,
      fields: { title: "新标题" },
      body: a.body!,
    });
    assert.equal(saved.fields.custom, "保留");
    assert.equal(saved.body, a.body);
    assert.match(saved.raw!, /# annotation/);
    await assert.rejects(
      () =>
        f.content.save({
          path: a.path,
          expected: a.hash,
          fields: { title: "过期" },
          body: "overwrite",
        }),
      /其他操作修改/,
    );
    await assert.rejects(
      () =>
        f.content.save({
          path: a.path,
          expected: null,
          fields: { title: "new" },
          body: "",
        }),
      /已存在/,
    );
  } finally {
    await f.cleanup();
  }
});
test("新文章默认草稿，重复 slug 与 URL 改变受保护", async () => {
  const f = await fixture();
  try {
    const a = await f.content.save({
      path: "content/posts/linux/new.md",
      expected: null,
      fields: { title: "新建", slug: "new" },
      body: "内容",
    });
    assert.equal(a.fields.draft, true);
    await assert.rejects(
      () =>
        f.content.save({
          path: "content/posts/linux/duplicate.md",
          expected: null,
          fields: { title: "冲突", slug: "a" },
          body: "",
        }),
      /slug 已被/,
    );
    const original = await f.content.read("content/posts/linux/a.md");
    await assert.rejects(
      () =>
        f.content.save({
          path: original.path,
          expected: original.hash,
          fields: { slug: "changed" },
          body: original.body!,
        }),
      /URL/,
    );
  } finally {
    await f.cleanup();
  }
});
test("拒绝目录穿越和符号链接访问", async () => {
  const f = await fixture();
  try {
    for (const rel of [
      "../secret",
      "content/posts/../secret",
      "/etc/passwd",
      "content\\posts\\a.md",
      "content/posts/.env",
    ])
      await assert.rejects(() => safePath(f.root, rel));
    await fs.symlink("/tmp", path.join(f.root, "content/posts/link"));
    await assert.rejects(
      () => safePath(f.root, "content/posts/link/secret"),
      /符号链接/,
    );
  } finally {
    await f.cleanup();
  }
});
test("Bundle 删除恢复包含专属资源，不删除共享图片", async () => {
  const f = await fixture();
  try {
    const dir = path.join(f.root, "content/posts/linux/bundle");
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "index.md"),
      "---\ntitle: Bundle\n---\n![图](pic.svg)",
    );
    await fs.writeFile(path.join(dir, "pic.svg"), "<svg></svg>");
    await fs.writeFile(
      path.join(f.root, "static/uploads/shared.png"),
      "shared",
    );
    const a = await f.content.read("content/posts/linux/bundle/index.md");
    const result = await f.content.remove(a.path, a.hash);
    await assert.rejects(() => fs.access(path.join(dir, "pic.svg")));
    await f.content.restoreTrash(result.id);
    assert.equal(
      await fs.readFile(path.join(dir, "pic.svg"), "utf8"),
      "<svg></svg>",
    );
    await fs.access(path.join(f.root, "static/uploads/shared.png"));
  } finally {
    await f.cleanup();
  }
});
test("标签合并展示文件清单且只更新相关文章", async () => {
  const f = await fixture();
  try {
    const before = await fs.readFile(
      path.join(f.root, "content/posts/linux/b.md"),
      "utf8",
    );
    const plan = await f.content.taxonomyPlan("tags", "k8s", "Kubernetes");
    assert.equal(
      plan.changes.filter((c) => c.path.startsWith("content/posts/")).length,
      1,
    );
    assert.equal(
      plan.changes.filter((c) => c.path.startsWith("content/tags/")).length,
      1,
    );
    await f.state.set("plan", "test", plan);
    await f.content.applyPlan("test");
    assert.deepEqual(
      (await f.content.read("content/posts/linux/a.md")).fields.tags,
      ["Kubernetes"],
    );
    assert.equal(
      await fs.readFile(path.join(f.root, "content/posts/linux/b.md"), "utf8"),
      before,
    );
  } finally {
    await f.cleanup();
  }
});
test("图片检查真实签名并去重，备份恢复二进制完整", async () => {
  const f = await fixture();
  try {
    await assert.rejects(
      () => f.content.upload("a.png", Buffer.from("<script>bad</script>")),
      /不匹配/,
    );
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 128, 255]);
    const image = await f.content.upload("image.png", bytes);
    assert.equal((await f.content.upload("image.png", bytes)).path, image.path);
    const backup = await f.content.backup();
    await fs.writeFile(path.join(f.root, image.path), "changed");
    const plan = await f.content.backupPlan(backup.id);
    await f.state.set("plan", "restore", plan);
    await f.content.applyPlan("restore");
    assert.equal(
      hash(await fs.readFile(path.join(f.root, image.path))),
      hash(bytes),
    );
  } finally {
    await f.cleanup();
  }
});

test("独立标签元数据使用 Hugo 规范路径，文章归入同一个标签页", async () => {
  const f = await fixture();
  try {
    await f.content.createTerm("tags", "Cloud Native", "测试描述");
    assert.equal(
      await f.content.termFile("tags", "Cloud Native"),
      "content/tags/cloud-native/_index.md",
    );
    const a = await f.content.read("content/posts/linux/a.md");
    await f.content.save({
      path: a.path,
      expected: a.hash,
      fields: { tags: ["Cloud Native"] },
      body: a.body!,
    });
    const snapshot = await f.git.snapshot(f.state.all<any>("change"));
    try {
      const output = path.join(f.temp, "taxonomy-output");
      await f.git.build(snapshot.repo, output);
      const rendered = await fs.readFile(
        path.join(output, "tags/cloud-native/index.html"),
        "utf8",
      );
      assert.match(rendered, />A</);
    } finally {
      await fs.rm(snapshot.temp, { recursive: true, force: true });
    }
  } finally {
    await f.cleanup();
  }
});
test("新建后删除的未提交文章不会产生空删除发布", async () => {
  const f = await fixture();
  try {
    const a = await f.content.save({
      path: "content/posts/linux/temporary.md",
      expected: null,
      fields: { title: "Temporary", slug: "temporary" },
      body: "text",
    });
    await f.content.remove(a.path, a.hash);
    assert.equal(f.state.get("change", a.path), undefined);
  } finally {
    await f.cleanup();
  }
});

test("Bundle 副本复制专属资源并生成独立草稿", async () => {
  const f = await fixture();
  try {
    const dir = path.join(f.root, "content/posts/linux/bundle");
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "index.md"),
      "---\ntitle: Bundle\nslug: bundle\n---\n![图](pic.svg)",
    );
    await fs.writeFile(path.join(dir, "pic.svg"), "<svg></svg>");
    const a = await f.content.read("content/posts/linux/bundle/index.md");
    const copied = await f.content.copy(a.path, a.hash);
    assert.notEqual(path.dirname(copied.path), path.dirname(a.path));
    assert.equal(copied.fields.draft, true);
    assert.equal(
      await fs.readFile(
        path.join(f.root, path.dirname(copied.path), "pic.svg"),
        "utf8",
      ),
      "<svg></svg>",
    );
  } finally {
    await f.cleanup();
  }
});
test("批量写入中途失败自动恢复文件和待发布状态", async () => {
  const f = await fixture();
  try {
    const a = await f.content.read("content/posts/linux/a.md"),
      b = await f.content.read("content/posts/linux/b.md");
    await f.state.set("plan", "failure-test", {
      changes: [
        { path: a.path, expected: a.hash, raw: a.raw + "changed" },
        { path: b.path, expected: b.hash, raw: b.raw + "changed" },
      ],
    });
    const write = f.content.write.bind(f.content);
    let calls = 0;
    f.content.write = async (...args) => {
      if (++calls === 2) throw Error("模拟磁盘写入失败");
      return write(...args);
    };
    await assert.rejects(
      () => f.content.applyPlan("failure-test"),
      /模拟磁盘写入失败/,
    );
    assert.equal((await f.content.read(a.path)).raw, a.raw);
    assert.equal((await f.content.read(b.path)).raw, b.raw);
    assert.equal(f.state.all("change").length, 0);
    assert.equal(f.state.all("transaction").length, 0);
  } finally {
    await f.cleanup();
  }
});

test("Bundle 被其他文章引用的资源不能被连带删除", async () => {
  const f = await fixture();
  try {
    const dir = path.join(f.root, "content/posts/linux/bundle");
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir, "index.md"), "---\ntitle: Bundle\n---\n");
    await fs.writeFile(path.join(dir, "pic.svg"), "<svg></svg>");
    await fs.appendFile(
      path.join(f.root, "content/posts/linux/a.md"),
      "\n![共享](bundle/pic.svg)\n",
    );
    const a = await f.content.read("content/posts/linux/bundle/index.md");
    await assert.rejects(
      () => f.content.remove(a.path, a.hash),
      /其他文章引用/,
    );
    await fs.access(path.join(dir, "pic.svg"));
  } finally {
    await f.cleanup();
  }
});

test("仅调整标签大小写时不生成指向自身的 alias", async () => {
  const f = await fixture();
  try {
    const plan = await f.content.taxonomyPlan("tags", "k8s", "K8s");
    const metadata = plan.changes.find(
      (c) => c.path === "content/tags/k8s/_index.md",
    );
    assert.ok(metadata);
    assert.doesNotMatch(metadata.raw!, /- \/tags\/k8s\//);
  } finally {
    await f.cleanup();
  }
});

test("复制文章不继承原文的固定 URL 和 aliases", async () => {
  const f = await fixture();
  try {
    const original = await f.content.read("content/posts/linux/a.md");
    const saved = await f.content.save({
      path: original.path,
      expected: original.hash,
      fields: { url: "/fixed/", aliases: ["/old/"] },
      body: original.body!,
      confirmUrlChange: true,
    });
    const copy = await f.content.copy(saved.path, saved.hash);
    assert.equal(copy.fields.url, "");
    assert.deepEqual(copy.fields.aliases, []);
    assert.equal((await f.content.read(original.path)).fields.url, "/fixed/");
  } finally {
    await f.cleanup();
  }
});
