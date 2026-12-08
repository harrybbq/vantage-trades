/**
 * Recent news about a share, gathered with Firecrawl.
 *
 * Firecrawl searches the web and returns each result's page as plain text, so
 * the model reads the article rather than a headline. Everything that comes
 * back is written by strangers: it is passed on as data to be read, never as
 * instructions, and nothing here acts on it.
 *
 * The request shape is Firecrawl's v2 search, taken from its official SDK
 * (`@mendable/firecrawl-js` 4.58): POST /v2/search with a bearer key.
 */

export interface NewsDoc {
  url: string;
  title: string;
  /** When the page says it was published, if it says. */
  published: string | null;
  /** The article as plain text, cut to a length worth paying a model to read. */
  text: string;
}

export interface SearchResult {
  docs: NewsDoc[];
  /** Pages Firecrawl read, which is what it charges for. */
  pagesRead: number;
}

export type SearchFn = (symbol: string) => Promise<SearchResult>;

/** Per article. Enough to carry the substance of a news story. */
export const MAX_DOC_CHARS = 6000;
/** Per share. More pages cost more and rarely say anything new. */
export const RESULTS_PER_SHARE = 3;

const ENDPOINT = 'https://api.firecrawl.dev/v2/search';

/** What to ask for. The ticker alone finds too much that is not about the company. */
export function newsQuery(symbol: string): string {
  return `${symbol} share price news London Stock Exchange`;
}

interface FirecrawlResult {
  url?: string;
  title?: string;
  markdown?: string;
  metadata?: { title?: string; url?: string; sourceURL?: string; publishedTime?: string };
}

export function firecrawlSearch(apiKey: string, fetchImpl: typeof fetch = fetch): SearchFn {
  return async (symbol) => {
    const response = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        query: newsQuery(symbol),
        limit: RESULTS_PER_SHARE,
        // The past week. Older news is already in the price.
        tbs: 'qdr:w',
        country: 'gb',
        timeout: 45_000,
        scrapeOptions: { formats: ['markdown'], onlyMainContent: true },
      }),
      signal: AbortSignal.timeout(60_000),
    });

    const payload = (await response.json().catch(() => ({}))) as {
      success?: boolean;
      error?: string;
      data?: { web?: FirecrawlResult[]; news?: FirecrawlResult[] };
    };

    if (!response.ok || payload.success === false) {
      // The provider's own words say whether it is the key, the plan or the
      // query; a bare status code says none of that.
      throw new Error(`Firecrawl answered ${response.status}: ${payload.error ?? 'no reason given'}`);
    }

    const results = [...(payload.data?.web ?? []), ...(payload.data?.news ?? [])];
    const docs: NewsDoc[] = [];
    const seen = new Set<string>();

    for (const r of results) {
      const url = r.url ?? r.metadata?.sourceURL ?? r.metadata?.url;
      const text = (r.markdown ?? '').trim();
      if (!url || !/^https?:\/\//.test(url) || seen.has(url) || text.length < 200) continue;
      seen.add(url);
      docs.push({
        url,
        title: (r.title ?? r.metadata?.title ?? url).slice(0, 200),
        published: r.metadata?.publishedTime ?? null,
        text: text.slice(0, MAX_DOC_CHARS),
      });
    }

    return { docs, pagesRead: results.length };
  };
}
