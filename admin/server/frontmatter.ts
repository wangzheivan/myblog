import YAML from "yaml";
import TOML from "@iarna/toml";
import { isDeepStrictEqual } from "node:util";
import { CmsError } from "../shared/types.js";
export interface Parsed {
  fields: Record<string, any>;
  body: string;
  format: string;
  raw: string;
  header: string;
  prefix: string;
  suffix: string;
}
export function parse(raw: string): Parsed {
  const match = raw.match(
    /^(\uFEFF?)(---|\+\+\+)[ \t]*\r?\n([\s\S]*?)\r?\n\2[ \t]*(\r?\n|$)/,
  );
  if (match) {
    const format = match[2] === "---" ? "yaml" : "toml",
      header = match[3];
    let fields: any;
    try {
      fields = format === "yaml" ? YAML.parse(header) : TOML.parse(header);
    } catch {
      throw new CmsError(422, "Front Matter 格式错误，请先在源码中修复");
    }
    if (!fields || typeof fields !== "object" || Array.isArray(fields))
      throw new CmsError(422, "Front Matter 必须是对象");
    const start = raw.indexOf("\n") + 1;
    return {
      fields,
      body: raw.slice(match[0].length),
      format,
      raw,
      header,
      prefix: raw.slice(0, start),
      suffix: match[0].slice(start + header.length),
    };
  }
  if (raw.trimStart().startsWith("{")) {
    // JSON front matter is a leading balanced object, not the whole Markdown file.
    let depth = 0,
      quoted = false,
      escape = false,
      end = -1;
    const begin = raw.indexOf("{");
    for (let i = begin; i < raw.length; i++) {
      const c = raw[i];
      if (quoted) {
        if (escape) escape = false;
        else if (c === "\\") escape = true;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    try {
      const fields = JSON.parse(raw.slice(begin, end));
      if (!fields || Array.isArray(fields)) throw Error();
      return {
        fields,
        body: raw.slice(end),
        format: "json",
        raw,
        header: raw.slice(begin, end),
        prefix: raw.slice(0, begin),
        suffix: "",
      };
    } catch {
      throw new CmsError(422, "JSON Front Matter 格式错误");
    }
  }
  return {
    fields: {},
    body: raw,
    format: "none",
    raw,
    header: "",
    prefix: "",
    suffix: "",
  };
}
export function update(
  parsed: Parsed,
  patch: Record<string, any>,
  body = parsed.body,
): string {
  const changed = Object.entries(patch).filter(
    ([k, v]) => !isDeepStrictEqual(parsed.fields[k], v),
  );
  if (!changed.length && body === parsed.body) return parsed.raw;
  if (parsed.format === "none")
    return "---\n" + YAML.stringify(patch) + "---\n" + body;
  if (parsed.format === "yaml") {
    const document = YAML.parseDocument(parsed.header, {
      keepSourceTokens: true,
    });
    if (document.errors.length) throw new CmsError(422, "无法安全修改 YAML");
    for (const [k, v] of changed) document.set(k, v);
    const eol = parsed.prefix.endsWith("\r\n") ? "\r\n" : "\n";
    const header = changed.length
      ? document.toString().replace(/\n$/, "").replace(/\r?\n/g, eol)
      : parsed.header;
    return parsed.prefix + header + parsed.suffix + body;
  }
  if (parsed.format === "toml")
    return (
      parsed.prefix +
      patchToml(parsed.header, Object.fromEntries(changed)) +
      parsed.suffix +
      body
    );
  return (
    parsed.prefix +
    (changed.length
      ? JSON.stringify({ ...parsed.fields, ...patch }, null, 2)
      : parsed.header) +
    body
  );
}
export function patchToml(
  source: string,
  patch: Record<string, unknown>,
): string {
  const original = TOML.parse(source),
    eol = source.includes("\r\n") ? "\r\n" : "\n";
  let out = source;
  for (const [key, value] of Object.entries(patch)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key))
      throw new CmsError(422, "此配置字段需要手动编辑");
    const lines = out.split(/\r?\n/);
    let section = false,
      found = false;
    for (let i = 0; i < lines.length; i++) {
      if (/^\s*\[/.test(lines[i])) section = true;
      if (section) continue;
      const m = lines[i].match(new RegExp("^(\\s*" + key + "\\s*=\\s*)(.*)$"));
      if (!m) continue;
      // Only change a value fully contained in one line. Parsing verifies the patch below.
      let quote = "",
        escape = false,
        comment = "";
      for (let j = 0; j < m[2].length; j++) {
        const c = m[2][j];
        if (escape) {
          escape = false;
          continue;
        }
        if (c === "\\" && quote === '"') {
          escape = true;
          continue;
        }
        if (quote) {
          if (c === quote) quote = "";
        } else if (c === '"' || c === "'") quote = c;
        else if (c === "#") {
          comment = " " + m[2].slice(j);
          break;
        }
      }
      const encoded = TOML.stringify({ [key]: value as any })
        .trim()
        .replace(new RegExp("^" + key + "\\s*=\\s*"), "");
      lines[i] = m[1] + encoded + comment;
      found = true;
      break;
    }
    if (!found) lines.unshift(TOML.stringify({ [key]: value as any }).trim());
    out = lines.join(eol);
  }
  try {
    if (!isDeepStrictEqual(TOML.parse(out), { ...original, ...patch }))
      throw Error();
  } catch {
    throw new CmsError(
      422,
      "配置包含复杂或多行结构，无法无损修改，请使用高级源码编辑",
    );
  }
  return out;
}
export const values = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : v ? [String(v)] : [];
