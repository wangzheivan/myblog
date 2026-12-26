import test from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fixture, config, hugo } from "./helpers.js";
import { urlMap } from "../server/urls.js";
import { createApp } from "../server/app.js";
test("API 拒绝无效 Host、跨站来源、缺失会话和 CSRF，正常会话可编辑", async () => {
  const f = await fixture();
  const { app } = await createApp(f.data, { root: f.root, config, hugo });
  try {
    assert.equal(
      (
        await app.inject({
          url: "/api/session",
          headers: { host: "bad/host" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/session",
          headers: { host: "127.0.0.1:3000", origin: "https://evil.example" },
        })
      ).statusCode,
      403,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/articles",
          headers: { host: "127.0.0.1:3000" },
        })
      ).statusCode,
      401,
    );
    const s = await app.inject({
        url: "/api/session",
        headers: { host: "127.0.0.1:3000" },
      }),
      csrf = s.json().csrf,
      cookie = s.cookies[0].name + "=" + s.cookies[0].value,
      headers = { host: "127.0.0.1:3000", cookie };
    const list = await app.inject({ url: "/api/articles", headers });
    assert.equal(list.json().length, 2);
    const body = {
      path: "content/posts/linux/new.md",
      expected: null,
      fields: { title: "API article", slug: "api-new" },
      body: "new body",
    };
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/article",
          headers,
          payload: body,
        })
      ).statusCode,
      403,
    );
    const save = await app.inject({
      method: "POST",
      url: "/api/article",
      headers: { ...headers, "x-csrf-token": csrf },
      payload: body,
    });
    assert.equal(save.statusCode, 200, save.body);
    assert.equal(save.json().fields.draft, true);
    assert.equal(
      (await app.inject({ url: "/api/article?path=../../etc/passwd", headers }))
        .statusCode,
      400,
    );
    const system = await app.inject({ url: "/api/system", headers });
    assert.ok(!system.body.includes(config.token));
    const protectedConfig = JSON.parse(
      await fs.readFile(path.join(f.data, "config.json"), "utf8"),
    );
    assert.equal(protectedConfig.token, config.token);
  } finally {
    await app.close();
    await f.cleanup();
  }
});
test("初始化前修改接口受限，预览 CSP 将执行环境与后台隔离", async () => {
  const f = await fixture();
  const { app, state } = await createApp(path.join(f.temp, "fresh"), { hugo });
  try {
    const s = await app.inject({
      url: "/api/session",
      headers: { host: "localhost:3000" },
    });
    assert.equal(s.json().initialized, false);
    const cookie = s.cookies[0].name + "=" + s.cookies[0].value;
    assert.equal(
      (
        await app.inject({
          url: "/api/articles",
          headers: { host: "localhost:3000", cookie },
        })
      ).statusCode,
      409,
    );
    const dir = path.join(f.temp, "preview");
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "index.html"),
      '<script>fetch("/api/system")</script>',
    );
    await state.set("meta", "preview", dir);
    const p = await app.inject({
      url: "/preview/",
      headers: { host: "localhost:3000" },
    });
    assert.equal(p.statusCode, 200);
    assert.match(
      String(p.headers["content-security-policy"]),
      /sandbox allow-scripts/,
    );
    assert.ok(
      !String(p.headers["content-security-policy"]).includes(
        "allow-same-origin",
      ),
    );
  } finally {
    await app.close();
    await f.cleanup();
  }
});

test("真实 Hugo 预览包含草稿和列表路径，不更改生产草稿标志", async () => {
  const f = await fixture();
  const { app } = await createApp(f.data, { root: f.root, config, hugo });
  try {
    const s = await app.inject({
      url: "/api/session",
      headers: { host: "localhost:3000" },
    });
    const headers = {
      host: "localhost:3000",
      cookie: s.cookies[0].name + "=" + s.cookies[0].value,
      "x-csrf-token": s.json().csrf,
    };
    const response = await app.inject({
      method: "POST",
      url: "/api/preview",
      headers,
      payload: {},
    });
    assert.equal(response.statusCode, 200, response.body);
    assert.match(response.json().list, /b.md/);
    const page = await app.inject({
      url: new URL(
        urlMap(response.json().list).get("content/posts/linux/b.md")!,
        "http://localhost",
      ).pathname,
      headers,
    });
    assert.equal(page.statusCode, 200, page.body);
    assert.equal(
      (await f.content.read("content/posts/linux/b.md")).fields.draft,
      true,
    );
  } finally {
    await app.close();
    await f.cleanup();
  }
});

test("无需配置即可通过局域网访问和保存，仍拒绝跨来源及缺失 CSRF", async () => {
  const f = await fixture();
  const host = "192.168.1.100:3001";
  const origin = `http://${host}`;
  const { app } = await createApp(f.data, {
    root: f.root,
    config,
    hugo,
  });
  try {
    const session = await app.inject({
      url: "/api/session",
      headers: { host, origin },
    });
    assert.equal(session.statusCode, 200, session.body);
    const cookie = `${session.cookies[0].name}=${session.cookies[0].value}`;
    const headers = { host, origin, cookie };
    assert.equal(
      (await app.inject({ url: "/api/articles", headers })).statusCode,
      200,
    );
    const request = {
      method: "POST" as const,
      url: "/api/article",
      headers,
      payload: {
        path: "content/posts/linux/lan.md",
        expected: null,
        fields: { title: "LAN", slug: "lan" },
        body: "LAN content",
      },
    };
    assert.equal((await app.inject(request)).statusCode, 403);
    assert.equal(
      (
        await app.inject({
          ...request,
          headers: { ...headers, "x-csrf-token": session.json().csrf },
        })
      ).statusCode,
      200,
    );
    for (const bad of [
      { host: "192.168.1.101:3001", origin },
      { host: "192.168.1.100:3000", origin },
      { host, origin: "https://evil.example" },
      { host, origin: "https://cms.example.test" },
      { host, origin, "sec-fetch-site": "cross-site" },
    ])
      assert.equal(
        (await app.inject({ url: "/api/session", headers: bad })).statusCode,
        403,
      );
    assert.equal(
      (
        await app.inject({
          url: "/health",
          headers: { host: "127.0.0.1:3000" },
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/session",
          headers: {
            host: "cms.example.test",
            origin: "http://cms.example.test",
          },
        })
      ).statusCode,
      200,
    );
  } finally {
    await app.close();
    await f.cleanup();
  }
});
