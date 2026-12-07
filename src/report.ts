import { Analytics, columnMap, numberAt, type DimensionFilter, type Table } from "./analytics.js";
import type { DateRange } from "./dates.js";
import { formatHeading } from "./dates.js";

export type ReportData = {
  heading: string;
  siteUsers: number;
  siteNewUsers: number;
  instagram: number;
  facebook: number;
  threads: number;
  viewDownload: number;
  androidClicks: number;
  apkStarts: number;
  buyClicks: number;
  appStoreClicks: number;
  siteRevenueUah: number;
  appUsers: number;
  appNewUsers: number;
  androidUsers: number;
  androidNewUsers: number;
  iosUsers: number;
  iosNewUsers: number;
  dayOpened: number;
  dayCompleted: number;
  paywall: number;
  onboardingComplete: number;
  onboardingSkipped: number;
  subscriptionStarted: number;
  promocode: number;
  appRevenueUsd: number;
};

const INSTAGRAM: DimensionFilter = {
  anyOf: [
    { field: "sessionSource", match: "CONTAINS", value: "instagram" },
    { field: "sessionSource", match: "EXACT", value: "ig" },
    { field: "sessionMedium", match: "CONTAINS", value: "instagram" },
  ],
};
const FACEBOOK: DimensionFilter = {
  anyOf: [
    { field: "sessionSource", match: "CONTAINS", value: "facebook" },
    { field: "sessionMedium", match: "CONTAINS", value: "facebook" },
  ],
};
const THREADS: DimensionFilter = {
  anyOf: [
    { field: "sessionSource", match: "CONTAINS", value: "threads" },
    { field: "sessionMedium", match: "CONTAINS", value: "threads" },
  ],
};
const APP_PAYMENTS: DimensionFilter = {
  anyOf: [
    { field: "eventName", match: "EXACT", value: "purchase" },
    { field: "eventName", match: "EXACT", value: "in_app_purchase" },
    { field: "eventName", match: "EXACT", value: "app_store_subscription_renew" },
  ],
};
const SITE_PAYMENTS: DimensionFilter = {
  anyOf: [
    { field: "eventName", match: "EXACT", value: "purchase" },
    { field: "eventName", match: "EXACT", value: "subscribe_payment_result" },
  ],
};

export async function loadReport(
  client: Analytics,
  webPropertyId: string,
  appPropertyId: string,
  range: DateRange,
): Promise<ReportData> {
  const [
    site,
    instagram,
    facebook,
    threads,
    siteEvents,
    siteMoney,
    app,
    platforms,
    appEvents,
    appMoney,
  ] = await Promise.all([
    client.query(webPropertyId, ["activeUsers", "newUsers"], range),
    client.query(webPropertyId, ["activeUsers"], range, { filter: INSTAGRAM }),
    client.query(webPropertyId, ["activeUsers"], range, { filter: FACEBOOK }),
    client.query(webPropertyId, ["activeUsers"], range, { filter: THREADS }),
    client.query(webPropertyId, ["eventCount", "totalUsers"], range, { dimensions: ["eventName"] }),
    client.query(webPropertyId, ["eventValue"], range, { dimensions: ["currencyCode"], filter: SITE_PAYMENTS }),
    client.query(appPropertyId, ["activeUsers", "newUsers"], range),
    client.query(appPropertyId, ["activeUsers", "newUsers"], range, { dimensions: ["platform"] }),
    client.query(appPropertyId, ["eventCount", "totalUsers"], range, { dimensions: ["eventName"] }),
    client.query(appPropertyId, ["purchaseRevenue"], range, { dimensions: ["date", "hour", "eventName"], filter: APP_PAYMENTS }),
  ]);

  const siteEventUsers = columnMap(siteEvents, "eventName", "totalUsers");
  const appEventUsers = columnMap(appEvents, "eventName", "totalUsers");
  const platformRows = platforms.rows.map((row) => ({
    name: valueAt(platforms, "platform", row).toLowerCase(),
    users: Number(valueAt(platforms, "activeUsers", row)) || 0,
    fresh: Number(valueAt(platforms, "newUsers", row)) || 0,
  }));
  const android = platformRows.find((row) => row.name === "android");
  const ios = platformRows.find((row) => row.name === "ios");

  return {
    heading: formatHeading(range),
    siteUsers: numberAt(site, "activeUsers"),
    siteNewUsers: numberAt(site, "newUsers"),
    instagram: numberAt(instagram, "activeUsers"),
    facebook: numberAt(facebook, "activeUsers"),
    threads: numberAt(threads, "activeUsers"),
    viewDownload: siteEventUsers.get("view_download") ?? 0,
    androidClicks: siteEventUsers.get("click_android_download") ?? 0,
    apkStarts: siteEventUsers.get("apk_download_started") ?? 0,
    buyClicks: siteEventUsers.get("click_buy_subscription") ?? 0,
    appStoreClicks: siteEventUsers.get("click_app_store") ?? 0,
    siteRevenueUah: amountInCurrency(siteMoney, "UAH"),
    appUsers: numberAt(app, "activeUsers"),
    appNewUsers: numberAt(app, "newUsers"),
    androidUsers: android?.users ?? 0,
    androidNewUsers: android?.fresh ?? 0,
    iosUsers: ios?.users ?? 0,
    iosNewUsers: ios?.fresh ?? 0,
    dayOpened: appEventUsers.get("day_opened") ?? 0,
    dayCompleted: appEventUsers.get("day_completed") ?? 0,
    paywall: appEventUsers.get("paywall_view") ?? 0,
    onboardingComplete: appEventUsers.get("onboarding_complete") ?? 0,
    onboardingSkipped: appEventUsers.get("skip_onboarding") ?? 0,
    subscriptionStarted: appEventUsers.get("subscription_started") ?? 0,
    promocode: appEventUsers.get("promocode_applied") ?? 0,
    appRevenueUsd: appRevenue(appMoney),
  };
}

function valueAt(table: Table, column: string, row: string[]): string {
  return row[table.columns.indexOf(column)] ?? "";
}

function amountInCurrency(table: Table, currency: string): number {
  const currencyIndex = table.columns.indexOf("currencyCode");
  const amountIndex = table.columns.indexOf("eventValue");
  return roundMoney(
    table.rows.reduce((sum, row) => {
      if ((row[currencyIndex] ?? "").toUpperCase() !== currency) return sum;
      return sum + amountAt(row, amountIndex);
    }, 0),
  );
}

function appRevenue(table: Table): number {
  const dateIndex = table.columns.indexOf("date");
  const hourIndex = table.columns.indexOf("hour");
  const eventIndex = table.columns.indexOf("eventName");
  const amountIndex = table.columns.indexOf("purchaseRevenue");
  const hours = new Map<string, { purchase: number; store: number; renew: number }>();
  for (const row of table.rows) {
    const key = `${row[dateIndex] ?? ""} ${row[hourIndex] ?? ""}`;
    const bucket = hours.get(key) ?? { purchase: 0, store: 0, renew: 0 };
    const amount = amountAt(row, amountIndex);
    const event = row[eventIndex] ?? "";
    if (event === "app_store_subscription_renew") bucket.renew += amount;
    else if (event === "in_app_purchase") bucket.store += amount;
    else bucket.purchase += amount;
    hours.set(key, bucket);
  }
  let total = 0;
  for (const bucket of hours.values()) {
    const seen = bucket.purchase + Math.max(0, bucket.store - bucket.purchase);
    total += seen + Math.max(0, bucket.renew - seen);
  }
  return roundMoney(total);
}

function amountAt(row: string[], index: number): number {
  const amount = Number(row[index] ?? "");
  return Number.isFinite(amount) ? amount : 0;
}

function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}
