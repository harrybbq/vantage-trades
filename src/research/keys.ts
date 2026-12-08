/**
 * Whether the research services are configured, without loading their SDKs.
 *
 * The panel is told yes or no for each key, never the value: a key read here
 * stays on the server, in Netlify's environment, and nowhere else.
 */

export function firecrawlKey(env: NodeJS.ProcessEnv = process.env): string | null {
  const key = env['FIRECRAWL_API_KEY']?.trim();
  return key ? key : null;
}

export function anthropicKeySet(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env['ANTHROPIC_API_KEY']?.trim());
}
