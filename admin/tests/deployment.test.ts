import test from "node:test";
import assert from "node:assert/strict";
import { GitService } from "../server/git.js";
import type { Job } from "../shared/types.js";
import { fixture, config, hugo } from "./helpers.js";
test("部署成功仅接受同一 SHA 的 production deploy 成功，查询失败明确标注", async (t) => {
  const f = await fixture();
  try {
    const git = new GitService(
      f.root,
      f.data,
      f.state,
      () => ({
        ...config,
        cloudflare: {
          token: "not-a-real-token",
          account: "account",
          project: "project",
        },
      }),
      hugo,
    );
    const job: Job = {
      id: "test",
      created: new Date().toISOString(),
      state: "pushed",
      sha: "a".repeat(40),
      paths: [],
      logs: [],
    };
    let result: any[] = [];
    t.mock.method(globalThis, "fetch", async () =>
      Response.json({ success: true, result }),
    );
    result = [
      {
        environment: "production",
        deployment_trigger: { metadata: { commit_hash: "b".repeat(40) } },
        latest_stage: { name: "deploy", status: "success" },
      },
    ];
    assert.equal((await git.deployment(job)).status, "等待部署记录");
    result = [
      {
        environment: "preview",
        deployment_trigger: { metadata: { commit_hash: job.sha } },
        latest_stage: { name: "deploy", status: "success" },
      },
    ];
    assert.equal((await git.deployment(job)).status, "等待部署记录");
    result = [
      {
        environment: "production",
        deployment_trigger: { metadata: { commit_hash: job.sha } },
        latest_stage: { name: "build", status: "success" },
      },
    ];
    assert.equal((await git.deployment(job)).status, "正在构建");
    result[0].latest_stage.name = "deploy";
    assert.equal((await git.deployment(job)).status, "部署成功");
    t.mock.method(globalThis, "fetch", async () => {
      throw new Error("network unavailable");
    });
    assert.match((await git.deployment(job)).status, /无法查询/);
  } finally {
    t.mock.restoreAll();
    await f.cleanup();
  }
});
