import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { Alert } from "antd";
export function Markdown({
  body,
  articlePath,
}: {
  body: string;
  articlePath: string;
}) {
  return (
    <div className="markdown">
      <Alert
        type="info"
        showIcon
        message="即时预览用于写作；Shortcode、主题及数学开关以 Hugo 实际预览为准。"
      />
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          img: ({ src, alt }) => {
            let url = src || "";
            if (url.startsWith("/uploads/") || url.startsWith("/images/"))
              url = "/media" + url;
            else if (!/^(https?:|\/)/.test(url)) {
              const directory = articlePath
                .replace(/^content\/posts\//, "")
                .split("/")
                .slice(0, -1)
                .join("/");
              url = "/media/bundle/" + directory + "/" + url;
            }
            return <img src={url} alt={alt} loading="lazy" />;
          },
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}
