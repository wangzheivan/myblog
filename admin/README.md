# Ivan Blog CMS

本地单管理员内容后台。React + TypeScript + Ant Design + CodeMirror 6，Fastify 提供 API；文章仍以 Hugo Markdown 和 TOML 为唯一内容来源。GitHub main → Cloudflare Pages 的发布方式保持不变。

## 使用 Docker 启动（推荐）

宿主机只需 Docker Desktop 或 Docker Engine。Windows 使用 Linux 容器模式；macOS、Linux 使用相同命令。首次构建需联网下载基础镜像、npm 包和 Hugo。支持 amd64 / arm64 镜像构建；本次实际验收为 amd64。

在项目根目录构建一次：

```bash
docker build -f admin/Dockerfile -t ivan-blog-cms:local .
```

之后可在任意目录启动：

```bash
docker run -d --name ivan-blog-cms --restart unless-stopped -p 3000:3000 -v ivan-blog-cms-data:/data ivan-blog-cms:local
```

在 Windows 浏览器打开 `http://Linux主机IP:3000`。镜像内包含 Node.js 22、Git、Hugo Extended 0.163.3、证书及运行依赖，不需要宿主机 Node 或 Hugo，也不需要挂载博客目录、SSH 密钥或 Docker socket。

容器内部监听 `0.0.0.0:3000`，`-p 3000:3000` 允许从局域网访问宿主机端口。Linux 防火墙需允许 Windows 主机访问该端口。端口被占用时改为 `-p 3001:3000`，随后访问 `http://Linux主机IP:3001`。

无需配置地址白名单或 `CMS_ALLOWED_ORIGINS`，直接映射端口即可通过局域网 IP 或域名访问；同源和 CSRF 校验仍然启用。

只在 Linux 本机使用时，可使用 `-p 127.0.0.1:3000:3000`。回环地址始终可用于健康检查。已有容器需要重新构建镜像并重建容器才能应用新配置，继续使用原来的 `ivan-blog-cms-data` 卷即可保留数据。

已有同名容器时：

```bash
docker start ivan-blog-cms
docker stop --time 120 ivan-blog-cms
```

### 首次初始化

向导填写：

- 仓库：默认 `wangzheivan/myblog`，格式为 `所有者/仓库`。
- 分支：默认 `main`，必须是已有分支。
- Git 提交姓名、邮箱：写入容器内仓库的本地 Git 配置。
- 专用 GitHub Token：建议使用仅授权此仓库的 fine-grained Token，授予 Contents 读写权限。账户必须对仓库有推送权限。

后台克隆仓库并初始化主题 submodule，过程可能需要几分钟。**公开仓库的克隆成功不能证明 Token 有写权限**；在系统设置点击“检查 GitHub 认证”，实际推送仍受仓库权限及分支保护约束。后台不绕过分支保护。

Token 通过浏览器首次提交给服务端，保存于 `/data/config.json`（权限 600），不回传已保存 Token，不写入镜像、远端 URL、前端代码或 Git 提交。这个文件不是加密保险库：有 Docker 管理权限的人仍可读取本地卷。更换 Token 在系统设置填写新值；撤销 Token 在 GitHub 账户侧操作。

### 数据与宿主机仓库

Docker 命名卷中保存：

| 路径 | 用途 |
| --- | --- |
| `/data/repo` | 克隆的博客 Git 仓库和主题 |
| `/data/config.json` | 本地服务配置、GitHub / Cloudflare 凭据 |
| `/data/cms.sqlite` | 待发布清单、写作恢复草稿、操作恢复副本、发布记录 |
| `/data/backups` | 内容备份，不含认证配置及 Git 元数据 |
| `/data/preview-*` | 最近生成的 Hugo 实际预览 |

删除、重建容器不会删除命名卷。不要删除 `ivan-blog-cms-data` 卷。一个卷只能由一个后台实例使用；服务会取得文件锁，异常退出后最多等待 30 秒可重新取得锁。

容器仓库与宿主机原仓库相互独立。后台发布后，宿主机仓库需要由你手动 `git pull`。启动时不复制宿主机的未提交修改。

## 日常写作

1. 在“全部文章”新建文章，或通过 Markdown 导入按钮选择多个 `.md` / `.markdown`。
2. 检查目标路径、标题和元数据。新文章默认草稿，文件名和 slug 可调整；现有文件不会自动重命名。
3. 编辑器支持源码、实时预览、分屏、工具栏、数学语法、全屏、图片粘贴及上传。
4. 保存本地文件；自动恢复草稿单独保存，不会自动写入原 Markdown 或推送。
5. 生成 Hugo 实际预览，确认 Stack 样式及 Shortcode。预览包含草稿与未来文章，不改变生产草稿标记。
6. 准备上线时关闭文章“草稿”开关，再保存并发布，或前往发布中心选取文件发布。

`Ctrl/Cmd+S` 保存，`Ctrl/Cmd+K` 全局搜索。首次导入缺少标题会阻止保存；其余元数据可在编辑器补充。重复路径和 slug 不覆盖现有文件。上传文件中的相对图片不会凭空出现，需要另外上传图片或补充 Bundle 资源。

无修改的服务端保存不重写文件；修改文件采用版本摘要防止旧页面覆盖新版本。未知 Front Matter 字段保留，`series` 字符串和数组均可读写。YAML 注释尽量保留；TOML 仅对可验证的安全字段做局部更新，复杂结构无法安全更新时明确拒绝。JSON 修改元数据时会格式化该 JSON 头部，正文保持原始内容。

URL 使用 Hugo 实际输出。当前站点可能生成 `/posts/posts/.../`，后台不会擅自“修正”这些已存在的链接。改 slug、url 或 aliases 会要求额外确认。

### 分类、标签、专题

支持新建、重命名、合并、删除、描述及封面元数据。变更预览列出文章和元数据文件，确认后才写入。条目的内容目录由实际 Hugo `urlize` 生成，避免创建与真实 taxonomy 不匹配的归档。

重命名创建旧归档路径 aliases；存在自定义 `url`、菜单链接或复杂历史元数据时仍需检查预览。两个条目都有独立元数据时拒绝自动合并覆盖。批量文章字段调整在文章列表选择后执行；系列顺序可通过文章 `weight` 控制，使用 Hugo / Stack 默认排序。

批量分类和备份恢复会在写入前记录原始副本，写入失败尝试自动恢复。异常退出导致操作未完成时，禁止继续写入与发布，在系统设置显示“未完成的批量操作”，可恢复原文件。检测到操作后额外的外部改动时不会覆盖它。

### 媒体与回收站

上传图片保存到 `static/uploads/YYYY/MM/`，使用内容摘要命名；校验扩展名与 PNG、JPEG、GIF、WebP、SVG 签名，单文件最大 15 MB。同内容上传图片复用已有上传资源。SVG 在隔离策略下展示。

媒体库展示上传目录及 Bundle 图片，可复制链接、插入文章；Bundle 图片随所属文章管理，复制 Bundle 会复制其专属资源。删除文章或上传图片先进入回收站，恢复时检查路径冲突，彻底删除需确认。共享上传图片不会随文章删除。

“未发现直接引用”仅是保守提示，动态 Shortcode、相对路径和模板引用不能完全静态证明未使用，不提供一键自动清理。

### 网站设置

基础表单提供站点标题、描述和 favicon。高级设置直接编辑原始主配置、语言配置、主题参数与菜单 TOML，可管理导航、社交链接和 Logo 参数，保存前校验 TOML 语法。保存设置只形成待发布修改，先预览再发布。

## 发布与远端同步

发布中心显示后台明确管理的文件，必须选择完整文件组以及依赖的资源。“保存并发布”会提示包含当前待发布上传资源；需要更精确范围时在发布中心逐文件选择。

发布过程：检查分支与远端 → 检查外部暂存及所选文件基线 → fetch → 隔离快照 Hugo 构建 → 临时 Git index 精确生成提交 → 再次检查远端 → 更新本地分支 → push。

- 不使用 `git add .`，不提交后台数据、凭据、缓存及未选择文件。
- 不强推、不自动解决冲突。外部未暂存修改可以留在工作区，但不能混入后台接管的所选文件或构建快照。
- 已提交但推送失败时保留 SHA；“重试推送”复用该提交，不重复生成提交。
- 失败后继续编辑的更新会保留为下一次待发布修改。
- 发布任务串行；其他文件写入等待当前事务结束。
- 每分钟检查一次远端。工作区及待发布列表干净且没有未完成发布时，才执行快进同步；有修改、远端分叉或认证失败时明确停止。
- 重启时中断任务标记“失败”或“需要核查”，不会自动重复推送。极少数 Git 元数据异常仍可能需要人工维护，后台不会强制修复。

“Git 推送成功”仅代表 GitHub 接收提交。**没有对应提交的真实 Cloudflare 部署证据，不显示部署成功。**

### Cloudflare Pages 状态

在系统设置填写 Account ID、Pages 项目名和拥有该项目部署查询权限的只读 API Token；或者通过 `admin/.env.example` 所列环境变量传入。已保存的 Token 不回传。

后台查询 production 部署，要求 commit hash 与本次发布 SHA 完全一致，并且 deploy 阶段成功才显示“部署成功”。自动轮询最多 15 分钟，之后可手动刷新。未配置、失败、没有匹配记录、超时分别展示，不会假装上线成功。

Cloudflare 的原配置继续保持 `npm run build`，输出目录 `public`，`HUGO_VERSION=0.163.3`。CMS 不上传静态站点，不替代 Pages 部署。

## 备份与升级

“系统设置 → 本地备份”备份文章、分类元数据、上传图片和 Hugo 配置；恢复先展示差异，恢复为本地待发布修改，不直接部署。恢复不会删除备份之后新增的其他文件。

应用内备份与数据卷在同一磁盘，不等于异地备份。需要迁移整个后台时，停止容器后使用 Docker 卷导出工具保存整个命名卷；其中包含认证文件，应妥善保管。

升级时在新版源码目录重新构建镜像，然后保留原数据卷重建容器：

```bash
docker build -f admin/Dockerfile -t ivan-blog-cms:local .
docker stop --time 120 ivan-blog-cms
docker rm ivan-blog-cms
docker run -d --name ivan-blog-cms --restart unless-stopped -p 3000:3000 -v ivan-blog-cms-data:/data ivan-blog-cms:local
```

请先备份数据卷。不要使用 `docker volume rm ivan-blog-cms-data`，那会删除内容和凭据。

## 本地开发与测试

CMS 使用 Node.js 22.12+，博客原有 Node 20 构建要求不变。源码开发还需要 Git 和 Hugo Extended 0.163.3；生产用户只需 Docker。

```bash
npm --prefix admin ci
npm run admin:build
npm run admin
```

开发模式使用两个终端，前端通过 Vite 代理 API：

```bash
npm run admin:dev
# 另一个终端
npm --prefix admin run client:dev
```

生产启动默认绑定 `127.0.0.1:3000`；数据保存于 `admin/.cms-data`，已 Git 忽略。Hugo 不在 PATH 时设置 `HUGO_BIN` 为可执行文件绝对路径。

```bash
npm run admin:test
npm --prefix admin run check
npm run admin:build
scripts/local-build.sh
```

自动化测试使用 `/tmp` 独立仓库和本地 bare remote，真正执行 Git 提交、推送与 Hugo 构建，不向 GitHub 生产仓库推送。浏览器验收：

```bash
cd admin
npx playwright install chromium
npm run build
npm run test:browser
```

已存在 Chromium 时可用 `CHROMIUM_BIN` 指定路径。截图位于 `admin/test-results/`，不提交。浏览器测试会短时监听本机随机端口，结束后清理临时仓库和服务。

## 常见错误

| 现象 | 处理 |
| --- | --- |
| 宿主机端口已占用 | 更换 `-p` 左侧的本机端口；容器端口保持 3000 |
| 同名容器已存在 | 使用 `docker start`，升级则按上述步骤重建 |
| 数据卷被占用 | 确保只有一个实例使用该卷；异常退出后等待 30 秒 |
| 初始化失败 | 检查网络、仓库名、分支、Token；失败的临时克隆会清理 |
| GitHub 认证失败 | 系统设置检查认证或替换 Token，并确认仓库 Contents 写权限与分支策略 |
| 远端领先且有本地修改 | 停止发布；不要强推，先备份并处理待发布修改与分支差异 |
| 检测外部暂存内容 | 为保护 index 停止操作，需要先处理外部 Git 操作 |
| 文件版本冲突 | 重新读取文件，比较恢复草稿后再保存 |
| Hugo 构建失败 | 查看发布记录中的错误，修正元数据、资源或配置，再发布 |
| 跨来源请求被拒绝 | 始终通过同一个地址操作；请求 Origin 必须与服务端收到的协议、Host 一致 |
| 部署状态无法查询 | Git 推送可能仍成功，检查 Cloudflare 凭据、项目及网络 |

## 当前边界

核心内容、媒体、预览、发布及 Docker 流程均为实际功能。以下增强项尚未实现：ZIP 导入、图片压缩 / WebP 转换、自动发布开关、自动摘要建议、完整的语义内部链接校验。Markdown 静态引用检查属于提醒；Hugo 构建错误属于阻断。

批量文章字段修改、分类重命名 / 合并和备份恢复采用上述持久化恢复机制。复杂自定义 taxonomy URL、导航引用和 Markdown 动态资源仍需通过预览人工检查。

未使用真实用户 Token 验证生产 GitHub 推送或 Cloudflare 部署，因此不会宣称生产部署已通过验收。实际验证记录见 `TESTING.md`。

在 Docker 内复现与运行环境一致的自动化测试（无需宿主机 Node / Hugo）：

```bash
docker build -f admin/Dockerfile --target test -t ivan-blog-cms:tests .
docker run --rm ivan-blog-cms:tests
```

默认构建目标仍是精简的生产镜像，浏览器工具和测试依赖不会进入生产镜像。

### 数据卷在宿主机的位置

`-v ivan-blog-cms-data:/data` 将 Docker 命名卷挂到容器 `/data`，数据在运行 Docker 的 Linux 主机上，不在访问网页的 Windows 主机，也不在源码目录。通常路径为 `/var/lib/docker/volumes/ivan-blog-cms-data/_data`；rootless Docker 或自定义 Docker 数据目录会不同。查询实际路径：

```bash
docker volume inspect ivan-blog-cms-data --format '{{ .Mountpoint }}'
```

其中 `repo/` 为克隆的博客仓库，其他文件保存配置、草稿及恢复记录。删除或重建容器不会删除这个命名卷；不要删除卷。升级代码后需重新构建镜像并重建容器，`docker restart` 不会让旧容器加载新镜像。
