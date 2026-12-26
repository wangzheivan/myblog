import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fixture, finished } from "./helpers.js";
import { command } from "../server/git.js";
async function edit(f: Awaited<ReturnType<typeof fixture>>, name = "a") {
  const a = await f.content.read(`content/posts/linux/${name}.md`);
  return f.content.save({
    path: a.path,
    expected: a.hash,
    fields: { title: "Updated " + name },
    body: a.body!,
  });
}
test("真实 Hugo 构建和本地 bare remote 发布仅包含所选文章", async () => {
  const f = await fixture();
  try {
    const a = await edit(f);
    await edit(f, "b");
    await fs.writeFile(path.join(f.root, "outside.txt"), "unrelated");
    const previous = (await f.git.git(["rev-parse", "HEAD"])).trim();
    await f.git.publish([a.path]);
    const job = await finished(f.git, f.state);
    assert.equal(job.state, "pushed", job.error);
    const changed = (
      await f.git.git(["diff", "--name-only", previous, job.sha])
    ).trim();
    assert.equal(changed, a.path);
    assert.equal(
      (await command("git", ["rev-parse", "main"], f.remote)).trim(),
      job.sha,
    );
    assert.ok(
      (await f.git.git(["status", "--porcelain"])).includes("outside.txt"),
    );
    assert.ok(f.state.get("change", "content/posts/linux/b.md"));
    assert.equal(f.state.get("change", a.path), undefined);
  } finally {
    await f.cleanup();
  }
});
test("外部暂存修改阻止发布且不覆盖 index", async () => {
  const f = await fixture();
  try {
    const a = await edit(f);
    await fs.writeFile(path.join(f.root, "outside.txt"), "keep");
    await f.git.git(["add", "outside.txt"]);
    const before = await f.git.git(["diff", "--cached"]);
    await f.git.publish([a.path]);
    const job = await finished(f.git, f.state);
    assert.equal(job.state, "failed");
    assert.match(job.error, /外部暂存/);
    assert.equal(await f.git.git(["diff", "--cached"]), before);
  } finally {
    await f.cleanup();
  }
});
test("外部修改混入受管文件时阻止提交", async () => {
  const f = await fixture();
  try {
    const file = path.join(f.root, "content/posts/linux/a.md");
    await fs.appendFile(file, "external edit");
    const a = await edit(f);
    await f.git.publish([a.path]);
    const job = await finished(f.git, f.state);
    assert.equal(job.state, "failed");
    assert.match(job.error, /外部修改/);
  } finally {
    await f.cleanup();
  }
});
test("Hugo 构建失败不会创建提交", async () => {
  const f = await fixture();
  try {
    const rel = "config/_default/broken.toml";
    await f.content.write(rel, "not = [valid", null);
    const head = await f.git.git(["rev-parse", "HEAD"]);
    await f.git.publish([rel]);
    const job = await finished(f.git, f.state);
    assert.equal(job.state, "failed");
    assert.equal(await f.git.git(["rev-parse", "HEAD"]), head);
  } finally {
    await f.cleanup();
  }
});
test("推送认证失败保留 SHA，重试不创建第二个提交", async () => {
  const f = await fixture();
  try {
    const a = await edit(f);
    f.git.failPush = true;
    await f.git.publish([a.path]);
    let job = await finished(f.git, f.state);
    assert.equal(job.state, "push-failed");
    assert.ok(job.sha);
    const head = await f.git.git(["rev-parse", "HEAD"]);
    f.git.failPush = false;
    job = await f.git.retry(job.id);
    assert.equal(job.state, "pushed");
    assert.equal(await f.git.git(["rev-parse", "HEAD"]), head);
  } finally {
    await f.cleanup();
  }
});
test("远端领先时拒绝发布；干净工作区自动快进", async () => {
  const f = await fixture();
  try {
    const other = path.join(f.temp, "other");
    await command("git", ["clone", f.remote, other], f.temp);
    await command("git", ["config", "user.name", "Other"], other);
    await command("git", ["config", "user.email", "other@example.com"], other);
    await fs.writeFile(path.join(other, "remote.txt"), "new");
    await command("git", ["add", "remote.txt"], other);
    await command("git", ["commit", "-m", "remote change"], other);
    await command("git", ["push", "origin", "main"], other);
    const result = await f.git.sync();
    assert.match(result.message, /快进/);
    await fs.access(path.join(f.root, "remote.txt"));
    const a = await edit(f);
    await fs.writeFile(path.join(other, "remote.txt"), "newer");
    await command("git", ["commit", "-am", "more remote change"], other);
    await command("git", ["push", "origin", "main"], other);
    await assert.rejects(() => f.git.sync(), /本地修改/);
    await f.git.publish([a.path]);
    const job = await finished(f.git, f.state);
    assert.equal(job.state, "failed");
    assert.match(job.error, /远端已变化/);
  } finally {
    await f.cleanup();
  }
});
test("连续发布互斥；中断任务重启后要求核查；未配置部署不声称成功", async () => {
  const f = await fixture();
  try {
    const a = await edit(f);
    await f.git.publish([a.path]);
    await assert.rejects(() => f.git.publish([a.path]), /进行中/);
    await finished(f.git, f.state);
    await f.state.set("job", "interrupted", {
      id: "interrupted",
      state: "pushing",
      sha: "a".repeat(40),
      created: "",
      paths: [],
      logs: [],
    });
    await f.git.reconcile();
    assert.equal(f.state.get<any>("job", "interrupted")?.state, "needs-review");
    assert.deepEqual(
      await f.git.deployment({
        id: "x",
        created: "",
        state: "pushed",
        sha: "a".repeat(40),
        paths: [],
        logs: [],
      }),
      { status: "未配置" },
    );
  } finally {
    await f.cleanup();
  }
});

test("推送失败后继续编辑，重试保留新一轮待发布修改", async () => {
  const f = await fixture();
  try {
    const a = await edit(f);
    f.git.failPush = true;
    await f.git.publish([a.path]);
    const failed = await finished(f.git, f.state);
    assert.equal(failed.state, "push-failed");
    const newer = await f.content.save({
      path: a.path,
      expected: a.hash,
      fields: { title: "第二轮修改" },
      body: a.body!,
    });
    f.git.failPush = false;
    await f.git.retry(failed.id);
    const pending = f.state.get<any>("change", a.path);
    assert.equal(pending.hash, newer.hash);
    assert.equal(pending.baseHash, a.hash);
    await f.git.publish([a.path]);
    const next = await finished(f.git, f.state);
    assert.equal(next.state, "pushed", next.error);
  } finally {
    await f.cleanup();
  }
});

test("新文章提交后推送失败，再删除时保留下一轮删除修改", async () => {
  const f = await fixture();
  try {
    const a = await f.content.save({
      path: "content/posts/linux/new.md",
      expected: null,
      fields: { title: "new", slug: "new" },
      body: "new body",
    });
    f.git.failPush = true;
    await f.git.publish([a.path]);
    const failed = await finished(f.git, f.state);
    assert.equal(failed.state, "push-failed");
    await f.content.remove(a.path, a.hash);
    assert.ok(f.state.get("change", a.path));
    f.git.failPush = false;
    await f.git.retry(failed.id);
    assert.equal(f.state.get<any>("change", a.path).hash, null);
    assert.equal(f.state.get<any>("change", a.path).baseHash, a.hash);
    await f.git.publish([a.path]);
    assert.equal((await finished(f.git, f.state)).state, "pushed");
  } finally {
    await f.cleanup();
  }
});

test("Git credential helper 仅向 github.com 提供凭据", async () => {
  const f = await fixture();
  try {
    const env = await f.git.env();
    assert.equal(
      await command(
        env.GIT_ASKPASS,
        ["Username for 'https://github.com':"],
        f.data,
        env,
      ),
      "x-access-token",
    );
    assert.equal(
      await command(
        env.GIT_ASKPASS,
        ["Password for 'https://x-access-token@github.com':"],
        f.data,
        env,
      ),
      "test-token-never-real",
    );
    await assert.rejects(
      () =>
        command(
          env.GIT_ASKPASS,
          ["Password for 'https://github.com.evil.invalid':"],
          f.data,
          env,
        ),
      /执行失败/,
    );
  } finally {
    await f.cleanup();
  }
});
