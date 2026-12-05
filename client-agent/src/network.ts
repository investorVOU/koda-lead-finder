import { lookup } from "node:dns/promises";
import ipaddr from "ipaddr.js";
import { Agent, request } from "undici";
import robotsParser from "robots-parser";

export const USER_AGENT = "KodarAiClientAgent/1.0";
export function publicIp(ip: string) {
  try {
    return ipaddr.process(ip).range() === "unicast";
  } catch {
    return false;
  }
}
export async function validateUrl(input: string, resolve = lookup) {
  const url = new URL(input);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    (url.port && !["80", "443"].includes(url.port))
  )
    throw new Error("Only public HTTP(S) URLs on standard ports are allowed");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (
    /^(localhost|.*\.localhost|.*\.local|.*\.internal|.*\.test)$/i.test(host) ||
    (!host.includes(".") && !host.includes(":"))
  )
    throw new Error("Internal host blocked");
  const records = ipaddr.isValid(host)
    ? [{ address: host, family: ipaddr.parse(host).kind() === "ipv6" ? 6 : 4 }]
    : await resolve(host, { all: true });
  if (!records.length || records.some((r) => !publicIp(r.address)))
    throw new Error("Private or reserved network address blocked");
  return { url, records };
}
const MAX_BYTES = 2_000_000;
export async function publicFetch(
  input: string,
  redirects = 0,
  redirectPolicy?: (url: string) => Promise<boolean>,
): Promise<{
  url: string;
  status: number;
  text: string;
  headers: Record<string, unknown>;
  ms: number;
}> {
  if (redirects > 4) throw new Error("Too many redirects");
  const { url, records } = await validateUrl(input);
  // Pin the validated address at connection time to prevent DNS rebinding.
  const dispatcher = new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        if (options.all) (callback as any)(null, records);
        else (callback as any)(null, records[0].address, records[0].family);
      },
    },
  });
  const started = Date.now();
  try {
    const res = await request(url, {
      dispatcher,
      method: "GET",
      headers: {
        "user-agent": USER_AGENT,
        accept: "text/html,application/json,application/xml,text/plain;q=0.9",
        "accept-encoding": "identity",
      },
      headersTimeout: 10000,
      bodyTimeout: 10000,
      signal: AbortSignal.timeout(20000),
    });
    // Explicit cancellation of an undici stream (redirect/size cap) emits an error event.
    // Consume that event as well as catching async iteration failures so it cannot crash a worker.
    res.body.on("error", () => {});
    if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
      res.body.destroy();
      const destination = new URL(String(res.headers.location), url).href;
      if (redirectPolicy && !(await redirectPolicy(destination)))
        throw new Error("Redirect destination disallows crawling");
      return await publicFetch(destination, redirects + 1, redirectPolicy);
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of res.body) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        res.body.destroy();
        throw new Error("Response too large");
      }
      chunks.push(Buffer.from(chunk));
    }
    return {
      url: url.href,
      status: res.statusCode,
      text: Buffer.concat(chunks).toString("utf8"),
      headers: res.headers,
      ms: Date.now() - started,
    };
  } finally {
    await dispatcher.close();
  }
}
const robotsCache = new Map<
  string,
  { until: number; rules: ReturnType<typeof robotsParser> | null; allow: boolean }
>();
export async function allowedByRobots(input: string) {
  const url = new URL(input);
  const key = url.origin;
  let cached = robotsCache.get(key);
  if (!cached || cached.until < Date.now()) {
    const result = await publicFetch(`${key}/robots.txt`);
    cached = {
      until: Date.now() + 3600000,
      rules: result.status === 200 ? robotsParser(`${key}/robots.txt`, result.text) : null,
      allow: result.status === 404 || result.status === 410,
    };
    if (robotsCache.size >= 500) robotsCache.delete(robotsCache.keys().next().value!);
    robotsCache.set(key, cached);
  }
  return cached.rules ? cached.rules.isAllowed(url.href, USER_AGENT) !== false : cached.allow;
}
const lastRequest = new Map<string, number>();
export async function crawl(input: string) {
  if (!(await allowedByRobots(input)))
    throw new Error("Source robots policy does not permit this fetch");
  const origin = new URL(input).origin;
  const delay = 2000 - (Date.now() - (lastRequest.get(origin) ?? 0));
  if (delay > 0) await new Promise((r) => setTimeout(r, delay));
  lastRequest.set(origin, Date.now());
  if (lastRequest.size > 500) lastRequest.delete(lastRequest.keys().next().value!);
  const result = await publicFetch(input, 0, allowedByRobots);
  if (new URL(result.url).origin !== origin && !(await allowedByRobots(result.url)))
    throw new Error("Redirect destination disallows crawling");
  return result;
}
export async function apiJson(url: string, init: RequestInit = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(25000) });
  if (!res.ok) throw new Error(`Provider HTTP ${res.status}`);
  return res.json() as Promise<any>;
}
