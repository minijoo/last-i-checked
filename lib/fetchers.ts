// Client-side orchestration for the "Fetch" buttons: pull current data from the
// external APIs (via the /api/* route handlers) and append checks through the
// store.

import { displaySymbol } from "./cryptoKey";
import { extractNumber } from "./customExtract";
import { jitterCustom, jitterOdds, jitterValue, nowForCheck } from "./devtime";
import { calKeyToIso, pinnedCalendarKeys, todayCalendarKeys } from "./format";
import { makeTrackKey } from "./sportsbook";
import { chargedEventOdds } from "./sportsbookCredits";
import { store } from "./store";
import type {
  CurrencyQuote,
  CustomScrapeResult,
  DailyWeather,
  LocationRef,
  Result,
  SportsbookCheck,
  StockMarket,
  StockQuote,
  TrackedCustom,
  TrackedSportsbook,
  WeatherCheck,
} from "./types";

export const HOME_WINDOW_DAYS = 10;

function toRow(
  now: number,
  location: string,
  ref: LocationRef,
  d: DailyWeather,
): Omit<WeatherCheck, "id"> {
  return {
    checkedAt: now,
    dateStr: d.calKey,
    location,
    latLong: ref.latLong,
    tempDay: jitterValue(d.tempDay),
    tempNight: jitterValue(d.tempNight),
    tempUnit: "F",
    rainAmt: jitterValue(d.rainAmt),
    windSpeed: jitterValue(d.windSpeed),
    source: d.source,
  };
}

export interface FetchOutcome {
  added: number;
  errors: string[];
}

export async function runStockFetch(): Promise<FetchOutcome> {
  const tracked = await store.getTrackedStocks();
  if (tracked.length === 0) return { added: 0, errors: [] };

  let res: {
    quotes: StockQuote[];
    errors: Partial<Record<StockMarket, string>>;
  };
  try {
    const params = new URLSearchParams();
    for (const m of new Set(tracked.map((t) => t.market))) {
      params.set(
        m,
        tracked
          .filter((t) => t.market === m)
          .map((t) => t.symbol)
          .join(","),
      );
    }
    res = await (await fetch(`/api/stocks?${params}`)).json();
  } catch (e) {
    return {
      added: 0,
      errors: [e instanceof Error ? e.message : "Network error fetching stock prices"],
    };
  }

  const now = nowForCheck();
  const checks = res.quotes.map((q) => ({
    checkedAt: now,
    symbol: q.symbol,
    market: q.market,
    price: jitterValue(q.price),
  }));
  await store.appendStockChecks(checks);

  // A market that errored outright is reported once; only flag symbols
  // missing from markets that answered.
  const missing = tracked
    .filter(
      (t) =>
        !res.errors[t.market] &&
        !res.quotes.some((q) => q.market === t.market && q.symbol === t.symbol),
    )
    .map((t) => displaySymbol(t.symbol, t.market));
  const errors = [
    ...Object.values(res.errors),
    ...(missing.length > 0 ? [`No price returned for ${missing.join(", ")}.`] : []),
  ];
  return { added: checks.length, errors };
}

export async function runCurrencyFetch(): Promise<FetchOutcome> {
  const tracked = await store.getTrackedCurrencies();
  if (tracked.length === 0) return { added: 0, errors: [] };

  let res: Result<{ quotes: CurrencyQuote[] }>;
  try {
    const q = encodeURIComponent(tracked.map((t) => t.pair).join(","));
    res = await (await fetch(`/api/currency?pairs=${q}`)).json();
  } catch (e) {
    return {
      added: 0,
      errors: [e instanceof Error ? e.message : "Network error contacting Frankfurter"],
    };
  }
  if (!res.ok) return { added: 0, errors: [res.error] };

  const now = nowForCheck();
  const checks = res.quotes.map((q) => ({
    checkedAt: now,
    pair: q.pair,
    base: q.base,
    target: q.target,
    rate: jitterCustom(q.rate), // keeps 5 dp — jitterValue would round rates to 2
    rateDate: q.rateDate,
  }));
  await store.appendCurrencyChecks(checks);

  const missing = tracked
    .filter((t) => !res.quotes.some((q) => q.pair === t.pair))
    .map((t) => t.pair);
  const errors =
    missing.length > 0 ? [`No rate returned for ${missing.join(", ")}.`] : [];
  return { added: checks.length, errors };
}

export async function runWeatherFetch(): Promise<FetchOutcome> {
  const [home, pins] = await Promise.all([
    store.getHomeLocation(),
    store.getTrackedForecasts(),
  ]);

  // One entry per location; `wanted` is the set of calendar dates for it.
  const locs = new Map<string, { ref: LocationRef; wanted: Set<string> }>();
  const homeWindow = todayCalendarKeys(HOME_WINDOW_DAYS);
  if (home) {
    locs.set(home.name, { ref: home, wanted: new Set(homeWindow) });
  }
  for (const p of pins) {
    const entry =
      locs.get(p.location) ??
      { ref: { name: p.location, latLong: p.latLong }, wanted: new Set<string>() };
    // A pin brings in the day before and the day after too.
    for (const k of pinnedCalendarKeys(p.forecastDate)) entry.wanted.add(k);
    locs.set(p.location, entry);
  }
  if (locs.size === 0) return { added: 0, errors: [] };

  const today = homeWindow[0];
  const windowEnd = homeWindow[homeWindow.length - 1];
  const now = nowForCheck();
  const errors: string[] = [];
  let added = 0;

  for (const [name, { ref, wanted }] of locs) {
    const [lat, lon] = ref.latLong;
    // Past dates are skipped entirely — the row stays until the user unpins it.
    const inWindow = new Set(
      [...wanted].filter((k) => k >= today && k <= windowEnd),
    );
    const beyond = [...wanted].filter((k) => k > windowEnd).sort();
    if (inWindow.size === 0 && beyond.length === 0) continue;

    const rows: Array<Omit<WeatherCheck, "id">> = [];

    if (inWindow.size > 0) {
      try {
        const res: Result<{ days: DailyWeather[] }> = await (
          await fetch(`/api/weather?lat=${lat}&lon=${lon}`)
        ).json();
        if (!res.ok) {
          errors.push(`${name}: ${res.error}`);
        } else {
          for (const d of res.days) {
            if (!inWindow.has(d.calKey)) continue;
            rows.push(toRow(now, name, ref, d));
          }
        }
      } catch (e) {
        errors.push(
          `${name}: ${e instanceof Error ? e.message : "Network error contacting OpenWeather"}`,
        );
      }
    }

    if (beyond.length > 0) {
      try {
        const { results } = (await (
          await fetch("/api/weather", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              lat,
              lon,
              dates: beyond.map((k) => ({
                isoDate: calKeyToIso(k),
                source: "summary" as const,
              })),
            }),
          })
        ).json()) as { results: Array<Result<{ day: DailyWeather }>> };
        for (const res of results) {
          if (!res.ok) {
            errors.push(`${name}: ${res.error}`);
            continue;
          }
          rows.push(toRow(now, name, ref, res.day));
        }
      } catch (e) {
        errors.push(
          `${name}: ${e instanceof Error ? e.message : "Network error contacting OpenWeather"}`,
        );
      }
    }

    await store.appendWeatherChecks(rows);
    added += rows.length;
  }

  // Collapse repeated identical errors (e.g. same subscription failure per date).
  return { added, errors: [...new Set(errors)] };
}

/**
 * Runs one custom check's fetch via the /api/custom-check route handler (a
 * plain fetch(), not a Server Action, so concurrent per-card fetches don't
 * serialize behind Next's client-side action dispatcher) and appends the
 * resulting CustomCheck row regardless of success or failure.
 */
export async function runCustomFetch(
  tracked: TrackedCustom,
): Promise<FetchOutcome> {
  const now = nowForCheck();
  let scrape: CustomScrapeResult;
  try {
    const res = await fetch("/api/custom-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: tracked.url, selector: tracked.selector }),
    });
    scrape = await res.json();
  } catch (e) {
    scrape = {
      ok: false,
      rawText: "",
      error: e instanceof Error ? e.message : "Network error reaching the fetch service.",
    };
  }

  // The route only ever returns text; turning it into a number (per the
  // check's chosen extraction rule) happens here, the same way it happened
  // in the add form's "Try Extract" preview — so a check's rule stays applied
  // consistently across its whole history.
  let value: number | string | null = null;
  let errorMessage: string | undefined;
  if (!scrape.ok) {
    errorMessage = scrape.error ?? "Fetch failed.";
  } else if (tracked.valueType === "text") {
    value = scrape.rawText.trim();
  } else {
    const extracted = extractNumber(
      scrape.rawText,
      tracked.extractMethod ?? "asis",
      tracked.extractRegex,
    );
    if (extracted.value === null) {
      errorMessage = extracted.error ?? "Couldn't extract a number.";
    } else {
      value = jitterCustom(extracted.value);
    }
  }

  await store.appendCustomCheck({
    checkedAt: now,
    name: tracked.name,
    url: tracked.url,
    selector: tracked.selector,
    valueType: tracked.valueType,
    extractMethod: tracked.valueType === "number" ? tracked.extractMethod : undefined,
    extractRegex: tracked.valueType === "number" ? tracked.extractRegex : undefined,
    rawText: scrape.rawText,
    value,
    status: errorMessage ? "error" : "ok",
    errorMessage,
  });
  return {
    added: 1,
    errors: errorMessage ? [errorMessage] : [],
  };
}

/**
 * Refreshes one home-page section: all tracked outcomes that share a
 * (sportKey, eventId, region, marketKey). One GET-event-odds call (1 credit)
 * covers every book and outcome in the section. Outcomes absent from the
 * response are still recorded, as `unavailable` rows.
 */
export async function runSportsbookFetch(
  rows: TrackedSportsbook[],
): Promise<FetchOutcome> {
  if (rows.length === 0) return { added: 0, errors: [] };
  const { sportKey, eventId, region, marketKey } = rows[0];

  // The app stays out of live betting: once the event starts, freeze.
  if (Date.now() >= rows[0].commenceTime) {
    return { added: 0, errors: ["Event has started — this section is closed."] };
  }

  const now = nowForCheck();
  const res = await chargedEventOdds(sportKey, eventId, region, marketKey);

  if (!res.ok) {
    if (res.kind === "empty") {
      await store.appendSportsbookChecks(
        rows.map((r) => unavailableCheck(r, now)),
      );
      return { added: rows.length, errors: [res.error] };
    }
    return { added: 0, errors: [res.error] };
  }

  const checks: Array<Omit<SportsbookCheck, "id">> = rows.map((r) => {
    const bm = res.odds.bookmakers.find((b) => b.key === r.bookmakerKey);
    const mk = bm?.markets.find((m) => m.key === marketKey);
    const oc = mk?.outcomes.find(
      (o) =>
        o.name === r.outcomeName &&
        (o.description ?? null) === r.outcomeDescription,
    );
    if (!bm || !mk || !oc) return unavailableCheck(r, now);
    const lastUpdate =
      Date.parse(bm.last_update ?? mk.last_update ?? "") || now;
    return {
      checkedAt: now,
      trackKey: makeTrackKey(r),
      price: jitterOdds(oc.price),
      point: oc.point != null ? jitterValue(oc.point) : null,
      oddsFormat: "american",
      lastUpdate,
      rawOutcome: oc,
      status: "ok",
    };
  });

  await store.appendSportsbookChecks(checks);
  if (res.remaining) {
    await store.setSetting("oddsRequestsRemaining", res.remaining);
  }

  const missing = checks.filter((c) => c.status === "unavailable").length;
  return {
    added: checks.length,
    errors:
      missing > 0
        ? [`${missing} outcome${missing === 1 ? "" : "s"} not offered right now.`]
        : [],
  };
}

function unavailableCheck(
  r: TrackedSportsbook,
  now: number,
): Omit<SportsbookCheck, "id"> {
  return {
    checkedAt: now,
    trackKey: makeTrackKey(r),
    price: null,
    point: null,
    oddsFormat: "american",
    lastUpdate: now,
    rawOutcome: null,
    status: "unavailable",
  };
}
