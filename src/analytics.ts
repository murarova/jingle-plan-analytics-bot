import { createSign } from "node:crypto";
import type { DateRange } from "./dates.js";
import type { ServiceAccount } from "./config.js";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/analytics.readonly";

type Token = {
  value: string;
  expiresAt: number;
};

type ReportResponse = {
  dimensionHeaders?: Array<{ name?: string }>;
  metricHeaders?: Array<{ name?: string }>;
  rows?: Array<{
    dimensionValues?: Array<{ value?: string }>;
    metricValues?: Array<{ value?: string }>;
  }>;
};

export type Table = {
  columns: string[];
  rows: string[][];
};

export type StringMatch = {
  field: string;
  match: "EXACT" | "CONTAINS";
  value: string;
};

export type DimensionFilter = StringMatch | { anyOf: StringMatch[] };

export class Analytics {
  private token?: Token;
  private pending?: Promise<string>;

  constructor(private readonly account: ServiceAccount) {}

  async query(
    propertyId: string,
    metrics: string[],
    range: DateRange,
    options?: { dimensions?: string[]; filter?: DimensionFilter },
  ): Promise<Table> {
    const dimensions = options?.dimensions ?? [];
    const body: Record<string, unknown> = {
      dateRanges: [{ startDate: range.start, endDate: range.end }],
      metrics: metrics.map((name) => ({ name })),
      limit: "10000",
    };
    if (dimensions.length > 0) {
      body.dimensions = dimensions.map((name) => ({ name }));
    }
    if (options?.filter) {
      body.dimensionFilter = toDimensionFilter(options.filter);
    }
    const data = (await this.request(propertyId, body)) as ReportResponse;
    return toTable(data, dimensions, metrics);
  }

  private async request(propertyId: string, body: Record<string, unknown>, retry = true): Promise<unknown> {
    const response = await fetch(
      `https://analyticsdata.googleapis.com/v1beta/properties/${encodeURIComponent(propertyId)}:runReport`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (retry && (response.status === 401 || response.status === 429 || response.status >= 500)) {
      if (response.status === 401) this.token = undefined;
      await delay(response.status === 429 ? 2000 : 500);
      return this.request(propertyId, body, false);
    }
    if (!response.ok) {
      throw new Error(await errorMessage(response));
    }
    return response.json();
  }

  private async accessToken(): Promise<string> {
    const now = Date.now();
    if (this.token && this.token.expiresAt > now + 60_000) return this.token.value;
    if (!this.pending) {
      this.pending = this.fetchToken().finally(() => {
        this.pending = undefined;
      });
    }
    return this.pending;
  }

  private async fetchToken(): Promise<string> {
    const assertion = signJwt(this.account);
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion,
      }),
    });
    const body = (await response.json()) as { access_token?: string; expires_in?: number; error_description?: string };
    if (!response.ok || !body.access_token) {
      throw new Error(body.error_description ?? "Google token request failed");
    }
    this.token = {
      value: body.access_token,
      expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000,
    };
    return body.access_token;
  }
}

function signJwt(account: ServiceAccount): string {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + 3600,
    }),
  );
  const unsigned = `${header}.${payload}`;
  const sign = createSign("RSA-SHA256");
  sign.update(unsigned);
  sign.end();
  return `${unsigned}.${sign.sign(account.privateKey).toString("base64url")}`;
}

function toDimensionFilter(filter: DimensionFilter): unknown {
  if ("anyOf" in filter) {
    return { orGroup: { expressions: filter.anyOf.map(toExpression) } };
  }
  return toExpression(filter);
}

function toExpression(match: StringMatch): unknown {
  return {
    filter: {
      fieldName: match.field,
      stringFilter: {
        matchType: match.match,
        value: match.value,
        caseSensitive: false,
      },
    },
  };
}

function toTable(data: ReportResponse, dimensions: string[], metrics: string[]): Table {
  const columns = [
    ...(data.dimensionHeaders?.map((header) => header.name ?? "") ?? dimensions),
    ...(data.metricHeaders?.map((header) => header.name ?? "") ?? metrics),
  ];
  const rows = (data.rows ?? []).map((row) => [
    ...(row.dimensionValues ?? []).map((value) => value.value ?? ""),
    ...(row.metricValues ?? []).map((value) => value.value ?? ""),
  ]);
  return { columns, rows };
}

async function errorMessage(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? `Analytics HTTP ${response.status}`;
}

function base64url(value: string): string {
  return Buffer.from(value).toString("base64url");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function numberAt(table: Table, column: string, rowIndex = 0): number {
  const index = table.columns.indexOf(column);
  const raw = table.rows[rowIndex]?.[index] ?? "";
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

export function columnMap(table: Table, keyColumn: string, valueColumn: string): Map<string, number> {
  const keyIndex = table.columns.indexOf(keyColumn);
  const valueIndex = table.columns.indexOf(valueColumn);
  const map = new Map<string, number>();
  for (const row of table.rows) {
    const key = row[keyIndex] ?? "";
    const value = Number(row[valueIndex] ?? "");
    if (!key || !Number.isFinite(value)) continue;
    map.set(key, value);
  }
  return map;
}
