import * as cheerio from "cheerio";
import { z } from "zod";
import type { Config, Settings } from "./config.js";
import { activity, reserve, usage, type Database } from "./db.js";
import { apiJson, crawl } from "./network.js";
import { ingest, leadSchema, type LeadInput } from "./leads.js";
import { selectedStrategy } from "./strategies.js";
import { enqueue } from "./queue.js";

export async function discover(db: Database, config: Config, s: Settings) {
  if (s.paused) return;
  const cursor = (await db.query("SELECT value FROM cursors WHERE key='discovery'")).rows[0]
    ?.value ?? { index: 0, pages: {} };
  const region = selectedStrategy(s, cursor.index);
  const countries = region?.countries ?? s.countries;
  const industries = region?.industries ?? s.industries;
  const cities = region?.cities ?? s.cities;
  const targets = countries.flatMap((country) =>
    industries.flatMap((industry) =>
      (cities.length ? cities : [""]).map((city) => ({ country, industry, city })),
    ),
  );
  const target = targets[cursor.index % targets.length];
  const strategies = [
    ...(config.integrations.GOOGLE_PLACES_API_KEY ? ["places"] : []),
    ...(config.integrations.BRAVE_SEARCH_API_KEY ? ["search", "intent"] : []),
    ...s.sources.filter((x) => x.termsAccepted).map((x) => x.id),
  ];
  if (!strategies.length) {
    await activity(db, "discovery", "No discovery provider configured");
    return;
  }
  const strategy = strategies[Math.floor(cursor.index / targets.length) % strategies.length];
  const callBudget = await reserve(db, "api", s.discoveryCallCost, s.dailyApiBudget);
  if (!callBudget) {
    await activity(db, "supervisor", "API budget exhausted");
    return;
  }
  if (
    region &&
    !(await reserve(db, `api:strategy:${region.id}`, s.discoveryCallCost, region.dailyApiBudget))
  ) {
    await activity(db, "supervisor", "Regional API budget exhausted", null, {
      strategy: region.id,
    });
    return;
  }
  await usage(db, "api", strategy, s.discoveryCallCost);
  const query = `${target.industry} ${target.city} ${target.country} ${s.businessSizes[0] ?? ""}`;
  let leads: LeadInput[] = [];
  const pageKey = `${strategy}:${query}`;
  const page = cursor.pages[pageKey] ?? 0;
  if (strategy === "places") {
    const data = await apiJson("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": config.integrations.GOOGLE_PLACES_API_KEY!,
        "X-Goog-FieldMask":
          "places.id,places.displayName,places.websiteUri,places.internationalPhoneNumber,places.googleMapsUri,places.formattedAddress,places.addressComponents,places.attributions,nextPageToken",
      },
      body: JSON.stringify({
        textQuery: query,
        pageSize: 20,
        ...(typeof page === "string" ? { pageToken: page } : {}),
      }),
    });
    leads = (data.places ?? [])
      .filter((p: any) => p.displayName?.text)
      .map((p: any) => ({
        ...target,
        country:
          p.addressComponents?.find((a: any) => a.types?.includes("country"))?.longText ??
          target.country,
        locationVerified: !!p.addressComponents?.find((a: any) => a.types?.includes("country")),
        locationSourceUrl: p.googleMapsUri ?? "https://maps.google.com",
        name: p.displayName.text,
        website: p.websiteUri ?? null,
        description: p.formattedAddress ?? "",
        source: "google-places",
        sourceUrl:
          p.googleMapsUri ??
          `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.displayName.text)}&query_place_id=${encodeURIComponent(p.id)}`,
        externalId: p.id,
        attribution: JSON.stringify(p.attributions ?? []),
        sourceExpiresAt: new Date(Date.now() + 29 * 86400000).toISOString(),
        contacts: p.internationalPhoneNumber
          ? [
              {
                channel: "phone",
                address: p.internationalPhoneNumber,
                sourceUrl: p.googleMapsUri ?? "https://maps.google.com",
                publicBusiness: true,
              },
            ]
          : [],
      }));
    cursor.pages[pageKey] = data.nextPageToken ?? 0;
  } else if (strategy === "search" || strategy === "intent") {
    const offset = typeof page === "number" ? page % 10 : 0;
    const q =
      strategy === "intent"
        ? `${query} ("looking for a web developer" OR "need a mobile app developer" OR "hiring freelance developers" OR "seeking a website redesign" OR "software development proposals" OR "Web3 developer" OR "AI and automation services" OR "request for quotations")`
        : query;
    const data = await apiJson(
      `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(q)}&count=10&offset=${offset}`,
      { headers: { "X-Subscription-Token": config.integrations.BRAVE_SEARCH_API_KEY! } },
    );
    for (const result of data.web?.results ?? []) {
      if (!result.url || !result.title) continue;
      leads.push(
        leadSchema.parse({
          ...target,
          name: result.title.slice(0, 200),
          website: result.url,
          description: result.description ?? "",
          source: strategy === "intent" ? "brave-intent" : "brave-search",
          sourceUrl: result.url,
        }),
      );
    }
    cursor.pages[pageKey] = offset + 1;
  } else {
    const source = s.sources.find((x) => x.id === strategy)!;
    const response = await crawl(source.url);
    if (response.status !== 200) throw new Error("Discovery source unavailable");
    if (source.kind === "json" || source.kind === "kodarai") {
      const data = z.array(leadSchema).max(1000).parse(JSON.parse(response.text));
      leads = data.map((l) => ({ ...l, source: source.id, attribution: source.attribution }));
    } else if (source.kind === "rss") {
      const $ = cheerio.load(response.text, { xml: true });
      $("item,entry")
        .slice(0, 20)
        .each((_i, el) => {
          const node = $(el);
          const url = node.find("link").attr("href") ?? node.find("link").text();
          const title = node.find("title").text();
          if (url && title)
            leads.push(
              leadSchema.parse({
                ...target,
                name: title.slice(0, 200),
                website: url,
                description: node.find("description,summary").text().slice(0, 6000),
                source: source.id,
                sourceUrl: url,
                attribution: source.attribution,
              }),
            );
        });
    } else {
      const $ = cheerio.load(response.text);
      $('script[type="application/ld+json"]').each((_i, el) => {
        try {
          const raw = JSON.parse($(el).text());
          const nodes = Array.isArray(raw) ? raw : (raw["@graph"] ?? [raw]);
          for (const p of nodes)
            if (
              p.name &&
              p.url &&
              /Business|Organization|Store|Clinic|Restaurant/.test(String(p["@type"]))
            )
              leads.push(
                leadSchema.parse({
                  ...target,
                  name: p.name,
                  website: p.url,
                  description: p.description ?? "",
                  source: source.id,
                  sourceUrl: source.url,
                  attribution: source.attribution,
                  contacts: p.email
                    ? [
                        {
                          channel: "email",
                          address: p.email,
                          sourceUrl: source.url,
                          publicBusiness: true,
                        },
                      ]
                    : [],
                }),
              );
        } catch {
          /* Invalid structured directory entries are excluded. */
        }
      });
    }
    cursor.pages[pageKey] = 0;
  }
  for (const lead of leads) {
    if (!(await reserve(db, "discovery", 1, s.dailyDiscovery))) break;
    if (region && !(await reserve(db, `discovery:strategy:${region.id}`, 1, region.dailyDiscovery)))
      break;
    const result = await ingest(db, { ...lead, strategyId: region?.id ?? null });
    if(result.id&&!result.created) await enqueue(db,"evidence",{businessId:result.id,sourceUrl:lead.sourceUrl},`evidence-discovery:${result.id}:${Math.floor(Date.now()/86400000)}`);
  }
  cursor.index++;
  await db.query(
    "INSERT INTO cursors(key,value) VALUES('discovery',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
    [JSON.stringify(cursor)],
  );
  await activity(db, "discovery", "Discovery strategy completed", null, {
    strategy,
    target,
    count: leads.length,
  });
}
