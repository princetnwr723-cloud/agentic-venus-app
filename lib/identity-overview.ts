// The agent profile's email overview, normalized before it is trusted.
//
// In the bundled phone app there is no Next server, so fetch("/api/identity")
// can return fallback HTML with a 200, an empty object, or fail outright.
// The profile must never crash on that: anything that is not a real overview
// becomes the empty overview (no email, no mail, no services, no log) and the
// screen shows its calm local state instead. Pure, for tests.

export type IdentityMailItem = {
  id: string; from: string; domain: string; subject: string; at: string;
  intro: string; body: string; codes: string[]; links: string[];
};
export type IdentityService = {
  domain: string; mails: number; lastAt: string; lastSubject: string;
  codes: string[]; used: boolean;
};
export type IdentityLogRow = { at: number; kind: string; site: string; text: string };
export type IdentityOverview = {
  enabled: boolean;
  address: string | null;
  mails: IdentityMailItem[];
  services: IdentityService[];
  log: IdentityLogRow[];
  mailError?: string;
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};

export function emptyIdentityOverview(): IdentityOverview {
  return { enabled: false, address: null, mails: [], services: [], log: [] };
}

/**
 * True only for a real overview answer from the server. The bundled app's
 * fallback (HTML, {}, null, an error page parsed as JSON) is not one, so the
 * caller can show "email is not set up in the app yet" instead of trusting it.
 */
export function hasIdentityOverviewShape(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  return typeof raw.enabled === "boolean"
    && Array.isArray(raw.mails)
    && Array.isArray(raw.services)
    && Array.isArray(raw.log);
}

/** Any input at all -> a safe overview. Arrays default [], address null, enabled false. */
export function normalizeIdentityOverview(raw: unknown): IdentityOverview {
  if (!isRecord(raw)) return emptyIdentityOverview();
  const address = str(raw.address).trim();
  const mailError = str(raw.mailError).trim();
  return {
    enabled: raw.enabled === true,
    address: address || null,
    mails: (Array.isArray(raw.mails) ? raw.mails : []).filter(isRecord).map((m, i) => ({
      id: str(m.id) || `mail-${i}`,
      from: str(m.from),
      domain: str(m.domain),
      subject: str(m.subject),
      at: str(m.at),
      intro: str(m.intro),
      body: str(m.body),
      codes: strList(m.codes),
      links: strList(m.links),
    })),
    services: (Array.isArray(raw.services) ? raw.services : []).filter(isRecord).map((sv) => ({
      domain: str(sv.domain),
      mails: num(sv.mails),
      lastAt: str(sv.lastAt),
      lastSubject: str(sv.lastSubject),
      codes: strList(sv.codes),
      used: sv.used === true,
    })),
    log: (Array.isArray(raw.log) ? raw.log : []).filter(isRecord).map((l) => ({
      at: num(l.at),
      kind: str(l.kind),
      site: str(l.site),
      text: str(l.text),
    })),
    ...(mailError ? { mailError } : {}),
  };
}
