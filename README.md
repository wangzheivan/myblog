# 云栈笔记

一个面向 Linux、云原生、AI 与工程实践的中文技术博客，基于 Hugo + Stack 主题 + Cloudflare Pages。

## 本地开发

需要安装：

- Hugo Extended 0.158.0+
- Node.js 20+
- npm

```powershell
npm install
npm run dev
```

## 生产构建

```powershell
npm install
npm run build
```

构建流程会生成 Hugo 静态站点。搜索、代码复制、目录等体验由 Stack 主题提供。

## Cloudflare Pages

推荐配置：

- Build command: `npm run build`
- Build output directory: `public`
- Environment variable: `HUGO_VERSION=0.163.3`
- Node.js version: `20`

## 内容结构

文章放在 `content/posts` 下，图片放在 `static/uploads` 下。文章 Front Matter 已预留后台管理所需字段：

```yaml
title: "文章标题"
date: 2026-06-19
lastmod: 2026-06-19
description: "文章摘要"
slug: "article-slug"
categories: ["云原生"]
tags: ["Kubernetes", "Docker"]
series: "Kubernetes 入门到实践"
draft: false
featured: false
cover: "/uploads/example.webp"
author: "站点作者"
```

这些字段由新增的本地 Ivan Blog CMS 直接读取和编辑，详见下方 Docker 启动说明。

## 本地内容后台（Docker）

新增独立的 Ivan Blog CMS；首次通过浏览器配置 GitHub，在 Docker 卷内管理克隆仓库，宿主机不需要安装 Node 或 Hugo。

```bash
docker build -f admin/Dockerfile -t ivan-blog-cms:local .
docker run -d --name ivan-blog-cms --restart unless-stopped -p 3000:3000 -v ivan-blog-cms-data:/data ivan-blog-cms:local
```

在 Windows 浏览器访问 `http://Linux主机IP:3000`。操作说明、凭据配置、数据卷备份和升级步骤见 [后台使用文档](admin/README.md)。
