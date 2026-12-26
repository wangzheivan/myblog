import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  App as AntApp,
  Alert,
  Button,
  Card,
  ConfigProvider,
  Form,
  Input,
  Layout,
  Menu,
  Modal,
  Select,
  Space,
  Spin,
  theme,
} from "antd";
import zhCN from "antd/locale/zh_CN";
import type { Article } from "../shared/types";
import { api, session } from "./api";
import { Editor } from "./Editor";
import {
  ArticleList,
  MediaPage,
  TaxonomyPage,
  TrashPage,
} from "./ContentPages";
import {
  Dashboard,
  PublishPage,
  SiteSettings,
  SystemSettings,
} from "./Operations";
import "antd/dist/reset.css";
import "katex/dist/katex.min.css";
import "./style.css";
const { Sider, Header, Content } = Layout;
function Setup({ done }: { done: () => void }) {
  const { message } = AntApp.useApp();
  const [busy, setBusy] = useState(false);
  return (
    <div className="setup">
      <Card>
        <div className="brand-mark">i</div>
        <span className="eyebrow">YOUR LOCAL PUBLISHING STUDIO</span>
        <h1>欢迎使用 Ivan Blog CMS</h1>
        <p className="muted">
          连接 GitHub，将博客仓库安全地保存在 Docker 数据卷中。
        </p>
        <Alert
          type="info"
          showIcon
          message="首次配置需要联网克隆仓库及 Stack 主题；后续编辑可离线，推送与同步需要联网。"
        />
        <Form
          layout="vertical"
          initialValues={{
            repository: "wangzheivan/myblog",
            branch: "main",
            name: "Ivan",
          }}
          style={{ marginTop: 24 }}
          onFinish={async (values) => {
            setBusy(true);
            try {
              await api("/setup", values);
              message.success("仓库初始化完成");
              done();
            } catch (e: any) {
              message.error(e.message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {[
            ["repository", "GitHub 仓库（所有者/仓库）"],
            ["branch", "发布分支"],
            ["name", "Git 提交姓名"],
            ["email", "Git 提交邮箱"],
          ].map(([name, label]) => (
            <Form.Item
              key={name}
              name={name}
              label={label}
              rules={[{ required: true }]}
            >
              <Input disabled={busy} />
            </Form.Item>
          ))}
          <Form.Item
            name="token"
            label="仅授权此仓库的 GitHub Token"
            rules={[{ required: true }]}
          >
            <Input.Password autoComplete="new-password" disabled={busy} />
          </Form.Item>
          <p className="muted">
            Token 需要仓库 Contents 读写权限；只存入服务端配置，不回传给浏览器。
          </p>
          <Button
            type="primary"
            htmlType="submit"
            loading={busy}
            block
            size="large"
          >
            {busy ? "正在克隆仓库和主题…" : "连接仓库并进入后台"}
          </Button>
        </Form>
      </Card>
    </div>
  );
}
function Workspace({
  dark,
  setAppearance,
  appearance,
}: {
  dark: boolean;
  setAppearance: (s: string) => void;
  appearance: string;
}) {
  const { message, modal } = AntApp.useApp();
  const [ready, setReady] = useState<boolean>();
  const [page, setPage] = useState("dashboard");
  const [collapsed, setCollapsed] = useState(false);
  const [articles, setArticles] = useState<Article[]>([]);
  const [editing, setEditing] = useState<Article>();
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      setArticles(await api("/articles"));
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void session()
      .then((s) => {
        setReady(s.initialized);
        if (s.initialized) void load();
      })
      .catch((e) => message.error(e.message));
    const rejected = (e: PromiseRejectionEvent) => {
      e.preventDefault();
      message.error(e.reason?.message || "操作失败");
    };
    window.addEventListener("unhandledrejection", rejected);
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("unhandledrejection", rejected);
      window.removeEventListener("keydown", key);
    };
  }, []);
  function navigate(key: string) {
    if (editing) {
      modal.confirm({
        title: "离开写作页面？",
        content: "请确认已保存修改后离开。",
        onOk: () => {
          setEditing(undefined);
          go(key);
        },
      });
    } else go(key);
  }
  function go(key: string) {
    if (key === "new") {
      setEditing({
        path: "content/posts/linux/new-article.md",
        hash: "",
        fields: { draft: true },
        body: "",
        format: "yaml",
        bundle: false,
      });
      setPage("articles");
    } else {
      setPage(key);
      void load();
    }
  }
  if (ready === undefined)
    return (
      <div className="loading">
        <Spin size="large" />
      </div>
    );
  if (!ready)
    return (
      <Setup
        done={() => {
          setReady(true);
          void load();
        }}
      />
    );
  const nav = [
    { key: "dashboard", label: "◫  仪表盘" },
    {
      type: "group" as const,
      label: "内容管理",
      children: [
        { key: "articles", label: "▤  全部文章" },
        { key: "new", label: "＋  新建文章" },
        { key: "drafts", label: "✎  草稿箱" },
        { key: "trash", label: "♲  回收站" },
      ],
    },
    {
      type: "group" as const,
      label: "内容组织",
      children: [
        { key: "categories", label: "▦  分类管理" },
        { key: "tags", label: "＃  标签管理" },
        { key: "series", label: "☷  专题管理" },
      ],
    },
    {
      type: "group" as const,
      label: "资源与发布",
      children: [
        { key: "media", label: "▧  媒体资源库" },
        { key: "publish", label: "↗  待发布内容" },
        { key: "jobs", label: "◷  发布 / 部署记录" },
      ],
    },
    { key: "site", label: "⚙  网站设置" },
    { key: "system", label: "☷  系统设置" },
  ];
  let body;
  if (editing)
    body = (
      <Editor
        key={editing.path + editing.hash}
        initial={editing}
        dark={dark}
        onSaved={() => {
          void load();
        }}
        onClose={() => {
          setEditing(undefined);
          void load();
        }}
      />
    );
  else if (page === "dashboard")
    body = <Dashboard articles={articles} navigate={navigate} />;
  else if (["articles", "drafts"].includes(page))
    body = (
      <ArticleList
        key={page}
        articles={
          page === "drafts" ? articles.filter((a) => a.fields.draft) : articles
        }
        onEdit={setEditing}
        onRefresh={() => {
          void load();
        }}
      />
    );
  else if (["categories", "tags", "series"].includes(page))
    body = (
      <TaxonomyPage
        key={page}
        kind={page}
        onRefresh={() => {
          void load();
        }}
      />
    );
  else if (page === "media") body = <MediaPage />;
  else if (page === "trash")
    body = (
      <TrashPage
        onRefresh={() => {
          void load();
        }}
      />
    );
  else if (["publish", "jobs"].includes(page))
    body = <PublishPage key={page} history={page === "jobs"} />;
  else if (page === "site") body = <SiteSettings />;
  else body = <SystemSettings />;
  return (
    <Layout className="shell">
      <Sider
        width={230}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        theme={dark ? "dark" : "light"}
        className="sidebar"
      >
        <div className="brand">
          <div className="brand-mark">i</div>
          {!collapsed && (
            <div>
              <strong>Ivan Blog CMS</strong>
              <small>LOCAL WORKSPACE</small>
            </div>
          )}
        </div>
        <Menu
          mode="inline"
          selectedKeys={[page]}
          items={nav}
          theme={dark ? "dark" : "light"}
          onClick={({ key }) => navigate(key)}
        />
        {!collapsed && (
          <div className="sidebar-note">
            <span className="status-dot" /> 本地运行 · 数据持久化
          </div>
        )}
      </Sider>
      <Layout style={{ marginLeft: collapsed ? 80 : 230 }}>
        <Header className="toolbar">
          <span className="muted">
            Ivan 的技术文档 <span style={{ margin: "0 10px" }}> / </span>{" "}
            内容工作区
          </span>
          <Space>
            <Button onClick={() => setSearchOpen(true)}>
              搜索 <kbd>⌘ K</kbd>
            </Button>
            <Select
              value={appearance}
              onChange={setAppearance}
              style={{ width: 110 }}
              options={[
                { value: "light", label: "浅色" },
                { value: "dark", label: "深色" },
                { value: "system", label: "跟随系统" },
              ]}
            />
            <Button
              onClick={async () => {
                const r = await api("/preview", {});
                window.open(r.url, "_blank", "noopener,noreferrer");
              }}
            >
              预览博客
            </Button>
          </Space>
        </Header>
        <Content className="workspace">
          <Spin spinning={loading}>{body}</Spin>
          <footer>Ivan Blog CMS · Hugo + Stack · 本地创作，Git 发布</footer>
        </Content>
      </Layout>
      <Modal
        open={searchOpen}
        onCancel={() => setSearchOpen(false)}
        title="全局内容搜索"
        footer={null}
        width={800}
      >
        <Input.Search
          autoFocus
          placeholder="搜索标题、正文、分类、标签和专题"
          onChange={(e) => setSearch(e.target.value)}
        />
        {search &&
          articles
            .filter((a) =>
              (a.raw || "").toLowerCase().includes(search.toLowerCase()),
            )
            .slice(0, 30)
            .map((a) => {
              const index = (a.body || "")
                .toLowerCase()
                .indexOf(search.toLowerCase());
              return (
                <Card
                  key={a.path}
                  size="small"
                  className="search-result"
                  onClick={() => {
                    setEditing(a);
                    setSearchOpen(false);
                  }}
                >
                  <strong>{String(a.fields.title)}</strong>
                  <p className="muted">
                    {(a.body || "").slice(
                      Math.max(0, index - 50),
                      Math.max(0, index - 50) + 180,
                    )}
                  </p>
                  <small>{a.path}</small>
                </Card>
              );
            })}
      </Modal>
    </Layout>
  );
}
function Root() {
  const [appearance, setAppearance] = useState(
    localStorage.getItem("cms-theme") || "dark",
  );
  const [systemDark, setSystemDark] = useState(
    matchMedia("(prefers-color-scheme: dark)").matches,
  );
  useEffect(() => {
    const m = matchMedia("(prefers-color-scheme: dark)");
    const f = () => setSystemDark(m.matches);
    m.addEventListener("change", f);
    return () => m.removeEventListener("change", f);
  }, []);
  const dark = appearance === "dark" || (appearance === "system" && systemDark);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  return (
    <ConfigProvider
      locale={zhCN}
      theme={{
        algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: {
          colorPrimary: "#668cff",
          borderRadius: 10,
          fontFamily:
            'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
          colorBgLayout: dark ? "#11151d" : "#f5f7fb",
        },
      }}
    >
      <AntApp>
        <Workspace
          dark={dark}
          appearance={appearance}
          setAppearance={(s) => {
            localStorage.setItem("cms-theme", s);
            setAppearance(s);
          }}
        />
      </AntApp>
    </ConfigProvider>
  );
}
createRoot(document.getElementById("root")!).render(<Root />);
