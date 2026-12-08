"use client";

// Live queries backed by Dexie's observability: components re-render when the
// underlying stores change (e.g. after a fetch appends checks). `undefined`
// means "still loading".

import { useLiveQuery } from "dexie-react-hooks";
import { getOddsAccess } from "./sportsbookCredits";
import { DEMO_KEY, type DemoManifest, store } from "./store";

export function useTrackedStocks() {
  return useLiveQuery(() => store.getTrackedStocks());
}

export function useAllStockChecks() {
  return useLiveQuery(() => store.getAllStockChecks());
}

export function useStockChecks(symbol: string) {
  return useLiveQuery(() => store.getStockChecks(symbol), [symbol]);
}

export function useTrackedCurrencies() {
  return useLiveQuery(() => store.getTrackedCurrencies());
}

export function useAllCurrencyChecks() {
  return useLiveQuery(() => store.getAllCurrencyChecks());
}

export function useCurrencyChecks(pair: string) {
  return useLiveQuery(() => store.getCurrencyChecks(pair), [pair]);
}

export function useHomeLocation() {
  return useLiveQuery(() => store.getHomeLocation());
}

/** Display temperature unit ("F" default). Pure frontend — see weather-view.ts. */
export function useTempUnit(): "F" | "C" {
  const v = useLiveQuery(() => store.getSetting<"F" | "C">("tempUnit"));
  return v === "C" ? "C" : "F";
}

/** Display rain unit ("in" default). Pure frontend — see weather-view.ts. */
export function useRainUnit(): "in" | "mm" {
  const v = useLiveQuery(() => store.getSetting<"in" | "mm">("rainUnit"));
  return v === "mm" ? "mm" : "in";
}

/** Display wind-speed unit ("mph" default). Pure frontend — see weather-view.ts. */
export function useWindUnit(): "mph" | "ms" {
  const v = useLiveQuery(() => store.getSetting<"mph" | "ms">("windUnit"));
  return v === "ms" ? "ms" : "mph";
}

export type DeltaPage =
  | "stocks"
  | "currency"
  | "weather"
  | "sportsbook"
  | "custom";
export type DeltaMode = "abs" | "pct";

/** Per-page toggle: render matrix deltas as percent change ("pct") vs. the
 *  absolute change ("abs", default). Persisted under `deltaMode:<page>` so it
 *  survives revisits; every table on a page shares the one setting. */
export function useDeltaMode(page: DeltaPage): DeltaMode {
  const v = useLiveQuery(
    () => store.getSetting<DeltaMode>(`deltaMode:${page}`),
    [page],
  );
  return v === "pct" ? "pct" : "abs";
}

/** Flip a page's delta mode and persist it. */
export function toggleDeltaMode(page: DeltaPage, current: DeltaMode): void {
  void store.setSetting(`deltaMode:${page}`, current === "pct" ? "abs" : "pct");
}

export function useTrackedForecasts() {
  return useLiveQuery(() => store.getTrackedForecasts());
}

export function useAllWeatherChecks() {
  return useLiveQuery(() => store.getAllWeatherChecks());
}

export function useWeatherChecks(location: string, calKey: string) {
  return useLiveQuery(
    () => store.getWeatherChecks(location, calKey),
    [location, calKey],
  );
}

export function useTrackedCustoms() {
  return useLiveQuery(() => store.getTrackedCustoms());
}

export function useCustomChecks(name: string) {
  return useLiveQuery(() => store.getCustomChecks(name), [name]);
}

export function useAllCustomChecks() {
  return useLiveQuery(() => store.getAllCustomChecks());
}

export function useTrackedSportsbook() {
  return useLiveQuery(() => store.getTrackedSportsbook());
}

export function useAllSportsbookChecks() {
  return useLiveQuery(() => store.getAllSportsbookChecks());
}

export function useSportsbookChecks(trackKey: string) {
  return useLiveQuery(() => store.getSportsbookChecks(trackKey), [trackKey]);
}

/** Trial-credit standing + whether a user key is set. Reactive to Setting
 *  writes (Dexie observes the `.get()` reads inside getOddsAccess). */
export function useSportsbookAccess() {
  return useLiveQuery(() => getOddsAccess());
}

/** For "Try Demo Data": `empty` when nothing is tracked anywhere and no home
 *  location is set (when the demo is offered); `demo` while it's loaded. */
export function useDemoState() {
  return useLiveQuery(async () => {
    const [stocks, currencies, forecasts, customs, sportsbook, home, demo] =
      await Promise.all([
        store.getTrackedStocks(),
        store.getTrackedCurrencies(),
        store.getTrackedForecasts(),
        store.getTrackedCustoms(),
        store.getTrackedSportsbook(),
        store.getHomeLocation(),
        store.getSetting<DemoManifest>(DEMO_KEY),
      ]);
    const empty =
      stocks.length + currencies.length + forecasts.length + customs.length +
        sportsbook.length === 0 && !home;
    return { empty, demo: demo ?? null };
  });
}
