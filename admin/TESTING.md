# 验证与交付记录

验证日期：2026-10-28。

## 实际结果

| 检查 | 结果 |
| --- | --- |
| TypeScript 检查、Vite 前端构建、服务端编译 | 通过 |
| 自动化测试 | 34 / 34 通过 |
| Docker 测试镜像：Node 22.23.4，非 root，真实 Git / Hugo | 34 / 34 通过 |
| Playwright Chromium 浏览器完整流程 | 通过 |
| 最终生产镜像 `ivan-blog-cms:local` | 构建成功，amd64 |
| 生产依赖 `npm audit --omit=dev` | 0 项已知漏洞 |
| 原站点 `scripts/local-build.sh` | 通过，147 页面、3 非页面文件、64 aliases |
| `git diff --check` | 通过 |
| 原有 content / config / themes / assets / layouts / static 差异 | 无 |

浏览器实际操作：仪表盘 → 新建中文文章 → 编辑正文及元信息 → 保存草稿 → 上传 PNG → 插入 Markdown 图片 → 从媒体库选择封面 → 保存并检查 Stack image 字段 → Hugo 实际预览 → 选中文章和图片 → 发布到临时本地 bare remote → 界面显示真实 Git 推送成功。浏览器未出现 pageerror。

## Docker 实际验收

使用独立测试容器和专用命名卷，未使用用户的生产凭据。

- 首次通过初始化 API 克隆公开 `wangzheivan/myblog` 和主题 submodule；Token 为无效测试占位值，公开克隆不代表身份验证或写权限验证。
- 自动扫描得到 12 篇文章、1 个 Bundle，12 篇均取得 Hugo 实际 URL。
- 后台 UI HTTP 200，健康接口正常，运行 UID 1000，数据卷可写。
- 凭据文件权限为 600；测试不打印其内容。
- 容器重建后，初始化状态、克隆内容和持久化标记均保留。
- 最终镜像实际构建现有博客预览：Longhorn 文章 HTTP 200，`node-overview.svg` HTTP 200。
- 预览响应包含 CSP sandbox，不允许 same-origin 权限。
- 同一数据卷的第二个写入锁被拒绝，避免多个实例覆盖状态。
- 宿主机端口仅映射 `127.0.0.1:33030`；验收结束清理测试容器和测试卷。

## 自动化测试覆盖

- YAML / TOML / JSON Front Matter、未知字段、注释、CRLF、中文、Shortcode、代码块、无修改字节保留。
- 栏目页排除、Bundle 识别、默认草稿、重复 slug、路径冲突、URL 变更保护、旧版本保存拒绝。
- 路径穿越、隐藏文件及符号链接拒绝。
- Bundle 复制、删除恢复、共享引用资源保护。
- 图片伪装拒绝、去重、二进制备份恢复。
- taxonomy 重命名文件清单、非目标文章不变、实际 Hugo 归档与元数据关联、避免自引用 alias。
- 批量写入中途失败恢复原文件及待发布状态。
- 临时 Git 仓库、真实 Hugo 构建、本地 bare remote 推送、精确提交、外部 index 保护、外部修改混入阻断。
- 构建失败不提交、认证失败保留 SHA、重试不重复提交、远端领先、干净工作区快进、发布互斥。
- 失败后继续编辑 / 删除新文章，再重试仍保留下一轮待发布修改。
- 中断任务恢复标记、不虚报部署成功、Git 凭据 helper 仅向 github.com 提供凭据。
- Host / Origin / 会话 / CSRF 检查、凭据不回传、真实 Hugo 草稿预览与隔离策略。
- Cloudflare 查询使用模拟 API 响应测试：只有相同 SHA 的 production deploy 成功才认定成功；不同 SHA、preview、build 阶段成功、网络失败分别处理。

## 复现命令

在仓库根目录，无需宿主机 Node / Hugo：

```bash
docker build -f admin/Dockerfile --target test -t ivan-blog-cms:tests .
docker run --rm ivan-blog-cms:tests
docker build -f admin/Dockerfile -t ivan-blog-cms:local .
```

源码开发使用 Node 22.12+ 及 Hugo Extended 0.163.3：

```bash
npm --prefix admin ci
npm --prefix admin run check
npm run admin:build
npm run admin:test
scripts/local-build.sh
```

浏览器验收另需 Chromium，执行 `admin/README.md` 中的 Playwright 命令。截图保存在 Git 忽略的 `admin/test-results/`。

受当前执行沙箱限制，嵌套 Node 子进程的 stdout 可能为空，导致 credential helper 测试误失败；最终测试已在 Docker 内和沙箱外的 Node 22 下分别完整通过。

## 验证边界与剩余增强项

未执行真实 GitHub 写入、生产 Git push 或 Cloudflare 生产部署，也未验证真实用户 Token。不能以本地 bare remote 推送测试替代生产凭据验收。Cloudflare 的状态解析逻辑已测试，真实项目连通性需填写用户凭据后确认。

本次只实际构建 amd64 镜像；Dockerfile 支持 arm64 下载路径，但未进行 arm64 设备验收。

未实现增强项：ZIP 导入、图片压缩 / WebP 转换、自动发布开关、自动摘要建议、完整语义内部链接校验。动态资源、Shortcode 及自定义 taxonomy URL 无法仅靠静态扫描完全判断，需结合 Hugo 实际预览。数学语法在编辑器可预览，生产显示仍遵循当前 Hugo math 开关。

## 项目变更

- 新增 `admin/` 独立前端、API、文件系统服务、Front Matter 处理、Git 发布服务、SQLite 操作状态、测试、Dockerfile、环境变量示例和中文文档。
- 新增根 `.dockerignore`；修改 `.gitignore` 忽略本地后台产物与凭据；根 npm 脚本增加后台构建、启动和测试入口；README 增加 Docker 使用说明。
- 依赖独立保存在 `admin/package.json` 和锁文件中，不加入原博客构建依赖。核心使用 React / Ant Design / CodeMirror、Fastify、YAML / TOML、sql.js、Zod、proper-lockfile；Playwright、TypeScript、Vite 等仅用于开发和测试。
- 后台读取克隆仓库的 Markdown 和 Hugo TOML；SQLite 仅保存辅助状态，内容不迁移入数据库。
- 发布按明确文件清单构建隔离快照、使用临时 index 精确提交、普通 push，保持 Cloudflare Pages 原流程。
- 未自动提交或推送本次开发修改。

## 局域网访问修复回归（旧版白名单方案，已被下方方案替代）

- 增加 `CMS_ALLOWED_ORIGINS`，允许指定 IP、域名和宿主机端口；保留 Host、同源及 CSRF 校验。
- API 回归 4 / 4 通过，覆盖局域网会话、文章读取保存、错误端口、未知 Host、跨来源、缺失 CSRF，以及 HTTPS 来源和回环健康检查。
- TypeScript、生产构建及 `scripts/local-build.sh` 通过；生产 Docker 镜像重新构建成功。
- 一次性生产镜像内使用原生 HTTP 客户端验证：配置的局域网 Host + Origin 返回 200，未知 Host 和恶意 Origin 返回 403，健康接口返回 200。没有连接用户的远程 Linux 主机，未验证 Windows 到该主机的防火墙及网络连通性。

## 无需配置的局域网访问

按用户要求移除地址白名单及 `CMS_ALLOWED_ORIGINS` 配置。任意合法 Host 均可访问，同源与 CSRF 检查保留。API 回归 4 / 4 通过，覆盖无配置的局域网 IP、域名、读取保存、跨来源与 CSRF 拒绝。TypeScript 及生产构建通过。用户远程 Linux 与 Windows 之间的网络未在此环境验证。
