let csrf = "";
export async function api<T = any>(
  url: string,
  body?: unknown,
  form?: FormData,
): Promise<T> {
  const response = await fetch("/api" + url, {
    credentials: "same-origin",
    method: body !== undefined || form ? "POST" : "GET",
    headers: {
      ...(form ? {} : { "Content-Type": "application/json" }),
      "X-CSRF-Token": csrf,
    },
    body: form || (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "操作失败");
  return data;
}
export async function session() {
  const s = await api("/session");
  csrf = s.csrf;
  return s;
}
export const query = (s: string) => encodeURIComponent(s);
export const date = (v: unknown) => {
  if (!v) return "—";
  const parsed = new Date(String(v));
  return Number.isNaN(parsed.getTime())
    ? String(v)
    : parsed.toLocaleString("zh-CN", { hour12: false });
};
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : v ? [String(v)] : [];
