// Demo-data collector: checks the fixed demo set (scripts/demo-set.ts) once and
// appends the results to a JSON file in the app's backup format (BackupBlob),
// so "Try Demo Data" can load it like an imported backup. Every check is real:
// it is recorded at the time it was fetched, and nothing is backfilled.
//
//   npx tsx scripts/demo-collect.ts <path/to/demo-data.json>
//
// Runs once a day in .github/workflows/demo-data.yml. API keys come from the
// environment (the same names as .env.local); a market whose key is missing is
// skipped with a warning. Exits non-zero only when nothing at all was fetched.

import { readFile, writeFile } from "node:fs/promises";
import { fetchRates } from "@/lib/providers/currency";
import { fetchTimeline } from "@/lib/providers/weather";
import { quotesFor } from "@/lib/stockQuotes";
import type {
  BackupBlob,
  CurrencyCheck,
  StockCheck,
  StockMarket,
  WeatherCheck,
} from "@/lib/types";
import {
  DEMO_CURRENCIES,
  DEMO_HOME,
  DEMO_RETENTION_DAYS,
  DEMO_STOCKS,
} from "./demo-set";

// Must match HOME_LOCATION_KEY in lib/store.ts (not imported: store pulls in Dexie).
const HOME_LOCATION_KEY = "homeLocation";

const DAY_MS = 86_400_000;

function emptyBlob(): BackupBlob {
  return {
    app: "last-i-checked",
    version: 1,
    exportedAt: 0,
    stockChecks: [],
    weatherChecks: [],
    trackedStocks: [],
    trackedForecasts: [],
    settings: [],
    trackedCurrencies: [],
    currencyChecks: [],
  };
}

async function load(path: string): Promise<BackupBlob> {
  try {
    return { ...emptyBlob(), ...(JSON.parse(await readFile(path, "utf8")) as BackupBlob) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyBlob();
    throw e;
  }
}

/** GitHub Actions annotation when running there; a plain line otherwise. */
function warn(msg: string): void {
  console.log(process.env.GITHUB_ACTIONS ? `::warning::${msg}` : `warning: ${msg}`);
}

/** How long one source gets before its checks are skipped for this run. */
const SOURCE_TIMEOUT_MS = 30_000;

/**
 * Runs one source's fetch so it can't take the job down with it: a throw or a
 * hang past SOURCE_TIMEOUT_MS becomes a warning. A timed-out request may keep
 * running in the background; main() exits explicitly, so it can't hold the
 * process open, and rows it pushes after the write are simply never saved.
 */
async function guarded(label: string, run: () => Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      warn(`${label}: no answer within ${SOURCE_TIMEOUT_MS / 1000}s — skipped`);
      resolve();
    }, SOURCE_TIMEOUT_MS);
  });
  try {
    await Promise.race([run(), timeout]);
  } catch (e) {
    warn(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function main(): Promise<void> {
  const path = process.argv[2];
  if (!path) throw new Error("Usage: tsx scripts/demo-collect.ts <demo-data.json>");

  const blob = await load(path);
  const now = Date.now();

  // Every source runs in parallel and on its own: a market that errors, throws
  // or hangs only loses its own checks for this run.

  // ---- Stocks: one call per market ----
  const stockRows: StockCheck[] = [];
  const names = new Map<string, string>();
  const markets = [...new Set(DEMO_STOCKS.map((s) => s.market))];
  const stockTasks = markets.map((market: StockMarket) =>
    guarded(`stocks (${market})`, async () => {
      const symbols = DEMO_STOCKS.filter((s) => s.market === market).map((s) => s.symbol);
      const res = await quotesFor(market, symbols);
      if (!res.ok) return warn(`stocks (${market}): ${res.error}`);
      for (const q of res.quotes) {
        stockRows.push({ checkedAt: now, symbol: q.symbol, market: q.market, price: q.price });
        if (q.name) names.set(q.symbol, q.name);
      }
      const missing = symbols.filter((s) => !res.quotes.some((q) => q.symbol === s));
      if (missing.length > 0) warn(`stocks (${market}): no price for ${missing.join(", ")}`);
    }),
  );

  // ---- Currency (Frankfurter, no key) ----
  const currencyRows: CurrencyCheck[] = [];
  const currencyTask = guarded("currency", async () => {
    const rates = await fetchRates(DEMO_CURRENCIES);
    if (!rates.ok) return warn(`currency: ${rates.error}`);
    for (const q of rates.quotes) currencyRows.push({ checkedAt: now, ...q });
  });

  // ---- Weather: the demo home location's 10-day forecast ----
  const weatherRows: WeatherCheck[] = [];
  const weatherTask = guarded("weather", async () => {
    const owKey = process.env.OPENWEATHER_API_KEY;
    if (!owKey) return warn("weather: OPENWEATHER_API_KEY not set — skipped");
    const [lat, lon] = DEMO_HOME.latLong;
    const res = await fetchTimeline(lat, lon, owKey);
    if (!res.ok) return warn(`weather: ${res.error}`);
    for (const d of res.days)
      weatherRows.push({
        checkedAt: now,
        dateStr: d.calKey,
        location: DEMO_HOME.name,
        latLong: DEMO_HOME.latLong,
        tempDay: d.tempDay,
        tempNight: d.tempNight,
        tempUnit: "F",
        rainAmt: d.rainAmt,
        windSpeed: d.windSpeed,
        source: d.source,
      });
  });

  await Promise.all([...stockTasks, currencyTask, weatherTask]);

  const added = stockRows.length + currencyRows.length + weatherRows.length;

  // ---- Merge, prune old checks, refresh the registries ----
  const cutoff = now - DEMO_RETENTION_DAYS * DAY_MS;
  const keep = <T extends { checkedAt: number }>(old: T[] | undefined, fresh: T[]) =>
    [...(old ?? []).filter((c) => c.checkedAt >= cutoff), ...fresh];

  const out: BackupBlob = {
    ...blob,
    exportedAt: now,
    stockChecks: keep(blob.stockChecks, stockRows),
    currencyChecks: keep(blob.currencyChecks, currencyRows),
    weatherChecks: keep(blob.weatherChecks, weatherRows),
    trackedStocks: DEMO_STOCKS.map((s, i) => {
      const prev = blob.trackedStocks.find((t) => t.symbol === s.symbol);
      return {
        symbol: s.symbol,
        market: s.market,
        name: names.get(s.symbol) ?? prev?.name,
        order: i,
        addedAt: prev?.addedAt ?? now,
      };
    }),
    trackedCurrencies: DEMO_CURRENCIES.map((pair) => {
      const [base, target] = pair.split("/");
      return {
        pair,
        base,
        target,
        addedAt: blob.trackedCurrencies?.find((t) => t.pair === pair)?.addedAt ?? now,
      };
    }),
    trackedForecasts: [],
    settings: [{ key: HOME_LOCATION_KEY, value: DEMO_HOME }],
  };

  await writeFile(path, JSON.stringify(out, null, 1) + "\n");
  console.log(
    `Added ${stockRows.length} stock, ${currencyRows.length} currency and ` +
      `${weatherRows.length} weather checks → ${path}`,
  );
  if (added === 0) {
    console.error("Nothing was fetched.");
    process.exitCode = 1;
  }
}

// Exit explicitly: a source that timed out may still have a request open,
// which would otherwise keep Node running until the job's time limit.
main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
