export interface Config {
  repository: string;
  branch: string;
  name: string;
  email: string;
  token: string;
  cloudflare?: { token: string; account: string; project: string };
  autoSaveSeconds?: number;
}
export interface Article {
  path: string;
  hash: string;
  fields: Record<string, unknown>;
  body?: string;
  raw?: string;
  format: string;
  bundle: boolean;
  error?: string;
  url?: string;
  pending?: boolean;
}
export interface Change {
  path: string;
  hash: string | null;
  baseHash: string | null;
  group: string;
}
export interface Job {
  id: string;
  created: string;
  state: string;
  paths: string[];
  sha?: string;
  error?: string;
  deployment?: string;
  logs: string[];
}
export class CmsError extends Error {
  constructor(
    public statusCode: number,
    message: string,
  ) {
    super(message);
  }
}
