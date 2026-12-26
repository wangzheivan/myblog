import { chromium } from "playwright";
import { promises as fs } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { fixture, config, hugo } from "./helpers.js";
import { createApp } from "../server/app.js";
const f = await fixture();
const { app, git } = await createApp(f.data, {
  root: f.root,
  config,
  hugo,
  clientDir: path.resolve("dist/client"),
});
const original = git.git.bind(git);
git.git = async (args, cwd = git.root, env = {}) => {
  const next = [...args];
  if (["fetch", "push"].includes(next[0]) && next[1] === "origin")
    next[1] = f.remote;
  return original(next, cwd, env);
};
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_BIN || undefined,
  args: ["--no-sandbox"],
});
try {
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw Error("No address");
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
    timezoneId: "Asia/Shanghai",
  });
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.getByText("让知识持续生长。").waitFor();
  await page.getByRole("menuitem", { name: "▤ 全部文章" }).click();
  await page.getByText("文章管理", { exact: false }).first().waitFor();
  await page.getByRole("button", { name: "＋ 新建文章" }).click();
  await page.getByLabel("标题", { exact: true }).fill("浏览器验收文章");
  await page.getByLabel("URL 标识").fill("browser-smoke");
  await page.getByLabel("摘要 / SEO 描述").fill("Browser acceptance test");
  const cm = page.locator(".cm-content");
  await cm.click();
  await page.keyboard.type("## browser smoke\n\nSafe local draft.");
  await page.getByRole("button", { name: "保存本地", exact: true }).click();
  await page.getByText("已保存到本地", { exact: true }).waitFor();
  const saved = await fs.readFile(
    path.join(f.root, "content/posts/linux/浏览器验收文章.md"),
    "utf8",
  );
  assert.match(saved, /draft: true/);
  assert.match(saved, /Safe local draft/);
  const uploadResult = page.waitForResponse(
    (r) => r.url().endsWith("/api/media") && r.request().method() === "POST",
  );
  await page.locator(".writer input[type=file]").setInputFiles({
    name: "pixel.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nE0AAAAASUVORK5CYII=",
      "base64",
    ),
  });
  const uploaded = await (await uploadResult).json();
  await page.getByText("图片已上传并插入", { exact: true }).waitFor();
  await page.getByRole("button", { name: "从媒体库选择封面" }).click();
  await page.getByRole("dialog").locator(".ant-card").first().click();
  assert.equal(
    await page.getByLabel("封面（修改后同步 Stack image）").inputValue(),
    uploaded.url,
  );
  await fs.mkdir("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/editor-before-save.png",
    fullPage: true,
  });

  await page.getByRole("dialog").waitFor({ state: "hidden" });
  const [secondResponse] = await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/api/article") && r.request().method() === "POST",
      { timeout: 10000 },
    ),
    page.getByRole("button", { name: "保存本地", exact: true }).click(),
  ]);
  assert.equal(secondResponse.status(), 200, await secondResponse.text());
  assert.match(
    await fs.readFile(
      path.join(f.root, "content/posts/linux/浏览器验收文章.md"),
      "utf8",
    ),
    /image:.*uploads/,
  );
  await page.getByRole("button", { name: "Hugo 预览", exact: true }).click();
  await page
    .getByText("Hugo 实际预览已生成", { exact: true })
    .last()
    .waitFor({ timeout: 15000 });
  await page.locator(".ant-modal-confirm:visible .ant-btn-primary").click();
  await page.getByRole("button", { name: /返\s*回/ }).click();
  await page.getByRole("menuitem", { name: "↗ 待发布内容" }).click();
  await page
    .getByRole("row")
    .filter({ hasText: "浏览器验收文章.md" })
    .getByRole("checkbox")
    .check();
  await page
    .getByRole("row")
    .filter({ hasText: uploaded.path })
    .getByRole("checkbox")
    .check();
  await page.getByRole("button", { name: "发布所选 (2)" }).click();
  await page.locator(".ant-modal-confirm:visible .ant-btn-primary").click();
  await page
    .getByText("Git 推送成功", { exact: true })
    .waitFor({ timeout: 15000 });
  await fs.mkdir("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/publish.png", fullPage: true });
  assert.deepEqual(errors, []);
  console.log(
    "浏览器验收通过：Dashboard → 新建 → 草稿保存 → 图片上传 → 封面选择 → Hugo 预览 → 文章和图片发布到临时 bare remote",
  );
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    await page.screenshot({
      path: "test-results/browser-failure.png",
      fullPage: true,
    });
    console.log((await page.locator("body").innerText()).slice(-5000));
  }
  throw error;
} finally {
  await browser.close();
  await app.close();
  await f.cleanup();
}
