import * as cheerio from "cheerio";
import type { Config, Settings } from "./config.js";
import { activity, reserve, type Database } from "./db.js";
import { crawl, apiJson, validateUrl } from "./network.js";
import { getLead, normalizeContact } from "./leads.js";
import { enqueue } from "./queue.js";
import { publicPhones } from "./phones.js";
import { isBusinessSocial } from "./contact-links.js";
import { DeferredJob } from "./ai.js";
import { discoverSignals, storeSignals } from "./evidence.js";

export type Finding = {
  id: string;
  summary: string;
  evidence: string;
  url: string;
  verified: boolean;
  service: string;
};
export function analyzeHtml(
  html: string,
  url: string,
): {
  findings: Finding[];
  text: string;
  links: string[];
  contacts: { channel: string; address: string }[];
} {
  const $ = cheerio.load(html);
  $("script,style,noscript,svg").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim().slice(0, 12000);
  const findings: Finding[] = [];
  const contacts: { channel: string; address: string }[] = [];
  const add = (id: string, summary: string, evidence: string, verified: boolean, service: string) =>
    findings.push({ id, summary, evidence, url, verified, service });
  if (new URL(url).protocol === "http:")
    add(
      "https",
      "The sampled page uses HTTP",
      "Final response URL uses http:",
      true,
      "Website maintenance",
    );
  if (!$('meta[name="viewport"]').length)
    add(
      "viewport",
      "No viewport declaration on the sampled page",
      "HTML has no meta[name=viewport]",
      true,
      "Website modernization",
    );
  if (!$("title").text().trim())
    add(
      "title",
      "No page title on the sampled page",
      "HTML title is empty or absent",
      true,
      "Technical SEO",
    );
  if (!$('meta[name="description"]').attr("content"))
    add(
      "description",
      "No meta description on the sampled page",
      "HTML lacks a meta description",
      true,
      "Technical SEO",
    );
  const missingAlt = $("img:not([alt])").length;
  if (missingAlt)
    add(
      "alt",
      "Images without alternative text",
      `${missingAlt} img elements lack an alt attribute on this page`,
      true,
      "Website maintenance",
    );
  if (!$("form").length)
    add(
      "form",
      "An inquiry form may be useful",
      "No form element observed; JavaScript-rendered forms were not checked",
      false,
      "Custom web applications",
    );
  if (!/book|appointment|schedule|reserve/i.test(text))
    add(
      "booking",
      "Assess whether online booking would help",
      "No booking terminology on sampled page; this is a business-fit hypothesis",
      false,
      "Booking systems",
    );
  const links: string[] = [];
  $("a[href]").each((_i, el) => {
    const href = $(el).attr("href")!;
    try {
      if (href.startsWith("mailto:"))
        contacts.push({
          channel: "email",
          address: normalizeContact("email", href.slice(7).split("?")[0]),
        });
      else if (href.startsWith("tel:"))
        contacts.push({ channel: "phone", address: normalizeContact("phone", href.slice(4)) });
      else {
        const u = new URL(href, url);
        if (["wa.me", "api.whatsapp.com"].includes(u.hostname)) {
          const phone = u.hostname === "wa.me" ? u.pathname.slice(1) : u.searchParams.get("phone");
          if (phone)
            contacts.push({
              channel: "whatsapp",
              address: normalizeContact("whatsapp", `+${phone.replace(/^\+/, "")}`),
            });
        }
        if (
          [
            "facebook.com",
            "www.facebook.com",
            "instagram.com",
            "www.instagram.com",
            "linkedin.com",
            "www.linkedin.com",
          ].includes(u.hostname) && isBusinessSocial(u.href)
        )
          contacts.push({ channel: "social", address: u.href });
        if (u.origin === new URL(url).origin && !u.hash) links.push(u.href);
      }
    } catch {
      /* A visible malformed address is not a usable contact. */
    }
  });
  for (const phone of publicPhones(text)) if (!contacts.some((ct) => ct.address === phone)) contacts.push({ channel: "phone", address: phone });
  return { findings, text, links: [...new Set(links)].slice(0, 12), contacts };
}
export function intentSignals(text: string, url: string, publishedAt: string | null = null) {
  const patterns = [
    [
      "developer_request",
      /(?:looking for|seeking|need|hiring)\s+(?:a |an |experienced |contract |freelance ){0,3}(?:web |software |website |app )?developer[^.!?]{0,180}/gi,
    ],
    [
      "expansion",
      /(?:opening|launching)\s+(?:a |our )?(?:new location|new store|new service|new product)[^.!?]{0,160}/gi,
    ],
    [
      "software_request",
      /(?:looking for|seeking|need)\s+(?:a |an )?(?:website redesign|automation solution|booking system|CRM)[^.!?]{0,160}/gi,
    ],
  ] as const;
  return patterns.flatMap(([kind, regex]) =>
    [...text.matchAll(regex)]
      .slice(0, 2)
      .map((m) => ({
        kind,
        evidence: m[0],
        sourceUrl: url,
        publishedAt,
        verified:
          !!publishedAt &&
          Date.now() - new Date(publishedAt).getTime() < 90 * 86400000 &&
          new Date(publishedAt).getTime() <= Date.now(),
      })),
  );
}
export async function research(db: Database, config: Config, s: Settings, businessId: string) {
  if (s.paused) return;
  const lead = await getLead(db, businessId);
  if (!lead) return;
  if (!(await reserve(db, "audits", 1, s.dailyAudits)))
    throw new DeferredJob(Math.ceil((Date.parse(new Date(Date.now()+86400000).toISOString().slice(0,10))-Date.now())/1000)+5, "Daily audit allowance reached");
  await db.query("UPDATE businesses SET stage='Researching' WHERE id=$1 AND stage='Discovered'", [
    businessId,
  ]);
  const findings: Finding[] = [];
  const metrics: Record<string, unknown> = {};
  if (!lead.website) {
    findings.push({
      id: "unlisted-website",
      summary: "Discovery source lists no website",
      evidence:
        "Website field was empty in the discovery result; absence of any website is not verified",
      url: lead.source_url,
      verified: false,
      service: "Website development",
    });
  } else {
    try {
      const response = await crawl(lead.website);
      metrics.httpStatus = response.status;
      metrics.responseMs = response.ms;
      if (response.status >= 400)
        findings.push({
          id: "http-error",
          summary: "Sampled URL returned an HTTP error",
          evidence: `HTTP ${response.status} at audit time`,
          url: response.url,
          verified: true,
          service: "Website maintenance",
        });
      if (response.status === 200) {
        const businessHtml = cheerio.load(response.text);
        for (const el of businessHtml('script[type="application/ld+json"]').toArray()) {
          try {
            const raw = JSON.parse(businessHtml(el).text());
            const nodes = Array.isArray(raw) ? raw : (raw["@graph"] ?? [raw]);
            for (const org of nodes) {
              if (!/Organization|Business|Store|Clinic|Restaurant/.test(String(org["@type"])))
                continue;
              const rawCountry = org.address?.addressCountry?.name ?? org.address?.addressCountry;
              const country =
                typeof rawCountry === "string" && /^[A-Za-z]{2}$/.test(rawCountry)
                  ? new Intl.DisplayNames(["en"], { type: "region" }).of(rawCountry.toUpperCase())
                  : typeof rawCountry === "string"
                    ? rawCountry
                    : null;
              if (country && country.length >= 2 && country.length <= 100) {
                await db.query(
                  "UPDATE businesses SET country=$2,location_verified=true,location_source_url=$3,location_verified_at=now() WHERE id=$1 AND location_verified=false",
                  [businessId, country, response.url],
                );
              }
            }
          } catch {}
        }
        const analysis = analyzeHtml(response.text, response.url);
        findings.push(...analysis.findings);
        for (const c of analysis.contacts)
          await db.query(
            "INSERT INTO contacts(business_id,channel,address,source_url,public_business) VALUES($1,$2,$3,$4,true) ON CONFLICT DO NOTHING",
            [businessId, c.channel, c.address, response.url],
          );
        const $ = cheerio.load(response.text);
        const date =
          $('meta[property="article:published_time"]').attr("content") ??
          $("time[datetime]").first().attr("datetime");
        const publishedAt =
          date && !Number.isNaN(Date.parse(date)) ? new Date(date).toISOString() : null;
        await storeSignals(db,businessId,discoverSignals(analysis.text,response.url,publishedAt));
        for (const sig of intentSignals(analysis.text, response.url, publishedAt))
          await db.query(
            "INSERT INTO signals(business_id,kind,evidence,source_url,published_at,verified) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
            [businessId, sig.kind, sig.evidence, sig.sourceUrl, sig.publishedAt, sig.verified],
          );
        const contactPages = analysis.links.filter((l) => /contact|about/i.test(l)).slice(0, 2);
        for (const link of contactPages) {
          try {
            const p = await crawl(link);
            if (p.status === 200) {
              const a = analyzeHtml(p.text, p.url);
              for (const c of a.contacts)
                await db.query(
                  "INSERT INTO contacts(business_id,channel,address,source_url,public_business) VALUES($1,$2,$3,$4,true) ON CONFLICT DO NOTHING",
                  [businessId, c.channel, c.address, p.url],
                );
            }
          } catch {}
        }
        for (const link of analysis.links.filter((l) => !contactPages.includes(l)).slice(0, 2)) {
          try {
            const p = await crawl(link);
            if (p.status === 404 || p.status === 410)
              findings.push({
                id: `broken-${findings.length}`,
                summary: "A sampled internal link returned an error",
                evidence: `HTTP ${p.status}`,
                url: link,
                verified: true,
                service: "Website maintenance",
              });
          } catch {}
        }
      }
      if (config.integrations.PAGESPEED_API_KEY) {
        await validateUrl(lead.website);
        const psi = await apiJson(
          `https://www.googleapis.com/pagespeedonline/v5/runPagespeed?url=${encodeURIComponent(lead.website)}&strategy=mobile&category=performance&category=accessibility&key=${encodeURIComponent(config.integrations.PAGESPEED_API_KEY)}`,
        );
        metrics.pagespeed = {
          performance: psi.lighthouseResult?.categories?.performance?.score,
          accessibility: psi.lighthouseResult?.categories?.accessibility?.score,
          fetchTime: psi.lighthouseResult?.fetchTime,
        };
        if ((metrics.pagespeed as any)?.performance < 0.5)
          findings.push({
            id: "mobile-performance",
            summary: "Low mobile performance in PageSpeed lab test",
            evidence: `Performance score ${(metrics.pagespeed as any).performance * 100}/100; a lab measurement, not a customer behavior claim`,
            url: lead.website,
            verified: true,
            service: "Technical SEO",
          });
      }
    } catch {
      findings.push({
        id: "audit-unavailable",
        summary: "Website audit could not be completed",
        evidence:
          "The request failed or was blocked by access, robots or network protections. Website failure is not established.",
        url: lead.website,
        verified: false,
        service: "Website maintenance",
      });
    }
  }
  await db.query(
    "INSERT INTO audits(business_id,source_url,findings,metrics) VALUES($1,$2,$3,$4)",
    [
      businessId,
      lead.website ?? lead.source_url,
      JSON.stringify(findings),
      JSON.stringify(metrics),
    ],
  );
  await activity(db, "audit", "Evidence-based audit stored", businessId, {
    findings: findings.length,
  });
  await enqueue(db, "qualify", { businessId }, `qualify:${businessId}`);
}
