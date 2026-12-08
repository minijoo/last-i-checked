// Data-access module — the single seam between the app and storage.
//
// Every read/write goes through the `Store` interface. v1 ships only `LocalStore`
// (IndexedDB via Dexie). v2 can add a `RemoteStore` (cloud DB + auth) behind the
// same interface without touching call sites. See docs/plan.md "Data".

import Dexie from "dexie";
import { getDb } from "./db";
import { calendarKey } from "./format";
import { makeTrackKey } from "./sportsbook";
import type {
  BackupBlob,
  CurrencyCheck,
  CustomCheck,
  LocationRef,
  Setting,
  SportsbookCheck,
  StockCheck,
  StockMarket,
  TrackedCurrency,
  TrackedCustom,
  TrackedForecast,
  TrackedSportsbook,
  TrackedStock,
  WeatherCheck,
} from "./types";

export const HOME_LOCATION_KEY = "homeLocation";

/** Setting holding a {@link DemoManifest} while demo data is loaded. */
export const DEMO_KEY = "demoData";

/** What "Try Demo Data" added, so "Clear demo data" can remove exactly that. */
export interface DemoManifest {
  loadedAt: number; // epoch ms
  stocks: string[]; // TrackedStock.symbol
  pairs: string[]; // TrackedCurrency.pair
  locations: string[]; // WeatherCheck.location (and the home location, if it's one)
}

// Dexie key sentinels for open-ended compound-index range bounds.
const MIN_KEY = Dexie.minKey;
const MAX_KEY = Dexie.maxKey;

// One-time guard: the NWS→OpenWeather switch changed WeatherCheck fields (no
// index change, so no Dexie version bump). Drop rows written under an older shape.
// Bump this string if WeatherCheck changes shape again.
//
// This runs once at module load (browser only), NOT inside a query — Dexie's
// useLiveQuery runs its querier read-only and would throw on the write. Live
// queries re-fire after the clear via Dexie observability, so the UI corrects
// itself on first load after an upgrade.
const WEATHER_GEN = "openweather-2"; // bumped: WeatherCheck gained windSpeed
let weatherReadyPromise: Promise<void> | null = null;

function weatherReady(): Promise<void> {
  if (!weatherReadyPromise) {
    weatherReadyPromise = (async () => {
      const db = getDb();
      const row = await db.settings.get("weatherGen");
      if (row?.value === WEATHER_GEN) return;
      await db.weatherChecks.clear();
      await db.settings.put({ key: "weatherGen", value: WEATHER_GEN });
    })();
  }
  return weatherReadyPromise;
}

if (typeof indexedDB !== "undefined") {
  void weatherReady();
}

export interface Store {
  // --- stocks: registry ---
  getTrackedStocks(): Promise<TrackedStock[]>;
  addTrackedStock(stock: Omit<TrackedStock, "addedAt">): Promise<void>;
  removeTrackedStock(symbol: string): Promise<void>;
  /** Swap a tracked stock with its neighbour above / below in the list. */
  moveTrackedStock(symbol: string, dir: "up" | "down"): Promise<void>;

  // --- stocks: append-only checks ---
  appendStockChecks(checks: Array<Omit<StockCheck, "id">>): Promise<void>;
  getStockChecks(symbol: string): Promise<StockCheck[]>; // ascending by checkedAt
  getAllStockChecks(): Promise<StockCheck[]>;

  // --- weather: home location + registry ---
  getHomeLocation(): Promise<LocationRef | null>;
  setHomeLocation(loc: LocationRef): Promise<void>;
  getTrackedForecasts(): Promise<TrackedForecast[]>;
  addTrackedForecast(loc: LocationRef, forecastDate: string): Promise<void>;
  removeTrackedForecast(id: number): Promise<void>;

  // --- weather: append-only checks ---
  appendWeatherChecks(checks: Array<Omit<WeatherCheck, "id">>): Promise<void>;
  getWeatherChecks(location: string, calKey: string): Promise<WeatherCheck[]>;
  getAllWeatherChecks(): Promise<WeatherCheck[]>;

  // --- custom checks: registry ---
  getTrackedCustoms(): Promise<TrackedCustom[]>;
  addTrackedCustom(input: Omit<TrackedCustom, "addedAt">): Promise<void>;
  removeTrackedCustom(name: string): Promise<void>;

  // --- custom checks: append-only checks ---
  appendCustomCheck(check: Omit<CustomCheck, "id">): Promise<void>;
  getCustomChecks(name: string): Promise<CustomCheck[]>; // ascending by checkedAt
  getAllCustomChecks(): Promise<CustomCheck[]>

  // --- sportsbook: registry ---
  getTrackedSportsbook(): Promise<TrackedSportsbook[]>;
  addTrackedSportsbook(
    rows: Array<Omit<TrackedSportsbook, "id" | "addedAt">>,
  ): Promise<Array<Omit<TrackedSportsbook, "id">>>; // the rows actually added (deduped)
  removeTrackedSportsbook(id: number): Promise<void>;

  // --- sportsbook: append-only checks ---
  appendSportsbookChecks(
    checks: Array<Omit<SportsbookCheck, "id">>,
  ): Promise<void>;
  getSportsbookChecks(trackKey: string): Promise<SportsbookCheck[]>; // ascending
  getAllSportsbookChecks(): Promise<SportsbookCheck[]>;

  // --- currency: registry ---
  getTrackedCurrencies(): Promise<TrackedCurrency[]>;
  /** Returns false when the pair was already tracked (nothing written). */
  addTrackedCurrency(base: string, target: string): Promise<boolean>;
  removeTrackedCurrency(pair: string): Promise<void>;

  // --- currency: append-only checks ---
  appendCurrencyChecks(checks: Array<Omit<CurrencyCheck, "id">>): Promise<void>;
  getCurrencyChecks(pair: string): Promise<CurrencyCheck[]>; // ascending by checkedAt
  getAllCurrencyChecks(): Promise<CurrencyCheck[]>;

  // --- generic settings ---
  getSetting<T = unknown>(key: string): Promise<T | undefined>;
  setSetting(key: string, value: unknown): Promise<void>;

  // --- backup ---
  exportAll(): Promise<BackupBlob>;
  importAll(blob: BackupBlob, mode: "replace" | "merge"): Promise<void>;

  // --- demo data ---
  /** Merges a demo blob in and records what it added (see DemoManifest). */
  loadDemo(blob: BackupBlob): Promise<void>;
  /** Removes the demo's items and all their checks — including checks fetched
   *  for them after loading — and the home location if it's still the demo's. */
  clearDemo(): Promise<void>;
}

/** Manual order first (`order` ascending); rows never reordered keep their
 *  incoming order (stable sort) and sit after the ordered ones. */
function sortByOrder<T extends { order?: number }>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || 0,
  );
}

class LocalStore implements Store {
  async getTrackedStocks(): Promise<TrackedStock[]> {
    const rows = await getDb().trackedStocks.orderBy("symbol").reverse().toArray();
    return sortByOrder(rows);
  }

  async addTrackedStock(stock: Omit<TrackedStock, "addedAt">): Promise<void> {
    const symbol = stock.symbol.trim().toUpperCase();
    if (!symbol) return;
    const db = getDb();
    await db.transaction("rw", db.trackedStocks, async () => {
      // Re-adding keeps its place; a new stock goes to the top.
      const existing = await db.trackedStocks.get(symbol);
      const orders = (await db.trackedStocks.toArray())
        .map((r) => r.order)
        .filter((o): o is number => o !== undefined);
      const order =
        existing?.order ?? (orders.length > 0 ? Math.min(...orders) - 1 : undefined);
      await db.trackedStocks.put({ ...stock, symbol, order, addedAt: Date.now() });
    });
  }

  async moveTrackedStock(symbol: string, dir: "up" | "down"): Promise<void> {
    const db = getDb();
    await db.transaction("rw", db.trackedStocks, async () => {
      const rows = sortByOrder(
        await db.trackedStocks.orderBy("symbol").reverse().toArray(),
      );
      const i = rows.findIndex((r) => r.symbol === symbol);
      const j = dir === "up" ? i - 1 : i + 1;
      if (i < 0 || j < 0 || j >= rows.length) return;
      [rows[i], rows[j]] = [rows[j], rows[i]];
      // Renumber everything, so rows that never had an order get one too.
      await db.trackedStocks.bulkPut(rows.map((r, k) => ({ ...r, order: k })));
    });
  }

  async removeTrackedStock(symbol: string): Promise<void> {
    // Deletes only the registry row; StockCheck history is left intact.
    await getDb().trackedStocks.delete(symbol.trim().toUpperCase());
  }

  async appendStockChecks(
    checks: Array<Omit<StockCheck, "id">>,
  ): Promise<void> {
    if (checks.length === 0) return;
    await getDb().stockChecks.bulkAdd(checks as StockCheck[]);
  }

  getStockChecks(symbol: string): Promise<StockCheck[]> {
    return getDb()
      .stockChecks.where("[symbol+checkedAt]")
      .between([symbol, MIN_KEY], [symbol, MAX_KEY])
      .toArray();
  }

  getAllStockChecks(): Promise<StockCheck[]> {
    return getDb().stockChecks.orderBy("checkedAt").toArray();
  }

  async getHomeLocation(): Promise<LocationRef | null> {
    const row = await getDb().settings.get(HOME_LOCATION_KEY);
    return row ? (row.value as LocationRef) : null;
  }

  async setHomeLocation(loc: LocationRef): Promise<void> {
    await getDb().settings.put({ key: HOME_LOCATION_KEY, value: loc });
  }

  getTrackedForecasts(): Promise<TrackedForecast[]> {
    return getDb().trackedForecasts.orderBy("addedAt").toArray();
  }

  async addTrackedForecast(
    loc: LocationRef,
    forecastDate: string,
  ): Promise<void> {
    const db = getDb();
    const existing = await db.trackedForecasts
      .where("[location+forecastDate]")
      .equals([loc.name, forecastDate])
      .first();
    if (existing) return; // unique pin already present
    await db.trackedForecasts.add({
      location: loc.name,
      latLong: loc.latLong,
      forecastDate,
      addedAt: Date.now(),
    });
  }

  async removeTrackedForecast(id: number): Promise<void> {
    // Deletes only the registry row; WeatherCheck history is left intact.
    await getDb().trackedForecasts.delete(id);
  }

  async appendWeatherChecks(
    checks: Array<Omit<WeatherCheck, "id">>,
  ): Promise<void> {
    if (checks.length === 0) return;
    await weatherReady();
    await getDb().weatherChecks.bulkAdd(checks as WeatherCheck[]);
  }

  getWeatherChecks(location: string, calKey: string): Promise<WeatherCheck[]> {
    return getDb()
      .weatherChecks.where("[location+dateStr]")
      .equals([location, calKey])
      .toArray();
  }

  getAllWeatherChecks(): Promise<WeatherCheck[]> {
    return getDb().weatherChecks.orderBy("checkedAt").toArray();
  }

  getTrackedCustoms(): Promise<TrackedCustom[]> {
    return getDb().trackedCustoms.orderBy("addedAt").toArray();
  }

  async addTrackedCustom(input: Omit<TrackedCustom, "addedAt">): Promise<void> {
    const name = input.name.trim();
    if (!name || !input.url.trim() || !input.selector.trim()) return;
    const row: TrackedCustom = {
      name,
      url: input.url.trim(),
      selector: input.selector.trim(),
      valueType: input.valueType,
      addedAt: Date.now(),
    };
    if (input.valueType === "number" && input.extractMethod) {
      row.extractMethod = input.extractMethod;
      if (input.extractMethod === "regex" && input.extractRegex) {
        row.extractRegex = input.extractRegex;
      }
    }
    // put(), not add(): re-adding a name the user previously untracked is
    // intentional (same convention as addTrackedStock) — history resurfaces.
    await getDb().trackedCustoms.put(row);
  }

  async removeTrackedCustom(name: string): Promise<void> {
    // Deletes only the registry row; CustomCheck history is left intact.
    await getDb().trackedCustoms.delete(name.trim());
  }

  async appendCustomCheck(check: Omit<CustomCheck, "id">): Promise<void> {
    await getDb().customChecks.add(check as CustomCheck);
  }

  getCustomChecks(name: string): Promise<CustomCheck[]> {
    return getDb()
      .customChecks.where("[name+checkedAt]")
      .between([name, MIN_KEY], [name, MAX_KEY])
      .toArray();
  }

  getAllCustomChecks(): Promise<CustomCheck[]> {
    return getDb().customChecks.orderBy("checkedAt").toArray();
  }

  getTrackedSportsbook(): Promise<TrackedSportsbook[]> {
    return getDb().trackedSportsbook.orderBy("addedAt").toArray();
  }

  async addTrackedSportsbook(
    rows: Array<Omit<TrackedSportsbook, "id" | "addedAt">>,
  ): Promise<Array<Omit<TrackedSportsbook, "id">>> {
    if (rows.length === 0) return [];
    const db = getDb();
    const existing = new Set(
      (await db.trackedSportsbook.toArray()).map((r) => makeTrackKey(r)),
    );
    const seen = new Set<string>();
    const now = Date.now();
    const fresh = rows
      .filter((r) => {
        const k = makeTrackKey(r);
        if (existing.has(k) || seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .map((r) => ({ ...r, addedAt: now }));
    if (fresh.length > 0) await db.trackedSportsbook.bulkAdd(fresh);
    return fresh;
  }

  async removeTrackedSportsbook(id: number): Promise<void> {
    // Deletes only the registry row; SportsbookCheck history is left intact.
    await getDb().trackedSportsbook.delete(id);
  }

  async appendSportsbookChecks(
    checks: Array<Omit<SportsbookCheck, "id">>,
  ): Promise<void> {
    if (checks.length === 0) return;
    await getDb().sportsbookChecks.bulkAdd(checks as SportsbookCheck[]);
  }

  getSportsbookChecks(trackKey: string): Promise<SportsbookCheck[]> {
    return getDb()
      .sportsbookChecks.where("[trackKey+checkedAt]")
      .between([trackKey, MIN_KEY], [trackKey, MAX_KEY])
      .toArray();
  }

  getAllSportsbookChecks(): Promise<SportsbookCheck[]> {
    return getDb().sportsbookChecks.orderBy("checkedAt").toArray();
  }

  getTrackedCurrencies(): Promise<TrackedCurrency[]> {
    return getDb().trackedCurrencies.orderBy("pair").toArray();
  }

  async addTrackedCurrency(base: string, target: string): Promise<boolean> {
    const b = base.trim().toUpperCase();
    const t = target.trim().toUpperCase();
    if (!b || !t || b === t) throw new Error("Pick two different currencies.");
    const pair = `${b}/${t}`;
    const db = getDb();
    if (await db.trackedCurrencies.get(pair)) return false;
    await db.trackedCurrencies.put({ pair, base: b, target: t, addedAt: Date.now() });
    return true;
  }

  async removeTrackedCurrency(pair: string): Promise<void> {
    // Deletes only the registry row; CurrencyCheck history is left intact.
    await getDb().trackedCurrencies.delete(pair);
  }

  async appendCurrencyChecks(
    checks: Array<Omit<CurrencyCheck, "id">>,
  ): Promise<void> {
    if (checks.length === 0) return;
    await getDb().currencyChecks.bulkAdd(checks as CurrencyCheck[]);
  }

  getCurrencyChecks(pair: string): Promise<CurrencyCheck[]> {
    return getDb()
      .currencyChecks.where("[pair+checkedAt]")
      .between([pair, MIN_KEY], [pair, MAX_KEY])
      .toArray();
  }

  getAllCurrencyChecks(): Promise<CurrencyCheck[]> {
    return getDb().currencyChecks.orderBy("checkedAt").toArray();
  }

  async getSetting<T = unknown>(key: string): Promise<T | undefined> {
    const row = await getDb().settings.get(key);
    return row ? (row.value as T) : undefined;
  }

  async setSetting(key: string, value: unknown): Promise<void> {
    await getDb().settings.put({ key, value });
  }

  async loadDemo(blob: BackupBlob): Promise<void> {
    const manifest: DemoManifest = {
      loadedAt: Date.now(),
      stocks: (blob.trackedStocks ?? []).map((t) => t.symbol),
      pairs: (blob.trackedCurrencies ?? []).map((t) => t.pair),
      locations: [...new Set((blob.weatherChecks ?? []).map((c) => c.location))],
    };
    await this.importAll(blob, "merge");
    await this.setSetting(DEMO_KEY, manifest);
  }

  async clearDemo(): Promise<void> {
    const db = getDb();
    const m = await this.getSetting<DemoManifest>(DEMO_KEY);
    if (!m) return;
    const locations = new Set(m.locations);
    await db.transaction(
      "rw",
      [
        db.stockChecks,
        db.trackedStocks,
        db.currencyChecks,
        db.trackedCurrencies,
        db.weatherChecks,
        db.trackedForecasts,
        db.settings,
      ],
      async () => {
        await db.stockChecks.where("symbol").anyOf(m.stocks).delete();
        await db.trackedStocks.bulkDelete(m.stocks);
        await db.currencyChecks.where("pair").anyOf(m.pairs).delete();
        await db.trackedCurrencies.bulkDelete(m.pairs);
        await db.weatherChecks.filter((c) => locations.has(c.location)).delete();
        await db.trackedForecasts.filter((t) => locations.has(t.location)).delete();
        const home = (await db.settings.get(HOME_LOCATION_KEY))?.value as
          | LocationRef
          | undefined;
        if (home && locations.has(home.name)) await db.settings.delete(HOME_LOCATION_KEY);
        await db.settings.delete(DEMO_KEY);
      },
    );
  }

  async exportAll(): Promise<BackupBlob> {
    const db = getDb();
    const [
      stockChecks,
      weatherChecks,
      trackedStocks,
      trackedForecasts,
      settings,
      trackedCustoms,
      customChecks,
      trackedSportsbook,
      sportsbookChecks,
      trackedCurrencies,
      currencyChecks,
    ] = await Promise.all([
      db.stockChecks.toArray(),
      db.weatherChecks.toArray(),
      db.trackedStocks.toArray(),
      db.trackedForecasts.toArray(),
      db.settings.toArray(),
      db.trackedCustoms.toArray(),
      db.customChecks.toArray(),
      db.trackedSportsbook.toArray(),
      db.sportsbookChecks.toArray(),
      db.trackedCurrencies.toArray(),
      db.currencyChecks.toArray(),
    ]);
    return {
      app: "last-i-checked",
      version: 1,
      exportedAt: Date.now(),
      stockChecks,
      weatherChecks,
      trackedStocks,
      trackedForecasts,
      settings,
      trackedCustoms,
      customChecks,
      trackedSportsbook,
      sportsbookChecks,
      trackedCurrencies,
      currencyChecks,
    };
  }

  async importAll(
    blob: BackupBlob,
    mode: "replace" | "merge",
  ): Promise<void> {
    if (blob.app !== "last-i-checked") {
      throw new Error("Not a Last I Checked backup file.");
    }
    const db = getDb();
    await db.transaction(
      "rw",
      [
        db.stockChecks,
        db.weatherChecks,
        db.trackedStocks,
        db.trackedForecasts,
        db.settings,
        db.trackedCustoms,
        db.customChecks,
        db.trackedSportsbook,
        db.sportsbookChecks,
        db.trackedCurrencies,
        db.currencyChecks,
      ],
      async () => {
        if (mode === "replace") {
          await Promise.all([
            db.stockChecks.clear(),
            db.weatherChecks.clear(),
            db.trackedStocks.clear(),
            db.trackedForecasts.clear(),
            db.settings.clear(),
            db.trackedCustoms.clear(),
            db.customChecks.clear(),
            db.trackedSportsbook.clear(),
            db.sportsbookChecks.clear(),
            db.trackedCurrencies.clear(),
            db.currencyChecks.clear(),
          ]);
        }
        // Drop ids so append-only rows re-key cleanly and never collide.
        const strip = <T extends { id?: number }>(rows: T[]) =>
          rows.map((row) => {
            const copy = { ...row };
            delete copy.id;
            return copy;
          });
        // Backups from before stocks had a market are all US; Alpaca crypto
        // pairs ("BTC/USD") from before the CMC switch are Crypto (db v4).
        const withMarket = <T extends { symbol: string; market?: StockMarket }>(
          rows: T[],
        ) =>
          rows.map((row) => {
            const market = row.market ?? "us";
            return {
              ...row,
              market: market === "us" && row.symbol.includes("/") ? "crypto" : market,
            };
          });
        await db.stockChecks.bulkAdd(
          withMarket(strip(blob.stockChecks ?? [])) as StockCheck[],
        );
        await db.weatherChecks.bulkAdd(strip(blob.weatherChecks ?? []));
        await db.trackedStocks.bulkPut(withMarket(blob.trackedStocks ?? []));
        await db.trackedForecasts.bulkPut(
          strip(blob.trackedForecasts ?? []) as TrackedForecast[],
        );
        await db.settings.bulkPut((blob.settings ?? []) as Setting[]);
        await db.trackedCustoms.bulkPut(blob.trackedCustoms ?? []);
        await db.customChecks.bulkAdd(
          strip(blob.customChecks ?? []) as CustomCheck[],
        );
        await db.trackedSportsbook.bulkPut(
          strip(blob.trackedSportsbook ?? []) as TrackedSportsbook[],
        );
        await db.sportsbookChecks.bulkAdd(
          strip(blob.sportsbookChecks ?? []) as SportsbookCheck[],
        );
        await db.trackedCurrencies.bulkPut(blob.trackedCurrencies ?? []);
        await db.currencyChecks.bulkAdd(
          strip(blob.currencyChecks ?? []) as CurrencyCheck[],
        );
      },
    );
  }
}

/** The app-wide store handle. Swap the implementation here for v2. */
export const store: Store = new LocalStore();

/** Convenience: today's calendar key ("YYYYMMDD"). */
export function today(): string {
  return calendarKey(new Date());
}
