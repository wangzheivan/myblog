import { CmsError } from "../shared/types.js";

/** Accept any valid host; browser mutations must still use the same origin. */
export function accessPolicy() {
  return {
    host(host: string) {
      try {
        const url = new URL(`http://${host}`);
        if (
          !host ||
          /[\s/\\@?#]/.test(host) ||
          url.username ||
          url.password
        )
          throw new Error("invalid host");
      } catch {
        throw new CmsError(403, "无效的访问地址");
      }
    },
    origin(host: string, origin: string | undefined, protocol = "http") {
      if (!origin) return;
      if (origin === new URL(`${protocol}://${host}`).origin) return;
      throw new CmsError(403, "拒绝跨来源请求");
    },
  };
}
