import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { CmsError } from "../shared/types.js";
export const hash = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");
export const allowed = (p: string) =>
  /^(content\/(posts|categories|tags|series)\/|static\/uploads\/|config\/_default\/)/.test(
    p,
  ) &&
  !/(^|\/)\./.test(p) &&
  !/\.(env|sqlite|db|pem|key)$/i.test(p);
export async function safePath(
  root: string,
  rel: string,
  managed = true,
): Promise<string> {
  if (
    !rel ||
    rel.includes("\\") ||
    rel.includes("\0") ||
    path.isAbsolute(rel) ||
    rel.split("/").some((x) => x === ".." || x === ".") ||
    (managed && !allowed(rel))
  )
    throw new CmsError(400, "文件路径不在允许的管理范围内");
  const base = path.resolve(root),
    target = path.resolve(base, rel);
  if (!target.startsWith(base + path.sep))
    throw new CmsError(400, "非法文件路径");
  let current = base;
  for (const part of rel.split("/")) {
    current = path.join(current, part);
    try {
      if ((await fs.lstat(current)).isSymbolicLink())
        throw new CmsError(400, "不允许访问符号链接");
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
  }
  // Also reject a symlinked root, rather than trusting a path's textual prefix.
  if ((await fs.realpath(base)) !== base)
    throw new CmsError(400, "数据根目录不能是符号链接");
  return target;
}
export async function atomic(
  file: string,
  data: string | Uint8Array,
  mode = 0o600,
) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, data, { mode, flag: "wx" });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}
export async function digest(file: string) {
  try {
    return hash(await fs.readFile(file));
  } catch (e: any) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}
export async function walk(root: string, prefix = ""): Promise<string[]> {
  let entries;
  try {
    entries = await fs.readdir(path.join(root, prefix), {
      withFileTypes: true,
    });
  } catch (e: any) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const out: string[] = [];
  for (const e of entries) {
    const rel = prefix ? prefix + "/" + e.name : e.name;
    if (e.isSymbolicLink() || e.name.startsWith(".")) continue;
    if (e.isDirectory()) out.push(...(await walk(root, rel)));
    else if (e.isFile()) out.push(rel);
  }
  return out;
}
export class Mutex {
  private tail: Promise<void> = Promise.resolve();
  async run<T>(fn: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => {
      release = r;
    });
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
