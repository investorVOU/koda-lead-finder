import * as cheerio from "cheerio";
import { z } from "zod";
import type { CountryCode } from "libphonenumber-js";
import type { Config, Settings } from "./config.js";
import { activity, reserve, type Database } from "./db.js";
import { crawl } from "./network.js";
import { extractEmails, validateContact, visibleBusinessText } from "./email-finder.js";
import { normalizePhone, publicPhones } from "./phones.js";
import { domain, ingest } from "./leads.js";
import { enqueue } from "./queue.js";
import { searchBusinesses } from "./search.js";
import { seal, unseal, hash } from "./security.js";
import { isBusinessSocial } from "./contact-links.js";
import { DeferredJob } from "./ai.js";

type PublicContact = { channel: string; address: string; sourceUrl: string; method: string };
const organization =
  /Organization|Business|Store|Clinic|Restaurant|Corporation|AutoDealer|RealEstateAgent|ProfessionalService|GeneralContractor|LocalBusiness/i;
const directoryHosts = [
  "businesslist.com.ng",
  "finelib.com",
  "nigeriagalleria.com",
  "ngdirectory.com",
  "vconnect.com",
];
const socialHosts = /(^|\.)(facebook|instagram|linkedin|twitter|x|tiktok|youtube)\.com$/;
export const isDirectory = (url: string) => {
  try {
    return directoryHosts.some(
      (h) => new URL(url).hostname === h || new URL(url).hostname.endsWith(`.${h}`),
    );
  } catch {
    return false;
  }
};
export function structuredOrganizations($: cheerio.CheerioAPI) {
  const result: any[] = [];
  function visit(value: any, depth = 0) {
    if (depth > 8 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value.slice(0, 100)) visit(item, depth + 1);
      return;
    }
    if (organization.test(String(value["@type"]))) result.push(value);
    for (const key of [
      "@graph",
      "mainEntity",
      "itemListElement",
      "item",
      "department",
      "subOrganization",
    ])
      visit(value[key], depth + 1);
  }
  $('script[type="application/ld+json"]').each((_i, el) => {
    try {
      visit(JSON.parse($(el).text()));
    } catch {}
  });
  return result;
}
function countryCode(value: unknown): CountryCode | undefined {
  if (typeof value !== "string") return undefined;
  if (/^[A-Z]{2}$/.test(value)) return value as CountryCode;
  for (const code of [
    "NG",
    "US",
    "GB",
    "CA",
    "AU",
    "DE",
    "FR",
    "AE",
    "NL",
    "IE",
    "ZA",
    "GH",
    "KE",
    "IN",
  ])
    if (
      new Intl.DisplayNames(["en"], { type: "region" }).of(code)?.toLowerCase() ===
      value.toLowerCase()
    )
      return code as CountryCode;
}
export function parsePublicContacts(html: string, url: string, verifiedCountry?: string) {
  const $ = cheerio.load(html);
  const orgs = structuredOrganizations($);
  const orgCountry = orgs
    .map((o) => o.address?.addressCountry?.name ?? o.address?.addressCountry)
    .find((v) => countryCode(v));
  const code = countryCode(orgCountry ?? verifiedCountry);
  const output: PublicContact[] = extractEmails(html, url).map((e) => ({
    channel: "email",
    address: e.address,
    sourceUrl: url,
    method: "visible/mailto/organization",
  }));
  const add = (channel: string, address: string, method: string) => {
    if (!output.some((c) => c.channel === channel && c.address === address))
      output.push({ channel, address, sourceUrl: url, method });
  };
  for (const org of orgs) {
    for (const item of [org, ...[].concat(org.contactPoint ?? [])]) {
      if (typeof item.telephone === "string") {
        const phone = normalizePhone(item.telephone, code);
        if (phone) add("phone", phone, "json-ld");
      }
      if (typeof item.email === "string") {
        const email = item.email
          .replace(/^mailto:/i, "")
          .trim()
          .toLowerCase();
        if (z.string().email().safeParse(email).success)
          add("email", email, "organization-json-ld");
      }
    }
    for (const value of [].concat(org.sameAs ?? []))
      if (typeof value === "string") {
        try {
          const u = new URL(value);
        if (isBusinessSocial(u.href)) add("social", u.href, "json-ld");
        } catch {}
      }
  }
  $("a[href]").each((_i, el) => {
    const href = $(el).attr("href") ?? "";
    try {
      if (/^tel:/i.test(href)) {
        const phone = normalizePhone(decodeURIComponent(href.slice(4)), code);
        if (phone) add("phone", phone, "tel");
      } else {
        const u = new URL(href, url);
        if (["wa.me", "api.whatsapp.com", "web.whatsapp.com"].includes(u.hostname)) {
          const raw = u.hostname === "wa.me" ? u.pathname.slice(1) : u.searchParams.get("phone");
          const phone = raw ? normalizePhone(`+${raw.replace(/\D/g, "")}`) : null;
          if (phone) add("whatsapp", phone, "explicit-whatsapp-link");
        } else if (isBusinessSocial(u.href)) add("social", u.href, "public-link");
      }
    } catch {}
  });
  $("script,style,noscript,svg").remove();
  const text = visibleBusinessText($).slice(0, 50000);
  for (const phone of publicPhones(text, code)) add("phone", phone, "visible-business-page");
  $("form").each((_i, el) => {
    const form = $(el);
    if (
      form.find('input[type="email"],textarea').length &&
      /contact|enquir|inquir|message|get.in.touch/i.test(
        `${url} ${form.text()} ${form.attr("id") ?? ""}`,
      )
    )
      add("contact_form", url, "public-contact-form");
  });
  const links = new Set<string>();
  $("a[href]").each((_i, el) => {
    try {
      const u = new URL($(el).attr("href")!, url);
      u.hash = "";
      if (
        u.origin === new URL(url).origin &&
        /contact|about|company|location|office|support|enquir/i.test(
          `${u.pathname} ${$(el).text()}`,
        ) &&
        !/logout|login|privacy|terms|cart|checkout/i.test(u.pathname)
      )
        links.add(u.href);
    } catch {}
  });
  const siteName =
    $('meta[property="og:site_name"]').attr("content") ??
    $("title").text().split(/[|–—]/)[0].trim();
  const needsRendering =
    !output.length &&
    text.trim().length < 200 &&
    (!!$("#root,#app,#__next").length || /enable javascript|requires javascript/i.test(text));
  return {
    contacts: output.slice(0, 50),
    links: [...links].slice(0, 6),
    country: orgCountry ? new Intl.DisplayNames(["en"], { type: "region" }).of(code!) : undefined,
    siteName,
    orgs,
    needsRendering,
  };
}
export async function persistPublicContacts(
  db: Database,
  c: Config,
  businessId: string,
  contacts: PublicContact[],
) {
  let saved = 0;
  for (const ct of contacts) {
    const row =
      (
        await db.query(
          "INSERT INTO contacts(business_id,channel,address,source_url,public_business) VALUES($1,$2,$3,$4,true) ON CONFLICT(channel,address) DO NOTHING RETURNING id",
          [businessId, ct.channel, ct.address, ct.sourceUrl],
        )
      ).rows[0] ??
      (
        await db.query(
          "SELECT id FROM contacts WHERE business_id=$1 AND channel=$2 AND address=$3",
          [businessId, ct.channel, ct.address],
        )
      ).rows[0];
    if (!row) {
      await activity(
        db,
        "contact-discovery",
        "Contact already belongs to another business; identity review required",
        businessId,
      );
      continue;
    }
    await db.query(
      "INSERT INTO contact_evidence(contact_id,source_url,method) VALUES($1,$2,$3) ON CONFLICT DO NOTHING",
      [row.id, ct.sourceUrl, ct.method],
    );
    if (ct.channel === "email")
      await enqueue(
        db,
        "validate-email",
        { contactId: row.id },
        `contact-dns:${row.id}:${Math.floor(Date.now() / 86400000)}`,
      );
    saved++;
  }
  return saved;
}
async function progress(
  db: Database,
  id: string,
  state: string,
  reason: string,
  pages: number,
  contacts: number,
  url?: string,
) {
  await db.query(
    "INSERT INTO contact_scrapes(business_id,state,reason,pages,contacts,current_url) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(business_id) DO UPDATE SET state=EXCLUDED.state,reason=EXCLUDED.reason,pages=EXCLUDED.pages,contacts=EXCLUDED.contacts,current_url=EXCLUDED.current_url,updated_at=now()",
    [id, state, reason, pages, contacts, url ?? null],
  );
}
export async function discoverContacts(db: Database, c: Config, s: Settings, businessId: string) {
  if (s.paused || s.finder.paused || s.operation.emergencyStop) return;
  const lead = (await db.query("SELECT * FROM businesses WHERE id=$1", [businessId])).rows[0];
  if (!lead) return;
  const searchLimit = Math.max(0, Math.min(100, Number(c.integrations.CONTACT_SEARCH_DAILY_LIMIT ?? 5)));
  if (!lead.website && c.integrations.SEARXNG_URL && await reserve(db, "contact_search", 1, searchLimit)) {
    await progress(db, businessId, "crawling", "Searching for the official business website", 0, 0);
    try {
      const found = await searchBusinesses(db, c, `${lead.name} ${lead.city} ${lead.country} official website`);
      const nameWords = lead.name.toLowerCase().split(/\W+/).filter((x: string) => x.length > 3);
      const candidate = found.results.find((r: any) => !isDirectory(r.url) && relevantSearchResult(r, lead.country, lead.city) && nameWords.some((word: string) => r.title.toLowerCase().includes(word)));
      if (candidate) {
        lead.website = candidate.url;
        await db.query("UPDATE businesses SET website=$2,website_status='candidate',website_evidence_url=$3 WHERE id=$1 AND website IS NULL", [businessId, candidate.url, candidate.url]);
      }
    } catch { /* Source failure remains visible in final progress and never requires AI. */ }
  }
  let pages = 0,
    count = 0;
  const errors: string[] = [];
  const queue: string[] = lead.website ? [lead.website] : [];
  const visited = new Set<string>();
  await progress(db, businessId, "crawling", "Reading public business pages", 0, 0, lead.website);
  const cacheKey = `contacts-v3:${hash(lead.website ?? businessId)}`;
  const cached = (
    await db.query("SELECT value FROM cache WHERE key=$1 AND expires_at>now()", [cacheKey])
  ).rows[0];
  if (cached) {
    const contacts: PublicContact[] = JSON.parse(unseal(cached.value, c.ENCRYPTION_KEY));
    count = await persistPublicContacts(db, c, businessId, contacts);
    await progress(
      db,
      businessId,
      count ? "done" : "no_contacts",
      "Cached public contact evidence",
      0,
      count,
    );
    return;
  }
  const evidence: PublicContact[] = [];
  while (queue.length && visited.size < Math.max(1, Math.min(8, Number(c.integrations.CONTACT_MAX_PAGES ?? 6)))) {
    const url = queue.shift()!;
    if (visited.has(url)) continue;
    visited.add(url);
    if (!(await reserve(db, "finder_pages", 1, s.finder.dailyPages))) {
      await progress(db, businessId, "deferred", "Daily crawl allowance reached; this job resumes after the UTC daily reset", pages, count, url);
      // Keep this same persistent job; spawning a new one every retry floods
      // the queue and incorrectly reports partially scraped sites as complete.
      throw new DeferredJob(Math.ceil((Date.parse(new Date(Date.now()+86400000).toISOString().slice(0,10))-Date.now())/1000)+5, "Daily crawl allowance reached");
    }
    await progress(db, businessId, "crawling", "Fetching permitted page", pages, count, url);
    try {
      const page = await crawl(url);
      if (page.status !== 200) {
        errors.push(`HTTP ${page.status}`);
        continue;
      }
      pages++;
      let parsed = parsePublicContacts(
        page.text,
        page.url,
        lead.location_verified ? lead.country : undefined,
      );
      if (parsed.needsRendering && c.integrations.CONTACT_JS_RENDERING === "true") {
        const { renderPublicPage } = await import("./render-page.js");
        parsed = parsePublicContacts(
          await renderPublicPage(page.url),
          page.url,
          lead.location_verified ? lead.country : undefined,
        );
      } else if (parsed.needsRendering)
        errors.push("JavaScript rendering needed; optional browser rendering is disabled");
      const tokens = String(lead.name)
        .toLowerCase()
        .split(/\W+/)
        .filter(
          (x: string) =>
            x.length > 3 &&
            !["home", "official", "website", "nigeria", "lagos", "abuja"].includes(x),
        );
      const identity =
        `${parsed.siteName} ${parsed.orgs.map((o) => o.name ?? "").join(" ")}`.toLowerCase();
      if (!isDirectory(page.url) && tokens.some((x: string) => identity.includes(x)))
        await db.query(
          "UPDATE businesses SET website_status='official',website_evidence_url=$2 WHERE id=$1",
          [businessId, page.url],
        );
      if (parsed.country)
        await db.query(
          "UPDATE businesses SET country=$2,location_verified=true,location_source_url=$3,location_verified_at=now() WHERE id=$1 AND location_verified=false",
          [businessId, parsed.country, page.url],
        );
      evidence.push(...parsed.contacts);
      count += await persistPublicContacts(db, c, businessId, parsed.contacts);
      for (const link of parsed.links)
        if (!visited.has(link) && !queue.includes(link)) queue.push(link);
      // Conventional contact/about URLs are tried only when no linked pages were found; access policies still apply.
      if (pages === 1 && !parsed.links.length)
        for (const path of ["/contact", "/contact-us", "/about"])
          queue.push(new URL(path, page.url).href);
    } catch {
      errors.push(
        "Access restriction, robots policy, timeout or network failure; no bypass attempted",
      );
    }
  }
  if (!count && c.integrations.SEARXNG_URL && await reserve(db, "contact_search", 1, searchLimit)) {
    try {
      const result = await searchBusinesses(
        db,
        c,
        `${lead.name} ${lead.city} ${lead.country} contact`,
      );
      for (const item of result.results.filter((r: any) => isDirectory(r.url)).slice(0, 2)) {
        if (!(await reserve(db, "finder_pages", 1, s.finder.dailyPages))) break;
        const page = await crawl(item.url);
        if (page.status !== 200) continue;
        // Only individual directory listings whose title matches this business, never a category's combined contacts.
        const parsed = parsePublicContacts(
          page.text,
          page.url,
          lead.location_verified ? lead.country : undefined,
        );
        const $ = cheerio.load(page.text);
        if (!$("h1").text().toLowerCase().includes(lead.name.toLowerCase())) continue;
        count += await persistPublicContacts(db, c, businessId, parsed.contacts);
        evidence.push(...parsed.contacts);
        pages++;
      }
    } catch {
      errors.push("Directory fallback unavailable or not permitted");
    }
  }
  // Cache extracted evidence, never whole website HTML. All exact page URLs survive caching.
  if (evidence.length)
    await db.query(
      "INSERT INTO cache(key,value,expires_at) VALUES($1,$2,now()+interval '1 day') ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,expires_at=EXCLUDED.expires_at",
      [cacheKey, seal(JSON.stringify(evidence), c.ENCRYPTION_KEY)],
    );
  const total = (
    await db.query("SELECT count(*)::int AS count FROM contacts WHERE business_id=$1", [businessId])
  ).rows[0].count;
  await progress(
    db,
    businessId,
    total ? "done" : pages ? "no_contacts" : "blocked",
    [
      total
        ? "Public contact extraction complete; DNS validation is separate from mailbox existence and consent"
        : "No public business contacts found",
      ...new Set(errors),
    ].join("; "),
    pages,
    total,
  );
  await activity(db, "contact-discovery", "Public contact discovery completed", businessId, {
    pages,
    contacts: total,
  });
  const audit = (await db.query("SELECT id FROM audits WHERE business_id=$1 ORDER BY created_at DESC LIMIT 1", [businessId])).rows[0];
  if (audit)
    await enqueue(db, "qualify", { businessId }, `contact-qualify:${businessId}:${audit.id}:${total}`);
  // No Groq calls occur anywhere in this job.
  for (const ct of (
    await db.query(
      "SELECT id FROM contacts WHERE business_id=$1 AND channel='email' AND validated_at IS NULL LIMIT 10",
      [businessId],
    )
  ).rows)
    await validateContact(db, c, ct.id);
}
export async function directoryDiscovery(db: Database, c: Config, s: Settings, input: any) {
  if (!isDirectory(input.url) || s.paused) return;
  if (!(await reserve(db, "finder_pages", 1, s.finder.dailyPages))) return;
  const page = await crawl(input.url);
  if (page.status !== 200) return;
  const $ = cheerio.load(page.text);
  const orgs = structuredOrganizations($);
  const heading = $("h1").first().text().trim();
  // Individual listings often expose a labelled Website link instead of JSON-LD.
  if (heading && !/\b(list|directory|companies|businesses|top\s+\d+)\b/i.test(heading)) {
    $("a[href]").each((_i, el) => {
      try {
        const link = new URL($(el).attr("href")!, page.url);
        if (link.origin !== new URL(page.url).origin && !isDirectory(link.href) && !socialHosts.test(link.hostname) && domain(link.href) && /^(visit\s+)?(official\s+)?(web\s?site|website)(\s+.*)?$/i.test($(el).text().trim())) orgs.push({ name: heading, url: link.href });
      } catch {}
    });
  }
  for (const org of orgs.slice(0, 10)) {
    if (!org.name || typeof org.url !== "string" || isDirectory(org.url) || !domain(org.url))
      continue;
    await ingest(db, {
      name: String(org.name).slice(0, 200),
      website: org.url,
      country: input.country,
      city: input.city,
      industry: input.industry,
      source: "searxng-directory",
      sourceUrl: page.url,
      description:
        "Official website candidate published in a public directory; website identity requires verification.",
    });
  }
  await activity(
    db,
    "discovery",
    "Permitted directory checked for official business websites",
    null,
    { url: page.url, candidates: orgs.length },
  );
}
export function relevantSearchResult(r: any, country: string, city: string, industry = "") {
  try {
    const u = new URL(r.url);
    if (
      !domain(u.href) ||
      socialHosts.test(u.hostname) ||
      /\.(pdf|jpg|png|zip)$/i.test(u.pathname) ||
      /\/(news|blog|tag|wiki|article|search)\//i.test(u.pathname)
    )
      return false;
    const text = `${r.title} ${r.content} ${u.hostname}`.toLowerCase();
    if (r.engines?.includes("kodarai places")) return true;
    const terms = industry.toLowerCase().split(/\W+/).filter((w) => w.length > 3 && !["companies", "businesses", "services"].includes(w)).map((w) => w.replace(/s$/, ""));
    if (/car|dealership/.test(industry)) terms.push("motor", "auto", "car");
    if (/real estate/.test(industry)) terms.push("realty", "propert");
    if (/construction/.test(industry)) terms.push("build", "engineer");
    const identity = `${r.title} ${u.hostname}`.toLowerCase();
    if (terms.length && !terms.some((w) => new RegExp(`\\b${w}[a-z]*\\b`, "i").test(identity))) return false;
    return [city, country].filter(Boolean).some((part) => text.includes(part.toLowerCase()));
  } catch {
    return false;
  }
}
