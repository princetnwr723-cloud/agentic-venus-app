// Shape guards for the Connectors screen responses.
//
// The bundled app has no Next server, so a stray fetch("/api/composio")
// returns the fallback page: HTTP 200 with a body that parses as {}.
// ComposioHub used to trust that shape (st.apps undefined -> spread crash,
// "Connectors could not open"). Every server/postman response now passes
// through these normalizers first, so {} / null / wrong types become a safe
// empty state instead of a crash. Pure functions, unit-tested.

export type ConnectorToolkit = {
  slug: string;
  name: string;
  logo: string;
  description: string;
  toolsCount: number;
  categories: string[];
  managed: boolean;
  noAuth: boolean;
};

export type ConnectorTool = {
  slug: string;
  name: string;
  description: string;
  params: string;
  risk: "read" | "write";
};

export type ConnectorsState = {
  configured: boolean;
  connected: string[];
  waiting: string[];
  universal: string[];
  chat: string[];
  auto: string[];
  apps: ConnectorToolkit[];
};

export type ConnectorsPage = {
  items: ConnectorToolkit[];
  total: number;
  page: number;
  pages: number;
  categories: Array<{ name: string; count: number }>;
};

export const EMPTY_CONNECTORS_STATE: ConnectorsState = {
  configured: true, connected: [], waiting: [], universal: [], chat: [], auto: [], apps: [],
};

export const EMPTY_CONNECTORS_PAGE: ConnectorsPage = {
  items: [], total: 0, page: 1, pages: 1, categories: [],
};

const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

const asString = (v: unknown): string => (typeof v === "string" ? v : "");

const asStringList = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0))] : [];

const asCount = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
};

export function normalizeToolkit(v: unknown): ConnectorToolkit | null {
  const t = asRecord(v);
  const slug = asString(t.slug).trim().toLowerCase();
  if (!slug) return null;
  return {
    slug,
    name: asString(t.name).trim() || slug,
    logo: asString(t.logo),
    description: asString(t.description),
    toolsCount: asCount(t.toolsCount, 0),
    categories: asStringList(t.categories),
    managed: t.managed === true,
    noAuth: t.noAuth === true,
  };
}

const normalizeToolkits = (v: unknown): ConnectorToolkit[] =>
  Array.isArray(v) ? v.map(normalizeToolkit).filter((t): t is ConnectorToolkit => t !== null) : [];

/**
 * Any /api/composio or postman "state" body -> a state the screen can render.
 * configured is true only when the body explicitly says so OR carries real
 * state fields; a bare {} (fallback page / not set up) reads as
 * configured:false so the screen opens with the friendly setup note
 * instead of crashing or pretending everything is connected.
 */
export function normalizeConnectorsState(v: unknown): ConnectorsState {
  const d = asRecord(v);
  const hasStateFields = ["connected", "waiting", "universal", "chat", "auto", "apps"].some((k) => Array.isArray(d[k]));
  return {
    configured: d.configured === true || (d.configured !== false && hasStateFields),
    connected: asStringList(d.connected),
    waiting: asStringList(d.waiting),
    universal: asStringList(d.universal),
    chat: asStringList(d.chat),
    auto: asStringList(d.auto),
    apps: normalizeToolkits(d.apps),
  };
}

export function normalizeConnectorsPage(v: unknown): ConnectorsPage {
  const d = asRecord(v);
  const items = normalizeToolkits(d.items);
  const categories = Array.isArray(d.categories)
    ? d.categories
        .map((c) => {
          const r = asRecord(c);
          const name = asString(r.name).trim();
          return name ? { name, count: asCount(r.count, 0) } : null;
        })
        .filter((c): c is { name: string; count: number } => c !== null)
    : [];
  return {
    items,
    total: asCount(d.total, items.length),
    page: Math.max(1, asCount(d.page, 1)),
    pages: Math.max(1, asCount(d.pages, 1)),
    categories,
  };
}

export function normalizeConnectorTools(v: unknown): ConnectorTool[] {
  const rows = Array.isArray(v) ? v : asRecord(v).tools;
  if (!Array.isArray(rows)) return [];
  const out: ConnectorTool[] = [];
  for (const item of rows) {
    const t = asRecord(item);
    const slug = asString(t.slug).trim();
    if (!slug) continue;
    out.push({
      slug,
      name: asString(t.name).trim() || slug,
      description: asString(t.description),
      params: asString(t.params),
      risk: t.risk === "read" ? "read" : "write",
    });
  }
  return out;
}
