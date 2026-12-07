import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const envPath = join(dirname(fileURLToPath(import.meta.url)), "..", ".env");
if (existsSync(envPath)) process.loadEnvFile(envPath);

export type ServiceAccount = {
  clientEmail: string;
  privateKey: string;
};

export type Config = {
  telegramToken: string;
  allowedUserIds: number[];
  serviceAccount: ServiceAccount;
  webPropertyId: string;
  appPropertyId: string;
  timezone: string;
  dailyCron: string;
  port: number;
};

function loadServiceAccount(raw: string): ServiceAccount {
  const trimmed = raw.trim().replace(/^['"]|['"]$/g, "");
  try {
    const parsed = JSON.parse(trimmed) as { client_email?: string; private_key?: string };
    if (parsed.client_email && parsed.private_key) {
      return { clientEmail: parsed.client_email, privateKey: normalizeKey(parsed.private_key) };
    }
  } catch {}
  const clientEmail = trimmed.match(/"client_email"\s*:\s*"([^"]+)"/)?.[1];
  const privateKey = trimmed.match(/"private_key"\s*:\s*"([\s\S]*?)"\s*,/)?.[1];
  if (!clientEmail || !privateKey) throw new Error("GA_SERVICE_ACCOUNT_JSON is not a service account key");
  return { clientEmail, privateKey: normalizeKey(privateKey) };
}

function normalizeKey(key: string): string {
  return key.includes("\\n") ? key.replaceAll("\\n", "\n") : key;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

export function loadConfig(): Config {
  const allowedUserIds = (process.env.TELEGRAM_ALLOWED_USER_IDS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => Number(item))
    .filter((item) => Number.isInteger(item));

  return {
    telegramToken: required("TELEGRAM_BOT_TOKEN"),
    allowedUserIds,
    serviceAccount: loadServiceAccount(required("GA_SERVICE_ACCOUNT_JSON")),
    webPropertyId: process.env.GA_WEB_PROPERTY_ID?.trim() || "564210434",
    appPropertyId: process.env.GA_APP_PROPERTY_ID?.trim() || "453785140",
    timezone: process.env.REPORT_TIMEZONE?.trim() || "Europe/Kyiv",
    dailyCron: process.env.DAILY_REPORT_CRON?.trim() || "30 9 * * *",
    port: Number(process.env.PORT ?? 8080),
  };
}
