import { resolveMx, resolve4, resolve6 } from "node:dns/promises";
import { domainToASCII } from "node:url";
import * as cheerio from "cheerio";
import { z } from "zod";
import { xlsxContacts } from "./xlsx.js";
import Papa from "papaparse";
import type { Config, Settings } from "./config.js";
import { activity, reserve, settings, type Database, type Db } from "./db.js";
import { apiJson } from "./network.js";
import { domain, ingest, leadSchema, normalizeContact } from "./leads.js";
import { hash, seal, unseal, csvCell, addressHash } from "./security.js";
import { enqueue } from "./queue.js";
import { contactPolicy } from "./compliance.js";
import { selectedStrategy } from "./strategies.js";
import { discoverContacts, relevantSearchResult, isDirectory } from "./contact-pipeline.js";
import { searchBusinesses } from "./search.js";

// Adapted from KodarAi's extractPublicBusinessEmail pure extraction logic.
// Keep this package deployable without importing TanStack handlers or subscription gates.
const emailPattern =
  /[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?(?:\.[A-Z0-9](?:[A-Z0-9-]{0,61}[A-Z0-9])?)+/gi;
const role =
  /^(info|hello|contact|sales|support|enquir(?:y|ies)|admin|office|team|business|service|bookings?|appointments?|careers|jobs|hr|recruitment|projects|partnerships|marketing)([._+-].*)?$/i;
export function visibleBusinessText($: cheerio.CheerioAPI) {
  const body = $("body").clone();
  body.find("br,hr").replaceWith(" ");
  body.find("p,div,a,li,section,header,footer,address,h1,h2,h3,h4,h5,h6,td,tr").append(" ");
  return body.text().replace(/\s+/g, " ").trim();
}
export function extractEmails(html: string, url: string) {
  const $ = cheerio.load(html);
  const organizationEmails = new Set<string>();
  $('script[type="application/ld+json"]').each((_i, el) => {
    try {
      const raw = JSON.parse($(el).text());
      const values = Array.isArray(raw) ? raw : (raw["@graph"] ?? [raw]);
      for (const org of values)
        if (
          /Organization|Business|Store|Clinic|Restaurant/.test(String(org["@type"])) &&
          typeof org.email === "string"
        )
          organizationEmails.add(org.email.replace(/^mailto:/i, "").toLowerCase());
    } catch {}
  });
  $("script,style,noscript,svg").remove();
  const candidates = new Set<string>();
  for (const m of visibleBusinessText($).matchAll(emailPattern)) candidates.add(m[0].toLowerCase());
  $('a[href^="mailto:"]').each((_i, el) => {
    try {
      const value = decodeURIComponent($(el).attr("href")!.slice(7).split("?")[0]);
      for (const m of value.matchAll(emailPattern)) candidates.add(m[0].toLowerCase());
    } catch {}
  });
  for (const value of organizationEmails) candidates.add(value);
  return [...candidates]
    .filter((address) => {
      if (
        !z.string().email().safeParse(address).success ||
        address.length > 254 ||
        /@(?:example\.(?:com|org|net)|sentry\.io)$/.test(address)
      )
        return false;
      const [local] = address.split("@");
      return organizationEmails.has(address) || role.test(local);
    })
    .map((address) => ({
      address,
      sourceUrl: url,
      publicBusiness: true,
      officialDomain: address.split("@")[1] === domain(url),
    }));
}
export type EmailValidation = {
  normalized: string;
  syntax: boolean;
  domainValid: boolean;
  mxStatus: "mx_present" | "null_mx" | "no_mx" | "dns_error" | "invalid";
  mxHosts: string[];
  mailboxVerified: false;
  consentVerified: false;
  checkedAt: string;
};
export async function validateEmail(
  address: string,
  dns: {
    resolveMx: (host: string) => Promise<{ exchange: string; priority: number }[]>;
    resolve4: (host: string) => Promise<string[]>;
    resolve6: (host: string) => Promise<string[]>;
  } = { resolveMx, resolve4, resolve6 },
): Promise<EmailValidation> {
  const lower = address.trim().toLowerCase();
  const at = lower.lastIndexOf("@");
  const ascii = at >= 0 ? domainToASCII(lower.slice(at + 1)) : "";
  const normalized = at >= 0 ? `${lower.slice(0, at)}@${ascii}` : lower;
  const result: EmailValidation = {
    normalized,
    syntax: z.string().email().safeParse(normalized).success && normalized.length <= 254,
    domainValid: false,
    mxStatus: "invalid",
    mxHosts: [],
    mailboxVerified: false,
    consentVerified: false,
    checkedAt: new Date().toISOString(),
  };
  if (!result.syntax) return result;
  try {
    const mx = await dns.resolveMx(ascii);
    if (mx.some((x) => x.exchange === "" || x.exchange === ".")) {
      result.domainValid = true;
      result.mxStatus = "null_mx";
      return result;
    }
    if (mx.length) {
      result.domainValid = true;
      result.mxStatus = "mx_present";
      result.mxHosts = mx.map((x) => x.exchange.toLowerCase());
      return result;
    }
    result.mxStatus = "no_mx";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!["ENODATA", "ENOTFOUND", "ENODOMAIN"].includes(code ?? "")) {
      result.mxStatus = "dns_error";
      return result;
    }
    result.mxStatus = "no_mx";
  }
  const a = await Promise.allSettled([dns.resolve4(ascii), dns.resolve6(ascii)]);
  result.domainValid = a.some((x) => x.status === "fulfilled" && x.value.length > 0);
  return result;
}
export async function validateContact(db: Db, c: Config, contactId: string) {
  const contact = (
    await db.query("SELECT * FROM contacts WHERE id=$1 AND channel='email'", [contactId])
  ).rows[0];
  if (!contact) return;
  const host = contact.address.split("@")[1];
  const key = `dns:${host}`;
  const cached = (
    await db.query("SELECT value FROM cache WHERE key=$1 AND expires_at>now()", [key])
  ).rows[0];
  const validation = cached
    ? { ...JSON.parse(unseal(cached.value, c.ENCRYPTION_KEY)), normalized: contact.address }
    : await validateEmail(contact.address);
  if (!cached)
    await db.query(
      "INSERT INTO cache(key,value,expires_at) VALUES($1,$2,now()+interval '12 hours') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,expires_at=EXCLUDED.expires_at",
      [key, seal(JSON.stringify(validation), c.ENCRYPTION_KEY)],
    );
  await db.query("UPDATE contacts SET validation=$2,validated_at=now() WHERE id=$1", [
    contactId,
    JSON.stringify(validation),
  ]);
}
export async function findEmails(db: Database, c: Config, s: Settings, businessId: string) {
  return discoverContacts(db, c, s, businessId);
}
export async function finderDiscovery(db: Database, c: Config, s: Settings, keyword?: string, target?: { country: string; city: string; industry: string }) {
  if (s.paused || s.finder.paused) return;
  const cursor = (await db.query("SELECT value FROM cursors WHERE key='finder'")).rows[0]
    ?.value ?? { index: 0 };
  const region = selectedStrategy(s, cursor.index);
  const countries = region?.countries ?? s.countries;
  const industries = region?.industries ?? s.industries;
  const cities = region?.cities ?? s.cities;
  const country = target?.country ?? countries[cursor.index % countries.length];
  const industry = target?.industry ?? industries[Math.floor(cursor.index / countries.length) % industries.length];
  const city = target?.city ?? (cities.length ? cities[cursor.index % cities.length] : "");
  const key =
    keyword ?? [...s.finder.keywords,"looking for a web developer","need a mobile app developer","hiring freelance developers","seeking a website redesign","requesting software development proposals","looking for a Web3 developer","seeking AI and automation services","open requests for quotations"][cursor.index % (s.finder.keywords.length+8)];
  const service = s.finder.services[cursor.index % Math.max(1, s.finder.services.length)] ?? "";
  // Alternate broad business discovery with buying-intent searches. A business
  // need not publish "looking for a developer" to be discoverable.
  const query = [industry, city, country, ...(keyword !== undefined || cursor.index % 2 ? [key, service] : [])].filter(Boolean).join(" ");
  const sources = [
    ...(s.finder.searxngEnabled && c.integrations.SEARXNG_URL ? ["searxng"] : []),
    ...(s.finder.osmEnabled && s.finder.osmAreas.length && c.integrations.INTEGRATION_OVERPASS_ENABLED !== "false" ? ["osm"] : []),
  ];
  const source = sources.length ? sources[cursor.index % sources.length] : null;
  const run = (
    await db.query("INSERT INTO finder_runs(query,source) VALUES($1,$2) RETURNING id", [
      query,
      source ?? "existing-websites",
    ])
  ).rows[0];
  let businesses = 0;
  try {
    if (source === "searxng") {
      const data = await searchBusinesses(db, c, query);
      const ranked = [...data.results].sort((a: any, b: any) => Number(b.engines.includes("kodarai places")) - Number(a.engines.includes("kodarai places")));
      for (const r of ranked.filter((r: any) => relevantSearchResult(r, country, city, industry)).slice(0, Math.max(1, Math.min(20, Number(c.integrations.SEARXNG_RESULTS_PER_QUERY ?? 10))))) {
        if (!(await reserve(db, "discovery", 1, s.dailyDiscovery))) break;
        if (region && !(await reserve(db, `discovery:strategy:${region.id}`, 1, region.dailyDiscovery))) break;
        if (isDirectory(r.url)) {
          await enqueue(db, "directory-discovery", { url: r.url, country, city, industry }, `directory:${hash(r.url)}:${Math.floor(Date.now()/86400000)}`);
          continue;
        }
        const parsed = leadSchema.safeParse({ name: String(r.title).split(/[|–—]/)[0].trim().slice(0, 200), website: r.url, country, city, industry,
          description: String(r.content ?? "").slice(0, 6000), source: "searxng", sourceUrl: r.url, strategyId: region?.id ?? null,
          attribution: `Search via SearXNG; upstream: ${r.engines.join(", ")}`,
          sourceExpiresAt: r.engines.includes("kodarai places") ? new Date(Date.now()+29*86400000).toISOString() : null,
        });
        if (parsed.success) { const result = await ingest(db, parsed.data); if (result.created) businesses++; }
      }
    } else if (source === "osm") {
      const area = s.finder.osmAreas[cursor.index % s.finder.osmAreas.length];
      if (
        area.north <= area.south ||
        area.east <= area.west ||
        area.north - area.south > 0.2 ||
        area.east - area.west > 0.2
      )
        throw new Error("Use a small bounded OSM area (at most 0.2 degrees per side)");
      const [tag, value] = area.tag.split("=");
      const query = `[out:json][timeout:20];nwr["${tag}"="${value}"]["name"](${area.south},${area.west},${area.north},${area.east});out tags 50;`;
      const cacheKey = `osm:${hash(query)}`;
      const cached = (
        await db.query("SELECT value FROM cache WHERE key=$1 AND expires_at>now()", [cacheKey])
      ).rows[0];
      const data = cached
        ? JSON.parse(unseal(cached.value, c.ENCRYPTION_KEY))
        : await apiJson(c.integrations.OVERPASS_URL ?? "https://overpass-api.de/api/interpreter", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "User-Agent": `KodarAiClientAgent/1.0 (${c.APP_URL})`,
            },
            body: new URLSearchParams({ data: query }),
          });
      if (!cached)
        await db.query(
          "INSERT INTO cache(key,value,expires_at) VALUES($1,$2,now()+interval '7 days') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,expires_at=EXCLUDED.expires_at",
          [cacheKey, seal(JSON.stringify(data), c.ENCRYPTION_KEY)],
        );
      for (const r of data.elements ?? []) {
        if (!(await reserve(db, "discovery", 1, s.dailyDiscovery))) break;
        if (
          region &&
          !(await reserve(db, `discovery:strategy:${region.id}`, 1, region.dailyDiscovery))
        )
          break;
        const tags = r.tags;
        const website = tags["contact:website"] ?? tags.website;
        const sourceUrl = `https://www.openstreetmap.org/${r.type}/${r.id}`;
        const email = tags["contact:email"] ?? tags.email;
        const phone = tags["contact:phone"] ?? tags.phone;
        const contacts = [];
        if (email && role.test(email.split("@")[0]))
          contacts.push({ channel: "email", address: email, sourceUrl, publicBusiness: true });
        if (phone?.startsWith("+"))
          contacts.push({ channel: "phone", address: phone, sourceUrl, publicBusiness: true });
        const actualCountry =
          tags["addr:country"] && /^[A-Za-z]{2}$/.test(tags["addr:country"])
            ? new Intl.DisplayNames(["en"], { type: "region" }).of(
                tags["addr:country"].toUpperCase(),
              )
            : null;
        const parsed = leadSchema.safeParse({
          name: tags.name,
          website: website ?? null,
          country: actualCountry ?? area.country,
          city: area.city,
          industry,
          source: "openstreetmap",
          sourceUrl,
          locationVerified: !!actualCountry,
          locationSourceUrl: sourceUrl,
          strategyId: region?.id ?? null,
          attribution: "© OpenStreetMap contributors; ODbL https://www.openstreetmap.org/copyright",
          externalId: `${r.type}/${r.id}`,
          contacts,
        });
        if (parsed.success) {
          const result = await ingest(db, parsed.data);
          if (result.created) businesses++;
        }
      }
    }
    const leads = (
      await db.query(
        `SELECT b.id FROM businesses b LEFT JOIN contact_scrapes cs ON cs.business_id=b.id
         WHERE website IS NOT NULL AND (cs.business_id IS NULL OR cs.updated_at<now()-interval '7 days')
         AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.kind='find-email' AND j.state IN ('pending','running') AND j.payload->>'businessId'=b.id::text)
         ORDER BY score DESC,b.discovered_at LIMIT 25`,
      )
    ).rows;
    for (const lead of leads)
      await enqueue(
        db,
        "find-email",
        { businessId: lead.id },
        `finder:${lead.id}:${Math.floor(Date.now() / 86400000)}`,
      );
    await db.query(
      "UPDATE finder_runs SET state='done',businesses=$2,contacts=(SELECT count(*) FROM contacts WHERE channel='email' AND discovered_at>=(SELECT created_at FROM finder_runs WHERE id=$1)),finished_at=now() WHERE id=$1",
      [run.id, businesses],
    );
  } catch (error) {
    await db.query("UPDATE finder_runs SET state='failed',finished_at=now() WHERE id=$1", [run.id]);
    await activity(db, "discovery", "Discovery source failed; advancing to the next configured source", null, { source });
    void error;
  }
  cursor.index++;
  await db.query(
    "INSERT INTO cursors(key,value) VALUES('finder',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",
    [JSON.stringify(cursor)],
  );
  if (source === "searxng" && sources.includes("osm")) await enqueue(db, "finder", {}, `finder-fallback:${run.id}`, new Date(Date.now()+1000));
}
export const contactFilterSchema = z.object({
  channel: z.enum(["email", "phone", "whatsapp", "social", "contact_form", "all"]).default("email"),
  search: z.string().max(200).default(""),
  country: z.string().max(100).default(""),
  industry: z.string().max(100).default(""),
  scope: z.enum(["research", "eligible"]).default("research"),
  ids: z.array(z.string().uuid()).max(10000).optional(),
});
export async function contactRows(db: Db, c: Config, filter: unknown) {
  const f = contactFilterSchema.parse(filter);
  const s = await settings(db);
  const rows = (
    await db.query(
      `SELECT c.*,b.name,b.website,b.country,b.city,b.industry,b.score,b.stage,b.takeover,b.contacted_channel,b.timezone,b.opportunity,b.source,b.source_attribution,b.estimated_min,b.estimated_max,b.estimate_currency,b.pricing_profile_id,b.recommended_service_id,b.estimation_confidence,b.location_verified,b.id AS business_id,
    (SELECT address FROM contacts pc WHERE pc.business_id=b.id AND pc.channel='phone' LIMIT 1) AS phone,
    COALESCE((SELECT jsonb_agg(jsonb_build_object('url',ce.source_url,'method',ce.method,'discoveredAt',ce.discovered_at)) FROM contact_evidence ce WHERE ce.contact_id=c.id),'[]'::jsonb) AS provenance
    FROM contacts c JOIN businesses b ON c.business_id=b.id WHERE ($5='all' OR c.channel=$5) AND (c.address ILIKE $1 OR b.name ILIKE $1)
    AND ($2='' OR b.country=$2) AND ($3='' OR b.industry=$3) AND ($4::uuid[] IS NULL OR c.id=ANY($4)) ORDER BY b.score DESC,c.discovered_at DESC LIMIT 10000`,
      [`%${f.search}%`, f.country, f.industry, f.ids ?? null, f.channel],
    )
  ).rows;
  const checked = rows.filter((r) => ["email", "whatsapp"].includes(r.channel));
  const [suppressed, consents] = await Promise.all([
    db.query("SELECT address_hash FROM suppressions WHERE address_hash=ANY($1::text[])", [checked.map((r) => addressHash(r.address, c.ENCRYPTION_KEY))]),
    db.query("SELECT DISTINCT ON(contact_id) * FROM consent WHERE contact_id=ANY($1::uuid[]) ORDER BY contact_id,recorded_at DESC,id DESC", [checked.map((r) => r.id)]),
  ]);
  const suppressionSet = new Set(suppressed.rows.map((r) => r.address_hash));
  const consentMap = new Map(consents.rows.map((r) => [r.contact_id, r]));
  const output = [];
  for (const r of rows) {
    const decision = ["email", "whatsapp"].includes(r.channel) ? await contactPolicy(db, c, s, { ...r, id: r.business_id }, r, { suppressed: suppressionSet.has(addressHash(r.address, c.ENCRYPTION_KEY)), consent: consentMap.get(r.id) }) : { allowed: false, reason: "Research contact; automatic communication is not supported for this channel" };
    if (f.scope === "eligible" && !decision.allowed) continue;
    output.push({
      ...r,
      eligibility: decision.allowed ? "eligible" : "research_only",
      eligibilityReason: decision.reason,
      mailboxVerified: false,
      consentIsSeparate: true,
    });
  }
  return output;
}
export async function exportContacts(rows: any[], format: "csv" | "xlsx" | "txt" | "json") {
  if (format === "txt")
    return {
      type: "text/plain",
      body: Buffer.from([...new Set(rows.map((x) => x.address))].join("\n")),
    };
  const data = rows.map((r) => ({
    business: r.name,
    channel: r.channel ?? "email",
    address: r.address,
    email: !r.channel || r.channel === "email" ? r.address : "",
    website: r.website ?? "",
    phone: r.phone ?? "",
    country: r.country,
    city: r.city,
    industry: r.industry,
    source: r.source,
    sourceUrl: r.source_url,
    provenance: JSON.stringify(r.provenance ?? [{ url: r.source_url, method: "public-source" }]),
    attribution: r.source_attribution,
    discoveredAt: new Date(r.discovered_at).toISOString(),
    syntaxValid: r.validation?.syntax ?? false,
    domainValid: r.validation?.domainValid ?? false,
    mxStatus: r.validation?.mxStatus ?? "unchecked",
    mailboxVerified: false,
    eligibility: r.eligibility,
    eligibilityReason: r.eligibilityReason,
    opportunityEvidence: r.opportunity?.summary ?? "",
    locationVerified: r.location_verified ?? false,
    estimatedMin: r.estimated_min ?? null,
    estimatedMax: r.estimated_max ?? null,
    currency: r.estimate_currency ?? null,
    pricingProfile: r.pricing_profile_id ?? null,
    service: r.recommended_service_id ?? null,
    estimationConfidence: r.estimation_confidence ?? 0,
  }));
  if (format === "json")
    return {
      type: "application/json",
      body: Buffer.from(
        JSON.stringify(
          {
            exportedAt: new Date().toISOString(),
            notes:
              "DNS/MX checks do not verify mailbox existence or consent. Eligibility is a policy assessment; sending additionally requires activation and operational checks.",
            contacts: data,
          },
          null,
          2,
        ),
      ),
    };
  const keys = Object.keys(
    data[0] ?? {
      business: "",
      email: "",
      website: "",
      country: "",
      industry: "",
      sourceUrl: "",
      eligibility: "",
      eligibilityReason: "",
    },
  );
  if (format === "csv")
    return {
      type: "text/csv",
      body: Buffer.from(
        [
          keys.map(csvCell).join(","),
          ...data.map((r) => keys.map((k) => csvCell((r as any)[k])).join(",")),
        ].join("\r\n"),
      ),
    };
  return {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    body: xlsxContacts(keys, data),
  };
}
export function parseContactImport(text: string, format: "csv" | "json") {
  const raw =
    format === "json"
      ? JSON.parse(text)
      : Papa.parse<Record<string, string>>(text, { header: true, skipEmptyLines: true }).data;
  const rows = Array.isArray(raw) ? raw : raw.contacts;
  if (!Array.isArray(rows) || rows.length > 1000)
    throw new Error("Import at most 1000 rows at a time");
  return rows.map((r) => {
    const website = r.website || null;
    const sourceUrl = r.sourceUrl || r.source_url || website;
    if (!sourceUrl) throw new Error("Each contact needs a provenance source URL");
    return leadSchema.parse({
      name: r.business ?? r.name,
      website,
      country: r.country,
      city: r.city ?? "",
      industry: r.industry ?? "",
      source: "owner-import",
      sourceUrl,
      contacts: [
        {
          channel: "email",
          address: normalizeContact("email", r.email ?? r.address),
          sourceUrl,
          publicBusiness: r.publicBusiness === true || r.publicBusiness === "true",
        },
      ],
    });
  });
}
