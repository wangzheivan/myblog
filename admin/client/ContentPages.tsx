import { useEffect, useState } from "react";
import {
  App,
  Alert,
  Button,
  Card,
  Form,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Upload,
} from "antd";
import type { Article } from "../shared/types";
import { api, date, query, strings } from "./api";
export function ArticleList({
  articles,
  onEdit,
  onRefresh,
}: {
  articles: Article[];
  onEdit: (a: Article) => void;
  onRefresh: () => void;
}) {
  const { message, modal } = App.useApp();
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string>();
  const [tag, setTag] = useState<string>();
  const [series, setSeries] = useState<string>();
  const [draft, setDraft] = useState<string>();
  const [selected, setSelected] = useState<React.Key[]>([]);
  const [raw, setRaw] = useState("");
  const [rawTitle, setRawTitle] = useState("");
  const [imports, setImports] = useState<any[]>([]);
  const [importBusy, setImportBusy] = useState(false);
  const choices = (key: string) =>
    [...new Set(articles.flatMap((a) => strings(a.fields[key])))].map(
      (value) => ({ value, label: value }),
    );
  const filtered = articles.filter(
    (a) =>
      (!search ||
        ((a.raw || "") + " " + a.path)
          .toLowerCase()
          .includes(search.toLowerCase())) &&
      (!category || strings(a.fields.categories).includes(category)) &&
      (!tag || strings(a.fields.tags).includes(tag)) &&
      (!series || strings(a.fields.series).includes(series)) &&
      (!draft || String(!!a.fields.draft) === draft),
  );
  async function remove(a: Article) {
    modal.confirm({
      title: "将文章移到回收站？",
      content:
        "已发布文章删除并发布后，其线上链接可能失效。Bundle 专属资源会一同进入回收站。",
      okButtonProps: { danger: true },
      onOk: async () => {
        await api("/article/delete", { path: a.path, expected: a.hash });
        message.success("已移到回收站");
        onRefresh();
      },
    });
  }
  async function diff(a: Article) {
    const r = await api("/diff?path=" + query(a.path));
    setRaw(r.diff || "没有本地差异");
    setRawTitle("Git 修改差异");
  }
  async function history(a: Article) {
    const r = await api("/history?path=" + query(a.path));
    let sha = "";
    modal.confirm({
      title: "恢复历史版本",
      width: 800,
      content: (
        <>
          <pre className="log">{r.log || "暂无记录"}</pre>
          <Input
            placeholder="输入上方完整提交 SHA"
            onChange={(e) => {
              sha = e.target.value;
            }}
          />
          <p>恢复仅产生本地待发布修改，需要再次验证和发布。</p>
        </>
      ),
      onOk: async () => {
        await api("/history/restore", { path: a.path, sha, expected: a.hash });
        message.success("已恢复为本地修改");
        onRefresh();
      },
    });
  }
  async function importFiles(files: File[]) {
    const parsed = [];
    for (const file of files) {
      if (!/\.(md|markdown)$/i.test(file.name)) {
        message.warning("忽略非 Markdown 文件：" + file.name);
        continue;
      }
      try {
        const r = await api("/import/parse", {
          raw: await file.text(),
          name: file.name,
        });
        parsed.push({
          ...r,
          path: "content/posts/imported/" + file.name,
          fields: { ...r.fields, draft: r.fields.draft ?? true },
        });
      } catch (e: any) {
        message.error(file.name + "：" + e.message);
      }
    }
    setImports(parsed);
  }
  async function saveImports() {
    setImportBusy(true);
    try {
      for (const item of imports) {
        await api("/article", {
          path: item.path,
          expected: null,
          fields: item.fields,
          body: item.body,
        });
        setImports((rows) => rows.filter((x) => x !== item));
      }
      message.success("导入完成，文件仅保存在本地");
      onRefresh();
    } catch (e: any) {
      message.error(e.message + "；已成功保存的条目已从列表移除");
      onRefresh();
    } finally {
      setImportBusy(false);
    }
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">YOUR KNOWLEDGE BASE</span>
          <h1>
            文章管理 <span className="count">{articles.length}</span>
          </h1>
          <p>组织知识，专注写作。所有内容直接存储为 Hugo Markdown。</p>
        </div>
        <Space>
          <Upload
            multiple
            accept=".md,.markdown"
            showUploadList={false}
            beforeUpload={(_file, list) => {
              if (_file === list[0]) void importFiles(list);
              return false;
            }}
          >
            <Button>导入 Markdown</Button>
          </Upload>
          <Button
            type="primary"
            onClick={() =>
              onEdit({
                path: "content/posts/linux/new-article.md",
                hash: "",
                fields: { draft: true },
                body: "",
                format: "yaml",
                bundle: false,
              })
            }
          >
            ＋ 新建文章
          </Button>
        </Space>
      </div>
      <Card>
        <Space wrap className="filters">
          <Input.Search
            placeholder="搜索标题、正文、路径…"
            allowClear
            style={{ width: 270 }}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select
            allowClear
            placeholder="全部分类"
            style={{ width: 140 }}
            options={choices("categories")}
            onChange={setCategory}
          />
          <Select
            allowClear
            placeholder="全部标签"
            style={{ width: 140 }}
            options={choices("tags")}
            onChange={setTag}
          />
          <Select
            allowClear
            placeholder="全部专题"
            style={{ width: 150 }}
            options={choices("series")}
            onChange={setSeries}
          />
          <Select
            allowClear
            placeholder="全部状态"
            style={{ width: 130 }}
            options={[
              { value: "true", label: "草稿" },
              { value: "false", label: "非草稿" },
            ]}
            onChange={setDraft}
          />
        </Space>
        <Space className="filters">
          <span className="muted">已选择 {selected.length} 篇</span>
          <Button
            disabled={!selected.length}
            onClick={() =>
              modal.confirm({
                title: "批量调整所选文章",
                content: (
                  <BatchFields
                    onApply={async (patch) => {
                      const plan = await api("/articles/plan", {
                        items: selected.map((p) => ({
                          path: p,
                          expected: articles.find((a) => a.path === p)!.hash,
                        })),
                        fields: patch,
                      });
                      modal.confirm({
                        title: `确认修改 ${plan.changes.length} 篇文章`,
                        width: 800,
                        content: (
                          <>
                            {plan.changes.map((c: any) => (
                              <details key={c.path}>
                                <summary>{c.path}</summary>
                                <pre className="log">{c.raw}</pre>
                              </details>
                            ))}
                          </>
                        ),
                        onOk: async () => {
                          await api("/plan/apply", { id: plan.id });
                          message.success("已保存本地修改");
                          onRefresh();
                        },
                      });
                    }}
                  />
                ),
                okText: "关闭",
                width: 600,
              })
            }
          >
            批量分类 / 标签 / 专题
          </Button>
        </Space>
        <Table
          rowKey="path"
          dataSource={filtered}
          rowSelection={{ selectedRowKeys: selected, onChange: setSelected }}
          pagination={{
            pageSize: 10,
            showSizeChanger: true,
            showTotal: (n) => `共 ${n} 篇文章`,
          }}
          scroll={{ x: 1100 }}
          columns={[
            {
              title: "文章",
              key: "title",
              render: (_, a) => (
                <div>
                  <a className="article-title" onClick={() => onEdit(a)}>
                    {String(a.fields.title || a.path)}
                  </a>
                  <div className="muted small">{a.path}</div>
                  {a.error && <Tag color="red">解析失败：{a.error}</Tag>}
                </div>
              ),
            },
            {
              title: "分类 / 标签",
              key: "terms",
              render: (_, a) => (
                <>
                  {strings(a.fields.categories).map((v) => (
                    <Tag color="blue" key={v}>
                      {v}
                    </Tag>
                  ))}
                  <div className="muted small">
                    {strings(a.fields.tags).slice(0, 4).join(" · ")}
                  </div>
                  {a.fields.series && (
                    <small>{strings(a.fields.series).join(" / ")}</small>
                  )}
                </>
              ),
            },
            {
              title: "状态",
              render: (_, a) => (
                <>
                  <Tag color={a.fields.draft ? "gold" : "green"}>
                    {a.fields.draft ? "草稿" : "非草稿"}
                  </Tag>
                  {a.pending && <Tag color="blue">待发布</Tag>}
                  {a.fields.featured && <Tag>推荐</Tag>}
                  {a.bundle && <Tag>Bundle</Tag>}
                </>
              ),
            },
            {
              title: "创建 / 修改时间",
              sorter: (a, b) =>
                String(a.fields.lastmod || a.fields.date).localeCompare(
                  String(b.fields.lastmod || b.fields.date),
                ),
              render: (_, a) => (
                <div className="small">
                  {date(a.fields.date)}
                  <div className="muted">{date(a.fields.lastmod)}</div>
                </div>
              ),
            },
            {
              title: "操作",
              width: 280,
              render: (_, a) => (
                <Space wrap size="small">
                  <a onClick={() => onEdit(a)}>编辑</a>
                  <a
                    onClick={async () => {
                      const copy = await api("/article/copy", {
                        path: a.path,
                        expected: a.hash,
                      });
                      onRefresh();
                      onEdit(copy);
                    }}
                  >
                    复制
                  </a>
                  <a
                    onClick={() => {
                      setRaw(a.raw || "");
                      setRawTitle("原始 Markdown");
                    }}
                  >
                    源码
                  </a>
                  <a onClick={() => diff(a)}>差异</a>
                  <a onClick={() => history(a)}>历史</a>
                  {a.url && (
                    <a href={a.url} target="_blank" rel="noreferrer">
                      线上文章
                    </a>
                  )}
                  <a className="danger" onClick={() => remove(a)}>
                    删除
                  </a>
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Modal
        open={!!rawTitle}
        title={rawTitle}
        width={1000}
        onCancel={() => setRawTitle("")}
        footer={null}
      >
        <pre className="log">{raw}</pre>
      </Modal>
      <Modal
        open={imports.length > 0}
        title="确认 Markdown 导入"
        width={900}
        onCancel={() => setImports([])}
        onOk={saveImports}
        confirmLoading={importBusy}
        okText="保存到本地"
      >
        <Alert
          type="info"
          message="逐项检查标题、路径和元信息；冲突不会覆盖旧文件。可先仅导入一篇，再在编辑器完善内容。"
        />
        {imports.map((item, index) => (
          <Card
            key={index}
            size="small"
            title={item.name}
            style={{ marginTop: 12 }}
          >
            <Input
              addonBefore="路径"
              value={item.path}
              onChange={(e) =>
                setImports((rows) =>
                  rows.map((r, i) =>
                    i === index ? { ...r, path: e.target.value } : r,
                  ),
                )
              }
            />
            <Input
              addonBefore="标题"
              value={item.fields.title}
              onChange={(e) =>
                setImports((rows) =>
                  rows.map((r, i) =>
                    i === index
                      ? { ...r, fields: { ...r.fields, title: e.target.value } }
                      : r,
                  ),
                )
              }
            />
            <pre className="log">
              {JSON.stringify(item.fields, null, 2)}
              {"\n"}
              {item.body.slice(0, 600)}
            </pre>
          </Card>
        ))}
      </Modal>
    </>
  );
}
function BatchFields({
  onApply,
}: {
  onApply: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [form] = Form.useForm();
  const { modal } = App.useApp();
  return (
    <Form
      form={form}
      layout="vertical"
      onFinish={(values) => {
        const patch = Object.fromEntries(
          Object.entries(values).filter(([, v]) => v !== undefined),
        );
        void onApply(patch);
      }}
    >
      <Form.Item name="categories" label="分类">
        <Select mode="tags" />
      </Form.Item>
      <Form.Item name="tags" label="标签">
        <Select mode="tags" />
      </Form.Item>
      <Form.Item name="series" label="专题">
        <Input />
      </Form.Item>
      <Button type="primary" htmlType="submit">
        预览并确认应用
      </Button>
    </Form>
  );
}
export function TaxonomyPage({
  kind,
  onRefresh,
}: {
  kind: string;
  onRefresh: () => void;
}) {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const label = ({ tags: "标签", categories: "分类", series: "专题" } as any)[
    kind
  ];
  const load = () => api("/taxonomy/" + kind).then(setRows);
  useEffect(() => {
    void load();
  }, [kind]);
  async function plan(from: string, to: string) {
    const r = await api("/taxonomy/" + kind + "/plan", { from, to });
    modal.confirm({
      title: `确认${to ? "重命名 / 合并" : "删除"}${label}`,
      width: 800,
      content: (
        <>
          <Alert type="warning" message={r.urlWarning} />
          <p>将影响 {r.changes.length} 个文件</p>
          {r.changes.map((c: any) => (
            <details key={c.path}>
              <summary>{c.path}</summary>
              <pre className="log">{c.raw || "删除元数据文件"}</pre>
            </details>
          ))}
        </>
      ),
      onOk: async () => {
        await api("/plan/apply", { id: r.id });
        message.success("已应用到本地");
        await load();
        onRefresh();
      },
    });
  }
  function create() {
    let name = "",
      description = "";
    modal.confirm({
      title: "新建" + label,
      content: (
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input
            placeholder="名称"
            onChange={(e) => {
              name = e.target.value;
            }}
          />
          <Input.TextArea
            placeholder="描述"
            onChange={(e) => {
              description = e.target.value;
            }}
          />
        </Space>
      ),
      onOk: async () => {
        await api("/taxonomy/" + kind, { name, description });
        await load();
        onRefresh();
      },
    });
  }
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">CONTENT ORGANIZATION</span>
          <h1>{label}管理</h1>
          <p>重命名、合并或删除前，先检查受影响的文章。</p>
        </div>
        <Button type="primary" onClick={create}>
          ＋ 新建{label}
        </Button>
      </div>
      <Card>
        <Input.Search
          placeholder={"搜索" + label}
          onChange={(e) => setSearch(e.target.value)}
          style={{ width: 280, marginBottom: 20 }}
        />
        <Table
          rowKey="name"
          dataSource={rows.filter((r) => r.name.includes(search))}
          columns={[
            { title: "名称", dataIndex: "name" },
            { title: "文章数", dataIndex: "count" },
            {
              title: "文章",
              render: (_, r) => (
                <details>
                  <summary>查看文章列表</summary>
                  {r.paths.map((p: string) => (
                    <div key={p}>{p}</div>
                  ))}
                </details>
              ),
            },
            {
              title: "操作",
              render: (_, r) => (
                <Space>
                  <a
                    onClick={() => {
                      let target = r.name;
                      modal.confirm({
                        title: "重命名 / 合并到已有名称",
                        content: (
                          <Input
                            defaultValue={target}
                            onChange={(e) => {
                              target = e.target.value;
                            }}
                          />
                        ),
                        onOk: () => plan(r.name, target),
                      });
                    }}
                  >
                    重命名 / 合并
                  </a>
                  {r.metadata && (
                    <a
                      onClick={() => {
                        let description = r.metadata.fields.description || "",
                          cover = r.metadata.fields.cover || "";
                        modal.confirm({
                          title: "编辑描述与封面",
                          content: (
                            <Space
                              direction="vertical"
                              style={{ width: "100%" }}
                            >
                              <Input.TextArea
                                defaultValue={description}
                                onChange={(e) => {
                                  description = e.target.value;
                                }}
                              />
                              <Input
                                placeholder="封面 URL"
                                defaultValue={cover}
                                onChange={(e) => {
                                  cover = e.target.value;
                                }}
                              />
                            </Space>
                          ),
                          onOk: async () => {
                            await api("/taxonomy/metadata", {
                              path: r.metadata.path,
                              expected: r.metadata.hash,
                              description,
                              cover,
                            });
                            await load();
                          },
                        });
                      }}
                    >
                      展示信息
                    </a>
                  )}
                  <a className="danger" onClick={() => plan(r.name, "")}>
                    删除
                  </a>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
export function MediaPage() {
  const { message, modal } = App.useApp();
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const load = () => api("/media").then(setRows);
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <div className="page-heading">
        <div>
          <span className="eyebrow">ASSET LIBRARY</span>
          <h1>媒体资源库</h1>
          <p>图片保存在 static/uploads，按年、月归档。</p>
        </div>
        <Upload
          multiple
          accept=".png,.jpg,.jpeg,.webp,.gif,.svg"
          showUploadList={false}
          beforeUpload={(file) => {
            const fd = new FormData();
            fd.append("file", file);
            void api("/media", undefined, fd)
              .then(() => {
                message.success("上传成功");
                void load();
              })
              .catch((e) => message.error(e.message));
            return false;
          }}
        >
          <Button type="primary">＋ 上传图片</Button>
        </Upload>
      </div>
      <Card>
        <Input.Search
          placeholder="搜索文件路径"
          style={{ width: 300, marginBottom: 20 }}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="media-grid">
          {rows
            .filter((r) => r.path.includes(search))
            .map((r) => (
              <Card
                key={r.path}
                size="small"
                cover={
                  <img src={r.previewUrl || "/media" + r.url} alt={r.url} />
                }
              >
                <p className="small">{r.url}</p>
                <p className="muted">{(r.size / 1024).toFixed(1)} KB</p>
                <p className="small">{r.reference}</p>
                <Space>
                  <a
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(r.url)
                        .then(() => message.success("链接已复制"));
                    }}
                  >
                    复制链接
                  </a>
                  {!r.bundle && (
                    <a
                      className="danger"
                      onClick={() =>
                        modal.confirm({
                          title: "删除图片？",
                          content:
                            r.reference +
                            "。删除并发布后可能影响文章图片，请确认引用。",
                          onOk: async () => {
                            await api("/media/delete", {
                              path: r.path,
                              expected: r.hash,
                              confirmed: true,
                            });
                            await load();
                          },
                        })
                      }
                    >
                      删除
                    </a>
                  )}
                  {r.bundle && <span className="muted">随 Bundle 管理</span>}
                </Space>
              </Card>
            ))}
        </div>
      </Card>
    </>
  );
}
export function TrashPage({ onRefresh }: { onRefresh: () => void }) {
  const { modal } = App.useApp();
  const [rows, setRows] = useState<any[]>([]);
  const load = () => api("/trash").then(setRows);
  useEffect(() => {
    void load();
  }, []);
  return (
    <>
      <div className="page-heading">
        <h1>回收站</h1>
      </div>
      <Card>
        <Table
          rowKey="id"
          dataSource={rows}
          columns={[
            { title: "内容", dataIndex: "title" },
            { title: "删除时间", render: (_, r) => date(r.created) },
            { title: "文件", render: (_, r) => r.paths.join("、") },
            {
              title: "操作",
              render: (_, r) => (
                <Space>
                  <a
                    onClick={async () => {
                      await api("/trash/restore", { id: r.id });
                      await load();
                      onRefresh();
                    }}
                  >
                    恢复
                  </a>
                  <a
                    className="danger"
                    onClick={() =>
                      modal.confirm({
                        title: "永久删除回收副本？",
                        content:
                          "此操作不能通过回收站恢复；Git 历史中的已提交内容仍保留。",
                        onOk: async () => {
                          await api("/trash/purge", { id: r.id });
                          await load();
                        },
                      })
                    }
                  >
                    彻底删除
                  </a>
                </Space>
              ),
            },
          ]}
        />
      </Card>
    </>
  );
}
