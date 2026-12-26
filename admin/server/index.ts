import { promises as fs } from "node:fs";
import path from "node:path";
import lockfile from "proper-lockfile";
import { createApp } from "./app.js";
const port = Number(process.env.CMS_PORT || 3000),
  host = process.env.CMS_HOST || "127.0.0.1";
const data = path.resolve(process.env.CMS_DATA_DIR || "./.cms-data");
let release: (() => Promise<void>) | undefined;
try {
  await fs.mkdir(data, { recursive: true, mode: 0o700 });
  release = await lockfile.lock(data, {
    lockfilePath: path.join(data, ".instance.lock"),
    stale: 30000,
    update: 10000,
    retries: 0,
    onCompromised: () => {
      console.error("数据卷写入锁失效，停止服务以保护文件。");
      process.exit(1);
    },
  });
  const { app, git } = await createApp(data);
  await app.listen({ host, port });
  console.log(`Ivan Blog CMS 已启动，监听 ${host}:${port}`);
  let stopping = false;
  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      void app.close().then(() =>
        git.lock.run(async () => {
          await release?.();
          process.exit(0);
        }),
      );
    });
} catch (e: any) {
  await release?.();
  console.error(
    e.code === "EADDRINUSE"
      ? `端口 ${port} 已被占用，请更换宿主机映射端口。`
      : e.code === "ELOCKED"
        ? "此数据卷已有后台实例运行；异常退出后请等待 30 秒再重启。"
        : `后台启动失败：${e.message}`,
  );
  process.exit(1);
}
