// The demo data for "Try Demo Data": real checks recorded once a day by the
// demo-data GitHub Action (.github/workflows/demo-data.yml), served from its
// `demo-data` branch. Proxied here so the browser needn't reach GitHub itself
// and the source can move (DEMO_DATA_URL) without touching the client.

export const runtime = "nodejs";

const DEFAULT_URL =
  "https://raw.githubusercontent.com/minijoo/last-i-checked/demo-data/demo-data.json";

export async function GET(): Promise<Response> {
  const url = process.env.DEMO_DATA_URL || DEFAULT_URL;
  try {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      return Response.json({
        ok: false,
        error:
          res.status === 404
            ? "Demo data hasn't been recorded yet."
            : `Demo data isn't available right now (${res.status}).`,
      });
    }
    return Response.json({ ok: true, blob: await res.json() });
  } catch (e) {
    return Response.json({
      ok: false,
      error: e instanceof Error ? e.message : "Couldn't reach the demo data.",
    });
  }
}
