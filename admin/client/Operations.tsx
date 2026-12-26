import { useEffect, useState } from "react";
import {
  App,
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Form,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tag,
} from "antd";
import type { Article, Change, Job } from "../shared/types";
import { api, date, query, strings } from "./api";
export function Dashboard({
  articles,
  navigate,
}: {
  articles: Article[];
  navigate: (key: string) => void;
}) {
  const [git, setGit] = useState<any>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [sync, setSync] = useState<any>();
  useEffect(() => {
    void api("/git").then(setGit);
    void api("/jobs").then(setJobs);
    void api("/sync-status").then(setSync);
  }, []);
  const metrics = [
    ["文章总数", articles.length],
    ["非草稿文章", articles.filter((a) => !a.fields.draft).length],
    ["草稿文章", articles.filter((a) => a.fields.draft).length],
    ["标签", new Set(articles.flatMap((a) => strings(a.fields.tags))).size],
    [
      "分类",
      new Set(articles.flatMap((a) => strings(a.fields.categories))).size,
    ],
    ["专题", new Set(articles.flatMap((a) => strings(a.fields.series))).size],
  ];
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">IVAN / WORKSPACE</span>
          <h1>让知识持续生长。</h1>
          <p>欢迎回来。开始一篇文章，或继续上次的思考。</p>
        </div>
        <Button type="primary" onClick={() => navigate("new")}>
          ＋ 开始写作
        </Button>
      </div>
      <Row gutter={[16, 16]}>
        {metrics.map(([title, value]) => (
          <Col xs={12} lg={8} xl={4} key={title}>
            <Card>
              <Statistic title={title} value={value} />
            </Card>
          </Col>
        ))}
      </Row>
      <Row gutter={[20, 20]} style={{ marginTop: 24 }}>
        <Col xs={24} xl={16}>
          <Card
            title="最近修改"
            extra={<a onClick={() => navigate("articles")}>全部文章 →</a>}
          >
            <Table
              rowKey="path"
              pagination={false}
              dataSource={[...articles]
                .sort((a, b) =>
                  String(b.fields.lastmod || b.fields.date).localeCompare(
                    String(a.fields.lastmod || a.fields.date),
                  ),
                )
                .slice(0, 6)}
              columns={[
                { title: "标题", render: (_, a) => String(a.fields.title) },
                {
                  title: "状态",
                  render: (_, a) => (
                    <Tag color={a.fields.draft ? "gold" : "green"}>
                      {a.fields.draft ? "草稿" : "非草稿"}
                    </Tag>
                  ),
                },
                {
                  title: "修改时间",
                  render: (_, a) => date(a.fields.lastmod || a.fields.date),
                },
              ]}
            />
          </Card>
        </Col>
        <Col xs={24} xl={8}>
          <Card title="工作区与发布">
            <Descriptions
              column={1}
              size="small"
              items={[
                {
                  key: "branch",
                  label: "当前分支",
                  children: git?.branch || "读取中",
                },
                {
                  key: "changes",
                  label: "工作区",
                  children: git?.changes ? "存在未提交修改" : "干净",
                },
                {
                  key: "release",
                  label: "最近推送",
                  children: jobs[0]?.state || "暂无记录",
                },
                {
                  key: "deployment",
                  label: "部署状态",
                  children: jobs[0]?.deployment || "未配置 / 暂无记录",
                },
              ]}
            />
            {sync?.error && <Alert type="warning" message={sync.error} />}
            <Space wrap style={{ marginTop: 20 }}>
              <Button onClick={() => navigate("publish")}>待发布内容</Button>
              <Button onClick={() => navigate("jobs")}>发布历史</Button>
              <Button onClick={() => navigate("categories")}>管理分类</Button>
            </Space>
          </Card>
          <Card title="写作提示" style={{ marginTop: 20 }}>
            <p className="muted">
              保存修改仅写入本地仓库。准备好后，前往发布中心检查差异并提交。
            </p>
          </Card>
        </Col>
      </Row>
    </>
  );
}
const states: Record<string, string> = {
  validating: "正在验证",
  committing: "正在提交",
  pushing: "正在推送",
  pushed: "Git 推送成功",
  failed: "验证 / 提交失败",
  "push-failed": "推送失败",
  "needs-review": "需要核查",
};
export function PublishPage({ history = false }: { history?: boolean }) {
  const { message, modal } = App.useApp();
  const [changes, setChanges] = useState<Change[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selected, setSelected] = useState<React.Key[]>([]);
  const [system, setSystem] = useState<any>();
  const [issues, setIssues] = useState<any[]>([]);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setChanges(await api("/changes"));
    setJobs(await api("/jobs"));
  };
  useEffect(() => {
    void load();
    void api("/system").then(setSystem);
    const t = setInterval(() => {
      void load();
    }, 3000);
    return () => clearInterval(t);
  }, []);
  async function preview() {
    setBusy(true);
    try {
      const issues = await api("/check");
      setIssues(issues);
      message.success("检查完成；提醒不阻止发布，Hugo 构建错误会阻止发布");
    } finally {
      setBusy(false);
    }
  }
  async function publish() {
    modal.confirm({
      title: "确认发布选中修改",
      content: `将构建验证并推送 ${selected.length} 个文件到 ${system?.branch || "main"}。请检查资源依赖和文章草稿状态。`,
      onOk: async () => {
        await api("/publish", { paths: selected });
        setSelected([]);
        message.success("发布已启动");
        await load();
      },
    });
  }
  async function diff(p: string) {
    const r = await api("/diff?path=" + query(p));
    modal.info({
      title: p,
      width: 1000,
      content: <pre className="log">{r.diff || "没有差异"}</pre>,
    });
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">PUBLISHING CENTER</span>
          <h1>{history ? "发布记录" : "待发布内容"}</h1>
          <p>Git 推送和 Cloudflare 部署分别追踪，所有结果以真实证据为准。</p>
        </div>
        <Space>
          <Button loading={busy} onClick={preview}>
            内容检查
          </Button>
          <Button
            onClick={async () => {
              const r = await api("/sync", {});
              message.success(r.message);
              await load();
            }}
          >
            同步远端
          </Button>
          {!history && (
            <Button
              type="primary"
              disabled={!selected.length}
              onClick={publish}
            >
              发布所选 ({selected.length})
            </Button>
          )}
        </Space>
      </div>
      {!history && (
        <Card>
          <Alert
            type="info"
            message="请包含文章依赖的图片与配置；同组批量修改须完整选择。自动保存不推送 GitHub。"
            style={{ marginBottom: 20 }}
          />
          <Table
            rowKey="path"
            dataSource={changes}
            rowSelection={{ selectedRowKeys: selected, onChange: setSelected }}
            columns={[
              { title: "文件", dataIndex: "path" },
              {
                title: "变更",
                render: (_, r) => (
                  <Tag
                    color={
                      r.hash === null
                        ? "red"
                        : r.baseHash === null
                          ? "green"
                          : "blue"
                    }
                  >
                    {r.hash === null
                      ? "删除"
                      : r.baseHash === null
                        ? "新增"
                        : "修改"}
                  </Tag>
                ),
              },
              { title: "文件组", dataIndex: "group", ellipsis: true },
              {
                title: "操作",
                render: (_, r) => <a onClick={() => diff(r.path)}>查看差异</a>,
              },
            ]}
          />
        </Card>
      )}
      {issues.length > 0 && (
        <Card title="内容检查" style={{ marginTop: 20 }}>
          <Table
            size="small"
            rowKey={(r) => r.path + r.message}
            dataSource={issues}
            columns={[
              {
                title: "级别",
                render: (_, r) => (
                  <Tag color={r.level === "error" ? "red" : "gold"}>
                    {r.level === "error" ? "错误" : "提醒"}
                  </Tag>
                ),
              },
              { title: "文章", dataIndex: "path" },
              { title: "说明", dataIndex: "message" },
            ]}
          />
        </Card>
      )}
      <Card title="发布历史" style={{ marginTop: 20 }}>
        <Table
          rowKey="id"
          dataSource={jobs}
          expandable={{
            expandedRowRender: (r) => (
              <>
                <p>{r.error}</p>
                <pre className="log">
                  {r.paths.join("\n")}
                  {"\n\n"}
                  {r.logs.join("\n")}
                </pre>
              </>
            ),
          }}
          columns={[
            { title: "时间", render: (_, r) => date(r.created) },
            {
              title: "Git 状态",
              render: (_, r) => (
                <Tag
                  color={
                    r.state === "pushed" ? "green" : r.error ? "red" : "blue"
                  }
                >
                  {states[r.state] || r.state}
                </Tag>
              ),
            },
            {
              title: "提交",
              render: (_, r) =>
                r.sha ? (
                  <a
                    href={`https://github.com/${system?.repository}/commit/${r.sha}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {r.sha.slice(0, 10)}
                  </a>
                ) : (
                  "—"
                ),
            },
            { title: "部署", render: (_, r) => r.deployment || "未查询" },
            {
              title: "操作",
              render: (_, r) => (
                <Space>
                  {["push-failed", "needs-review"].includes(r.state) && (
                    <a
                      onClick={async () => {
                        await api("/jobs/" + r.id + "/retry", {});
                        await load();
                      }}
                    >
                      重试推送
                    </a>
                  )}
                  {r.sha && (
                    <a
                      onClick={async () => {
                        const d = await api(
                          "/jobs/" + r.id + "/deployment",
                          {},
                        );
                        message.info(d.status);
                        await load();
                      }}
                    >
                      查询部署
                    </a>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
export function SiteSettings() {
  const { message, modal } = App.useApp();
  const [file, setFile] = useState("config/_default/languages.zh-cn.toml");
  const [raw, setRaw] = useState("");
  const [base, setBase] = useState("");
  const [simple, setSimple] = useState<any[]>([]);
  const [form] = Form.useForm();
  const load = async () => {
    const r = await api("/settings/raw?path=" + query(file));
    setRaw(r.raw);
    setBase(r.hash);
    const rows = await api("/settings");
    setSimple(rows);
    form.setFieldsValue({
      title: rows.find((r: any) => r.path.endsWith("languages.zh-cn.toml"))
        ?.fields.title,
      description: rows.find((r: any) => r.path.endsWith("/params.toml"))
        ?.fields.description,
      favicon: rows.find((r: any) => r.path.endsWith("/params.toml"))?.fields
        .favicon,
    });
  };
  useEffect(() => {
    void load();
  }, [file]);
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">SITE CONFIGURATION</span>
          <h1>网站设置</h1>
          <p>直接更新 Hugo TOML，保存后仍需前往发布中心发布。</p>
        </div>
      </div>
      <Card title="基础信息">
        <Form
          layout="vertical"
          form={form}
          onFinish={async (values) => {
            for (const row of simple) {
              const patch = row.path.endsWith("languages.zh-cn.toml")
                ? { title: values.title }
                : row.path.endsWith("/params.toml")
                  ? { description: values.description, favicon: values.favicon }
                  : undefined;
              if (patch)
                await api("/settings", {
                  path: row.path,
                  expected: row.hash,
                  patch,
                });
            }
            message.success("已保存本地设置");
            await load();
          }}
        >
          <Form.Item label="网站标题" name="title">
            <Input />
          </Form.Item>
          <Form.Item label="网站描述" name="description">
            <Input.TextArea />
          </Form.Item>
          <Form.Item label="Favicon 路径" name="favicon">
            <Input />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            保存基础设置
          </Button>
        </Form>
      </Card>
      <Card
        title="高级配置：导航、社交链接及主题参数"
        style={{ marginTop: 20 }}
      >
        <Alert
          type="warning"
          message="高级配置直接编辑原始 TOML。修改主题、链接或导航前请检查影响，保存会校验语法。"
        />
        <Select
          value={file}
          style={{ width: 400, margin: "20px 0" }}
          onChange={setFile}
          options={[
            "hugo.toml",
            "languages.zh-cn.toml",
            "params.toml",
            "menus.zh-cn.toml",
          ].map((n) => ({ label: n, value: "config/_default/" + n }))}
        />
        <Input.TextArea
          value={raw}
          rows={20}
          className="code-input"
          onChange={(e) => setRaw(e.target.value)}
        />
        <Button
          style={{ marginTop: 16 }}
          onClick={() =>
            modal.confirm({
              title: "保存高级配置？",
              content: "配置变更将在发布后影响线上站点。",
              onOk: async () => {
                await api("/settings", { path: file, expected: base, raw });
                message.success("已保存，请构建预览后发布");
                await load();
              },
            })
          }
        >
          保存高级配置
        </Button>
      </Card>
    </>
  );
}
export function SystemSettings() {
  const { message, modal } = App.useApp();
  const [system, setSystem] = useState<any>();
  const [backups, setBackups] = useState<any[]>([]);
  const [transactions, setTransactions] = useState<any[]>([]);
  const [form] = Form.useForm();
  const load = async () => {
    const s = await api("/system");
    setSystem(s);
    form.setFieldsValue({ autoSaveSeconds: s.autoSaveSeconds });
    setBackups(await api("/backups"));
    setTransactions(await api("/transactions"));
  };
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">LOCAL ENVIRONMENT</span>
          <h1>系统设置</h1>
          <p>凭据仅保存到本地卷内，API 不回传已保存密钥。</p>
        </div>
      </div>
      {transactions.length > 0 && (
        <Card title="未完成的批量操作" style={{ marginBottom: 20 }}>
          <Alert
            type="error"
            message="为保护文件，写入和发布已暂停。恢复会将这些文件退回批量操作前的状态。"
          />
          {transactions.map((t) => (
            <div key={t.id}>
              <pre className="log">{t.paths.join("\n")}</pre>
              <Button
                danger
                onClick={() =>
                  modal.confirm({
                    title: "恢复批量操作前的文件？",
                    onOk: async () => {
                      await api("/transactions/recover", { id: t.id });
                      message.success("已恢复，可以继续编辑");
                      await load();
                    },
                  })
                }
              >
                恢复原始文件
              </Button>
            </div>
          ))}
        </Card>
      )}
      <Row gutter={[20, 20]}>
        <Col xs={24} xl={12}>
          <Card title="运行环境">
            <Descriptions
              column={1}
              items={[
                "repository",
                "branch",
                "name",
                "email",
                "node",
                "git",
                "hugo",
                "dataDirectory",
              ].map((key) => ({
                key,
                label: (
                  {
                    repository: "仓库",
                    branch: "分支",
                    name: "提交者",
                    email: "邮箱",
                    node: "Node.js",
                    git: "Git",
                    hugo: "Hugo",
                    dataDirectory: "数据目录",
                  } as any
                )[key],
                children: system?.[key] || "读取中",
              }))}
            />
            <Button
              onClick={async () => {
                const r = await api("/auth/check", {});
                r.ok ? message.success(r.message) : message.warning(r.message);
              }}
            >
              检查 GitHub 认证
            </Button>
            <p className="muted">
              端口通过 Docker -p 修改；仓库和分支在初始化时确定。自动发布关闭。
            </p>
          </Card>
          <Card title="自动恢复与 GitHub 认证" style={{ marginTop: 20 }}>
            <Form
              form={form}
              layout="vertical"
              onFinish={async (v) => {
                const patch: any = { autoSaveSeconds: v.autoSaveSeconds };
                if (v.token) patch.token = v.token;
                await api("/system", patch);
                form.setFieldValue("token", "");
                message.success("已更新");
              }}
            >
              <Form.Item
                name="autoSaveSeconds"
                label="写作恢复草稿保存间隔（秒）"
              >
                <InputNumber min={5} max={300} />
              </Form.Item>
              <Form.Item name="token" label="更换专用 GitHub Token（留空保持）">
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Button type="primary" htmlType="submit">
                保存
              </Button>
            </Form>
          </Card>
        </Col>
        <Col xs={24} xl={12}>
          <Card title="Cloudflare Pages 部署查询">
            <Alert
              message={
                system?.cloudflareConfigured
                  ? "已配置凭据；不会显示已保存 Token"
                  : "尚未配置；Git 推送功能可独立使用"
              }
              type="info"
            />
            <Form
              layout="vertical"
              style={{ marginTop: 20 }}
              onFinish={async (cloudflare) => {
                await api("/system", { cloudflare });
                message.success("已保存部署查询配置");
                await load();
              }}
            >
              <Form.Item
                name="account"
                label="Account ID"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
              <Form.Item
                name="project"
                label="Pages 项目名"
                rules={[{ required: true }]}
              >
                <Input />
              </Form.Item>
              <Form.Item
                name="token"
                label="只读 API Token"
                rules={[{ required: true }]}
              >
                <Input.Password autoComplete="new-password" />
              </Form.Item>
              <Button htmlType="submit">保存查询凭据</Button>
            </Form>
          </Card>
          <Card title="本地备份" style={{ marginTop: 20 }}>
            <p>
              备份文章、分类元数据、图片及 Hugo 配置；不包含凭据或 Git 元数据。
            </p>
            <Button
              type="primary"
              onClick={async () => {
                const r = await api("/backup", {});
                message.success(`已备份 ${r.count} 个文件`);
                await load();
              }}
            >
              创建备份
            </Button>
            <Table
              rowKey="id"
              style={{ marginTop: 20 }}
              dataSource={backups}
              columns={[
                { title: "备份", dataIndex: "id", ellipsis: true },
                {
                  title: "操作",
                  render: (_, r) => (
                    <a
                      onClick={async () => {
                        const plan = await api("/backups/plan", { id: r.id });
                        modal.confirm({
                          title: "确认恢复备份",
                          content: (
                            <>
                              <p>
                                仅恢复备份中不同的文件，不删除备份之外的新文件；恢复会形成待发布修改。
                              </p>
                              <pre className="log">
                                {plan.changes
                                  .map((c: any) => c.path)
                                  .join("\n") || "没有差异"}
                              </pre>
                            </>
                          ),
                          onOk: async () => {
                            await api("/plan/apply", { id: plan.id });
                            message.success("已恢复到本地");
                          },
                        });
                      }}
                    >
                      预览恢复差异
                    </a>
                  ),
                },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </>
  );
}
