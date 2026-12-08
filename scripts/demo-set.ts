// The fixed set of items the demo-data collector checks once a day
// (.github/workflows/demo-data.yml). Changing it only affects checks from then
// on: an item added here has no history until the job has run for a while.

import type { LocationRef, StockMarket } from "@/lib/types";

export const DEMO_STOCKS: Array<{ symbol: string; market: StockMarket }> = [
  { symbol: "AAPL", market: "us" },
  { symbol: "NVDA", market: "us" },
  { symbol: "TSLA", market: "us" },
  { symbol: "7203", market: "jp" }, // Toyota
  { symbol: "005930", market: "kr" }, // Samsung Electronics
  { symbol: "BTC-1", market: "crypto" }, // CoinMarketCap id 1
  { symbol: "ETH-1027", market: "crypto" },
];

export const DEMO_CURRENCIES = ["USD/EUR", "USD/JPY", "EUR/GBP"];

/** Becomes the demo's home location: its 10-day forecast is checked each run. */
export const DEMO_HOME: LocationRef = {
  name: "New York, New York, US",
  latLong: [40.7128, -74.006],
};

/** Checks older than this are dropped, so the file stays small. The demo shows
 *  up to "8 days ago"; the extra day covers the hours between the last run and
 *  someone loading the file, late scheduled runs, and gives the 8-days-ago
 *  column an older check to show a change against. */
export const DEMO_RETENTION_DAYS = 9;
