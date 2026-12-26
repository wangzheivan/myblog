import test from "node:test";
import assert from "node:assert/strict";
import { parse, update, patchToml } from "../server/frontmatter.js";
const raw =
  '---\r\ntitle: "中文" # 保留注释\r\ndate: 2026-06-19\r\nseries: "工程实践"\r\ncustom:\r\n  enabled: true\r\n---\r\n\r\n{{< demo >}}\r\n```yaml\r\na: b\r\n```\r\n![图](local.svg)\r\n';
test("无修改保存逐字节保留 YAML、CRLF、Shortcode 与代码", () => {
  const p = parse(raw);
  assert.equal(update(p, p.fields, p.body), raw);
});
test("YAML 编辑保留未知字段、注释、日期类型及原始正文", () => {
  const p = parse(raw),
    out = update(p, { title: "新标题" });
  assert.match(out, /# 保留注释/);
  assert.deepEqual(parse(out).fields.custom, { enabled: true });
  assert.equal(parse(out).fields.date, p.fields.date);
  assert.equal(parse(out).body, p.body);
  assert.equal(typeof parse(out).fields.series, "string");
});
test("TOML 编辑保留未知内容和注释", () => {
  const raw =
    '+++\ntitle = "old" # title note\nseries = ["A", "B"]\n[extra]\nflag = true\n+++\n\nbody';
  const out = update(parse(raw), { title: "新" });
  assert.match(out, /# title note/);
  assert.deepEqual(parse(out).fields.extra, { flag: true });
  assert.deepEqual(parse(out).fields.series, ["A", "B"]);
});
test("多行 TOML 字段不能安全替换时拒绝写入", () =>
  assert.throws(
    () => patchToml('title = """\nlong\ntext\n"""\n', { title: "new" }),
    /无法无损修改/,
  ));
test("JSON 前置元数据支持嵌套、转义与 Markdown 正文", () => {
  const p = parse('{"title":"a \\" b", "extra":{"value":1}}\n\n# body');
  assert.equal(p.body, "\n\n# body");
  assert.equal(parse(update(p, { title: "new" })).fields.extra.value, 1);
});
test("非法 YAML 会显式报错而不降级覆盖", () =>
  assert.throws(() => parse("---\ntags: [\n---\nbody"), /格式错误/));
