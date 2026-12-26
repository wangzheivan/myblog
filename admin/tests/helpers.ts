import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { State } from "../server/state.js";
import { GitService, command } from "../server/git.js";
import { Content } from "../server/content.js";
import { atomic } from "../server/files.js";
export const hugo = process.env.HUGO_BIN || path.resolve("../.tools/hugo/hugo");
export const config = {
  repository: "example/blog",
  branch: "main",
  name: "CMS Test",
  email: "test@example.com",
  token: "test-token-never-real",
};
export async function fixture() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "ivan-test-")),
    root = path.join(temp, "repo"),
    data = path.join(temp, "data"),
    remote = path.join(temp, "remote.git");
  await fs.mkdir(root);
  await fs.mkdir(data);
  await command(
    "git",
    ["init", "--bare", "--initial-branch=main", remote],
    temp,
  );
  await command("git", ["init", "--initial-branch=main"], root);
  await command("git", ["config", "user.name", config.name], root);
  await command("git", ["config", "user.email", config.email], root);
  await fs.mkdir(path.join(root, "content/posts/linux"), { recursive: true });
  await fs.mkdir(path.join(root, "static/uploads"), { recursive: true });
  await fs.mkdir(path.join(root, "themes"), { recursive: true });
  await fs.mkdir(path.join(root, "config/_default"), { recursive: true });
  await fs.mkdir(path.join(root, "layouts/_default"), { recursive: true });
  await fs.writeFile(
    path.join(root, "config/_default/hugo.toml"),
    'baseURL = "https://example.com/"\ntitle = "Test"\n[permalinks]\nposts = "/posts/:sections/:slug/"\n[taxonomies]\ntag="tags"\ncategory="categories"\nseries="series"\n',
  );
  await fs.writeFile(
    path.join(root, "layouts/_default/single.html"),
    "<!doctype html><html><body>{{ .Title }} {{ .Content }}</body></html>",
  );
  await fs.writeFile(
    path.join(root, "layouts/_default/list.html"),
    '<!doctype html><html><body>{{ range .Pages }}<a href="{{ .RelPermalink }}">{{ .Title }}</a>{{ end }}</body></html>',
  );
  await fs.writeFile(
    path.join(root, "content/posts/linux/a.md"),
    '---\ntitle: A\nslug: a\ndate: 2026-01-01\ntags: [k8s]\nseries: "工程实践"\ndraft: false\ncustom: "保留" # annotation\n---\n\n## 原文\n\n```sh\necho hi\n```\n',
  );
  await fs.writeFile(
    path.join(root, "content/posts/linux/b.md"),
    "---\ntitle: B\nslug: b\ndraft: true\n---\n\nB body\n",
  );
  await command("git", ["add", "content", "config", "layouts"], root);
  await command("git", ["commit", "-m", "initial"], root);
  await command(
    "git",
    ["remote", "add", "origin", "https://github.com/example/blog.git"],
    root,
  );
  await command("git", ["push", remote, "main"], root);
  await atomic(path.join(data, "config.json"), JSON.stringify(config));
  const state = await State.open(data);
  class LocalGit extends GitService {
    failPush = false;
    override async git(
      args: string[],
      cwd = this.root,
      env: NodeJS.ProcessEnv = {},
    ) {
      const next = [...args];
      if ((next[0] === "fetch" || next[0] === "push") && next[1] === "origin") {
        if (next[0] === "push" && this.failPush)
          throw new Error("模拟认证失败");
        next[1] = remote;
      }
      return super.git(next, cwd, env);
    }
  }
  const git = new LocalGit(root, data, state, () => config, hugo),
    content = new Content(root, data, state, git);
  return {
    temp,
    root,
    data,
    remote,
    state,
    git,
    content,
    cleanup: () => fs.rm(temp, { recursive: true, force: true }),
  };
}
export async function finished(git: GitService, state: State) {
  const start = Date.now();
  while (git.busy) {
    if (Date.now() - start > 30000) throw Error("发布测试超时");
    await new Promise((r) => setTimeout(r, 30));
  }
  return state.all<any>("job")[0];
}
