import initSqlJs, { type Database } from "sql.js";
import { promises as fs } from "node:fs";
import path from "node:path";
import { atomic } from "./files.js";
export class State {
  private constructor(
    private db: Database,
    private file: string,
  ) {}
  static async open(directory: string) {
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const SQL = await initSqlJs();
    const file = path.join(directory, "cms.sqlite");
    let bytes: Uint8Array | undefined;
    try {
      bytes = await fs.readFile(file);
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
    }
    const db = new SQL.Database(bytes);
    db.run(
      "CREATE TABLE IF NOT EXISTS records (kind TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(kind,id))",
    );
    return new State(db, file);
  }
  get<T>(kind: string, id: string): T | undefined {
    const s = this.db.prepare(
      "SELECT value FROM records WHERE kind=? AND id=?",
    );
    try {
      s.bind([kind, id]);
      return s.step() ? JSON.parse(s.get()[0] as string) : undefined;
    } finally {
      s.free();
    }
  }
  all<T>(kind: string): T[] {
    const s = this.db.prepare(
      "SELECT value FROM records WHERE kind=? ORDER BY id DESC",
    );
    const out: T[] = [];
    try {
      s.bind([kind]);
      while (s.step()) out.push(JSON.parse(s.get()[0] as string));
      return out.sort((a: any, b: any) =>
        String(b.created || b.updated || "").localeCompare(
          String(a.created || a.updated || ""),
        ),
      );
    } finally {
      s.free();
    }
  }
  async set(kind: string, id: string, value: unknown) {
    this.db.run("INSERT OR REPLACE INTO records VALUES (?,?,?)", [
      kind,
      id,
      JSON.stringify(value),
    ]);
    await this.flush();
  }
  async remove(kind: string, id: string) {
    this.db.run("DELETE FROM records WHERE kind=? AND id=?", [kind, id]);
    await this.flush();
  }
  private flushing = Promise.resolve();
  async flush() {
    const bytes = this.db.export();
    this.flushing = this.flushing
      .catch(() => {})
      .then(() => atomic(this.file, bytes));
    await this.flushing;
  }
}
