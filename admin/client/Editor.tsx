import { useEffect, useRef, useState } from "react";
import {
  App,
  Alert,
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Upload,
} from "antd";
import CodeMirror from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import type { Article } from "../shared/types";
import { api, query, strings } from "./api";
import { Markdown } from "./Markdown";
export const templates: Record<string, string> = {
  技术教程:
    "## 背景\n\n## 适用场景\n\n## 前置条件\n\n## 实践步骤\n\n## 验证\n\n## 常见问题\n",
  故障排查:
    "## 故障现象\n\n## 环境\n\n## 排查过程\n\n## 根因\n\n## 解决方法\n\n## 验证\n",
  安装部署: "## 环境要求\n\n## 安装步骤\n\n## 配置\n\n## 验证\n\n## 回滚\n",
  实践记录: "## 目标\n\n## 环境\n\n## 操作记录\n\n## 结果\n",
  技术总结: "## 背景\n\n## 核心要点\n\n## 实践经验\n\n## 参考资料\n",
  普通随笔: "",
};
export function Editor({
  initial,
  onSaved,
  onClose,
  dark,
}: {
  initial: Article;
  onSaved: (a: Article) => void;
  onClose: () => void;
  dark: boolean;
}) {
  const { message, modal } = App.useApp();
  const [form] = Form.useForm();
  const [body, setBody] = useState(initial.body || "");
  const [file, setFile] = useState(initial.path);
  const [base, setBase] = useState(initial.hash || null);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [full, setFull] = useState(false);
  const [mode, setMode] = useState("split");
  const [options, setOptions] = useState<Record<string, string[]>>({});
  const [media, setMedia] = useState<any[]>([]);
  const [mediaOpen, setMediaOpen] = useState(false);
  const [selectCover, setSelectCover] = useState(false);
  const [autoSaveSeconds, setAutoSaveSeconds] = useState(15);
  const manualSlug = useRef(false);
  const bodyRef = useRef(body);
  bodyRef.current = body;
  useEffect(() => {
    form.setFieldsValue({
      ...initial.fields,
      categories: strings(initial.fields.categories),
      tags: strings(initial.fields.tags),
      series: Array.isArray(initial.fields.series)
        ? strings(initial.fields.series)
        : strings(initial.fields.series)[0] || "",
      date: initial.fields.date
        ? String(initial.fields.date)
        : new Date().toISOString(),
      draft: initial.fields.draft ?? true,
      author: initial.fields.author || "Ivan",
      cover: initial.fields.cover || "/images/tech-cover.svg",
    });
    void Promise.all(
      ["categories", "tags", "series"].map(async (kind) => {
        const rows = await api("/taxonomy/" + kind);
        setOptions((o) => ({ ...o, [kind]: rows.map((r: any) => r.name) }));
      }),
    );
    void api("/system").then((s) => setAutoSaveSeconds(s.autoSaveSeconds));
    void api("/draft?path=" + query(initial.path)).then((d) => {
      if (d)
        modal.confirm({
          title:
            d.baseHash === (initial.hash || null)
              ? "发现未保存的写作草稿"
              : "恢复草稿与当前文件版本不同",
          content: "恢复只填入编辑器，不会立即覆盖文件。请比较后再保存。",
          okText: "载入恢复草稿",
          cancelText: "忽略",
          onOk: () => {
            form.setFieldsValue(d.fields);
            setBody(d.body);
            setDirty(true);
          },
        });
    });
  }, []);
  function fields() {
    const values = form.getFieldsValue();
    if (Array.isArray(initial.fields.series))
      values.series = Array.isArray(values.series) ? values.series : [];
    return values;
  }
  const saveRef = useRef<() => void>(() => {});
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        saveRef.current();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    const before = (e: BeforeUnloadEvent) => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before);
    return () => window.removeEventListener("beforeunload", before);
  }, [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const timer = setInterval(() => {
      void api("/draft", {
        path: file,
        baseHash: base,
        fields: fields(),
        body: bodyRef.current,
      }).catch((e) => message.warning("自动恢复草稿未保存：" + e.message));
    }, autoSaveSeconds * 1000);
    return () => clearInterval(timer);
  }, [dirty, file, base, autoSaveSeconds]);
  async function save(publish = false, confirmUrlChange = false) {
    setBusy(true);
    try {
      await form.validateFields();
      const a = await api<Article>("/article", {
        path: file,
        expected: base,
        fields: fields(),
        body,
        confirmUrlChange,
      });
      setBase(a.hash);
      setDirty(false);
      await api("/draft/discard", { path: file });
      onSaved(a);
      message.success("已保存到本地");
      if (publish) {
        const changes = await api("/changes");
        modal.confirm({
          title: "发布文章及相关资源",
          content:
            "将发布所有当前待发布图片和本文所属文件组。其他文章修改不会包含。请先确认文章草稿开关及资源。",
          okText: "验证并发布",
          onOk: async () => {
            const group = changes.find((c: any) => c.path === file)?.group;
            const paths = changes
              .filter(
                (c: any) =>
                  c.path === file ||
                  (group && c.group === group) ||
                  c.path.startsWith("static/uploads/"),
              )
              .map((c: any) => c.path);
            if (!paths.length) {
              message.info("没有待发布修改");
              return;
            }
            await api("/publish", { paths });
            message.success("发布任务已启动，可在发布记录查看");
          },
        });
      }
    } catch (e: any) {
      if (e.message?.includes("可能改变文章 URL"))
        modal.confirm({
          title: "确认文章 URL 变化",
          content: "修改 slug、url 或 aliases 可能影响旧链接。确认保留此修改？",
          onOk: () => save(publish, true),
        });
      else message.error(e.message || "请完善表单");
    } finally {
      setBusy(false);
    }
  }
  saveRef.current = () => {
    void save();
  };
  function insert(text: string) {
    setBody((b) => b + "\n" + text + "\n");
    setDirty(true);
  }
  async function upload(file: File) {
    const fd = new FormData();
    fd.append("file", file);
    const r = await api("/media", undefined, fd);
    insert(`![${file.name}](${r.url})`);
    message.success("图片已上传并插入");
  }
  async function preview() {
    setBusy(true);
    try {
      if (dirty) {
        message.warning("请先保存修改，再生成 Hugo 预览");
        return;
      }
      const r = await api("/preview", {});
      modal.info({
        title: "Hugo 实际预览已生成",
        width: 800,
        content: (
          <>
            <a href={r.url} target="_blank" rel="noreferrer">
              在新标签页打开博客预览
            </a>
            <p>可从首页或文章列表打开本文；下方列出 Hugo 实际生成的路径。</p>
            <pre className="log">{r.list}</pre>
          </>
        ),
      });
    } catch (e: any) {
      message.error(e.message);
    } finally {
      setBusy(false);
    }
  }
  function close() {
    if (dirty)
      modal.confirm({
        title: "离开编辑器？",
        content: "尚有未保存的修改。自动恢复草稿仅在定时间隔到达后保存。",
        onOk: onClose,
      });
    else onClose();
  }
  const editor = (
    <div
      onPaste={(e) => {
        const image = [...e.clipboardData.files].find((f) =>
          f.type.startsWith("image/"),
        );
        if (image) {
          e.preventDefault();
          void upload(image).catch((e) => message.error(e.message));
        }
      }}
    >
      <CodeMirror
        value={body}
        extensions={[markdown()]}
        theme={dark ? "dark" : "light"}
        minHeight="520px"
        onChange={(value) => {
          setBody(value);
          setDirty(true);
        }}
      />
    </div>
  );
  return (
    <div className={full ? "editor-full" : ""}>
      <div className="page-heading">
        <div>
          <span className="eyebrow">CONTENT STUDIO</span>
          <h1>
            {initial.hash ? "编辑文章" : "新建文章"}{" "}
            {dirty && <Tag color="gold">未保存</Tag>}
          </h1>
        </div>
        <Space wrap>
          <Button onClick={close}>返回</Button>
          <Button onClick={() => setFull(!full)}>全屏</Button>
          <Button loading={busy} onClick={preview}>
            Hugo 预览
          </Button>
          <Button loading={busy} onClick={() => save()}>
            保存本地
          </Button>
          <Button type="primary" loading={busy} onClick={() => save(true)}>
            保存并发布
          </Button>
        </Space>
      </div>
      <Row gutter={20}>
        <Col xs={24} xl={17}>
          <Card
            className="writer"
            title={
              <Space>
                <Select
                  value={mode}
                  onChange={setMode}
                  options={[
                    { value: "split", label: "分屏写作" },
                    { value: "source", label: "源码" },
                    { value: "preview", label: "即时预览" },
                  ]}
                />
                <span className="muted">
                  {body.replace(/\s/g, "").length} 字符
                </span>
              </Space>
            }
            extra={
              <Select
                placeholder="插入文章模板"
                style={{ width: 150 }}
                onChange={(value) => {
                  if (body.trim())
                    modal.confirm({
                      title: "替换正文为模板？",
                      onOk: () => {
                        setBody(templates[value]);
                        setDirty(true);
                      },
                    });
                  else {
                    setBody(templates[value]);
                    setDirty(true);
                  }
                }}
                options={Object.keys(templates).map((value) => ({
                  value,
                  label: value,
                }))}
              />
            }
          >
            <Space wrap className="editor-tools">
              {[
                ["标题", "## 标题"],
                ["粗体", "**文字**"],
                ["斜体", "*文字*"],
                ["删除线", "~~文字~~"],
                ["链接", "[说明](https://)"],
                ["引用", "> 引用"],
                ["代码", "```bash\n\n```"],
                ["表格", "| 列名 | 列名 |\n| --- | --- |\n| 内容 | 内容 |"],
                ["列表", "- 条目"],
                ["有序", "1. 条目"],
                ["任务", "- [ ] 任务"],
                ["公式", "$$\nx^2\n$$"],
              ].map(([label, text]) => (
                <Button size="small" key={label} onClick={() => insert(text)}>
                  {label}
                </Button>
              ))}
              <Upload
                showUploadList={false}
                accept="image/*"
                beforeUpload={(file) => {
                  void upload(file).catch((e) => message.error(e.message));
                  return false;
                }}
              >
                <Button size="small">上传图片</Button>
              </Upload>
              <Button
                size="small"
                onClick={async () => {
                  setMedia(await api("/media"));
                  setMediaOpen(true);
                }}
              >
                媒体库
              </Button>
            </Space>
            <div className={mode === "split" ? "split-editor" : ""}>
              {mode !== "preview" && editor}
              {mode !== "source" && <Markdown body={body} articlePath={file} />}
            </div>
          </Card>
        </Col>
        <Col xs={24} xl={7}>
          <Card title="文章信息">
            <Form
              form={form}
              layout="vertical"
              onValuesChange={(changed) => {
                setDirty(true);
                if ("slug" in changed) manualSlug.current = true;
                if ("title" in changed && !base && !manualSlug.current) {
                  const slug = String(changed.title)
                    .normalize("NFKC")
                    .toLowerCase()
                    .replace(/[^\p{L}\p{N}]+/gu, "-")
                    .replace(/^-|-$/g, "");
                  form.setFieldValue("slug", slug);
                  if (initial.path.endsWith("/new-article.md"))
                    setFile(
                      (p) =>
                        p.slice(0, p.lastIndexOf("/") + 1) +
                        (slug || "new-article") +
                        ".md",
                    );
                }
              }}
            >
              <Form.Item label="标题" name="title" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
              <Form.Item label="URL 标识" name="slug">
                <Input />
              </Form.Item>
              <label>文件路径</label>
              <Input
                value={file}
                disabled={!!base}
                onChange={(e) => {
                  setFile(e.target.value);
                  setDirty(true);
                }}
              />
              <p className="muted">如 content/posts/linux/article-slug.md</p>
              <Form.Item label="摘要 / SEO 描述" name="description">
                <Input.TextArea rows={3} showCount maxLength={1000} />
              </Form.Item>
              {["categories", "tags"].map((k) => (
                <Form.Item
                  key={k}
                  label={k === "categories" ? "分类" : "标签"}
                  name={k}
                >
                  <Select
                    mode="tags"
                    options={(options[k] || []).map((value) => ({ value }))}
                  />
                </Form.Item>
              ))}
              <Form.Item label="专题" name="series">
                {Array.isArray(initial.fields.series) ? (
                  <Select
                    mode="tags"
                    options={(options.series || []).map((value) => ({ value }))}
                  />
                ) : (
                  <Input list="series-options" />
                )}
              </Form.Item>
              <Form.Item label="系列排序权重（数字越小越靠前）" name="weight">
                <InputNumber style={{ width: "100%" }} />
              </Form.Item>
              <datalist id="series-options">
                {(options.series || []).map((v) => (
                  <option key={v} value={v} />
                ))}
              </datalist>
              <Form.Item label="作者" name="author">
                <Input />
              </Form.Item>
              <Form.Item label="创建时间" name="date">
                <Input />
              </Form.Item>
              <Form.Item label="封面（修改后同步 Stack image）" name="cover">
                <Input />
              </Form.Item>
              <Button
                size="small"
                style={{ marginBottom: 20 }}
                onClick={async () => {
                  setMedia(await api("/media"));
                  setSelectCover(true);
                  setMediaOpen(true);
                }}
              >
                从媒体库选择封面
              </Button>
              <Form.Item
                label="草稿（打开时不显示到生产站点）"
                name="draft"
                valuePropName="checked"
              >
                <Switch />
              </Form.Item>
              <Form.Item label="推荐" name="featured" valuePropName="checked">
                <Switch />
              </Form.Item>
            </Form>
            <Alert
              type="info"
              message="保存只写本地；发布会构建验证、提交和推送。自动恢复不会触发部署。"
            />
          </Card>
        </Col>
      </Row>
      <Modal
        open={mediaOpen}
        title="选择媒体"
        onCancel={() => setMediaOpen(false)}
        footer={null}
        width={800}
      >
        <div className="media-grid">
          {media.map((m) => (
            <Card
              key={m.path}
              hoverable
              onClick={() => {
                const reference = m.bundle === file ? m.relative : m.url;
                if (selectCover) {
                  form.setFieldValue("cover", reference);
                  setDirty(true);
                } else insert(`![图片说明](${reference})`);
                setMediaOpen(false);
              }}
              cover={<img src={m.previewUrl || "/media" + m.url} alt="" />}
            >
              <small>{m.url}</small>
            </Card>
          ))}
        </div>
      </Modal>
    </div>
  );
}
