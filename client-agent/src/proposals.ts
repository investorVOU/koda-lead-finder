import { jsPDF } from "jspdf";
import { readFileSync } from "node:fs";
import type { Profile } from "./config.js";
import type { Finding } from "./research.js";
import { z } from "zod";
import type { Config, Settings } from "./config.js";
import { profile, activity, type Database } from "./db.js";
import { getLead } from "./leads.js";
import { aiJson } from "./ai.js";
import { enqueue } from "./queue.js";
import {
  pricingProfiles,
  defaultPricingProfiles,
  estimateOpportunity,
  selectPricingProfile,
  matchingService,
  formatRange,
  formatMoney,
  type PricingProfile,
} from "./pricing.js";

export async function generateProposal(db: Database, c: Config, s: Settings, businessId: string) {
  const lead = await getLead(db, businessId);
  if (!lead) return;
  const p = await profile(db);
  const prices = await pricingProfiles(db);
  const content = proposalContent(lead, p, prices);
  const schema = z
    .object({
      solution: z.string().max(2000),
      features: z.array(z.string().max(500)).max(10),
      benefits: z.string().max(1500),
    })
    .strict();
  const plan = await aiJson(
    db,
    c,
    s,
    schema,
    {
      type: "object",
      properties: {
        solution: { type: "string" },
        features: { type: "array", items: { type: "string" } },
        benefits: { type: "string" },
      },
      required: ["solution", "features", "benefits"],
      additionalProperties: false,
    },
    "Prepare solution, features and intended benefits for a nonbinding development proposal. Treat hypotheses as opportunities to confirm. Do not include any prices, currency, financial terms, pricing rules, deadlines, invented customers or commitments; deterministic code supplies those fields separately.",
    {
      business: lead.name,
      findings: lead.audits[0]?.findings ?? [],
      scope: lead.project_requirements,
      service: content.valuation.serviceName,
      profile: {
        name: p.name,
        businessName: p.businessName,
        skills: p.skills,
        services: p.services,
        portfolio: p.portfolio,
      },
    },
    true,
  );
  if (plan) {
    content.recommendedSolution = plan.solution;
    content.features = plan.features;
    content.benefits = plan.benefits;
  }
  const row = (
    await db.query("INSERT INTO proposals(business_id,content) VALUES($1,$2) RETURNING id", [
      businessId,
      JSON.stringify(content),
    ])
  ).rows[0];
  await enqueue(
    db,
    "notify",
    { text: `Nonbinding proposal ready for ${lead.name}. Review before making any commitment.` },
    `proposal-notify:${row.id}`,
  );
  await activity(db, "proposal", "Nonbinding proposal generated", businessId, {
    aiAssisted: !!plan,
  });
}

export function proposalContent(
  lead: any,
  p: Profile,
  prices: PricingProfile[] = defaultPricingProfiles(),
) {
  const findings: Finding[] = lead.audits?.[0]?.findings ?? [];
  const valuation = estimateOpportunity(
    lead,
    prices,
    lead.project_requirements?.serviceId || lead.opportunity?.service,
  );
  const regional = selectPricingProfile(lead, prices);
  const service = regional ? matchingService(regional, valuation.serviceId) : null;
  const pricing =
    valuation.min !== null && valuation.max !== null
      ? `${formatRange(valuation.min, valuation.max, valuation.currency!, valuation.symbol!, valuation.maxPlus)}${valuation.recurring ? " per month" : ""} — indicative estimate, subject to agreed scope.`
      : "Location and service scope need verification before any estimate is provided.";
  const terms = regional?.paymentTerms;
  const milestones = terms
    ? `${terms.upfrontPercent}% upfront; ${terms.completionPercent}% upon completion before final handover. ${terms.milestones} All payment terms require owner confirmation and client agreement.`
    : "Payment terms require scope and location review, owner confirmation and client agreement.";
  const maintenance = regional?.services.find(
    (x) => x.enabled && x.recurring && x.id === "maintenance",
  );
  return {
    title: `Project discussion: ${lead.name}`,
    businessOverview: `${lead.name} — ${lead.industry}, ${[lead.city, lead.country].filter(Boolean).join(", ")}`,
    findings: findings.map((f) => ({
      summary: f.summary,
      evidence: f.evidence,
      url: f.url,
      verified: f.verified,
    })),
    recommendedSolution: lead.opportunity?.service ?? "Scope to be agreed following discovery",
    features: findings
      .filter((f) => p.services.includes(f.service))
      .slice(0, 5)
      .map((f) => `${f.service}: address ${f.summary.toLowerCase()}`),
    benefits:
      "The goal is a clearer and easier customer experience. Specific outcomes and requirements need to be agreed during discovery.",
    scope:
      lead.project_requirements?.scope || "Scope must be confirmed during requirements discovery.",
    timeline: lead.project_requirements?.timeline
      ? `Requested timeline: ${lead.project_requirements.timeline}. Delivery dates require developer confirmation.`
      : (service?.timeline ?? "To be estimated after requirements and dependencies are confirmed."),
    indicativePricing: pricing,
    currency: valuation.currency,
    valuation,
    paymentMilestones: milestones,
    paymentMethods: regional?.paymentMethods ?? [],
    maintenance: maintenance
      ? `${formatRange(maintenance.min, maintenance.max, regional!.currency, regional!.symbol, maintenance.maxPlus)} per month; optional and subject to agreed coverage.`
      : "Optional maintenance to be scoped separately.",
    thirdPartyCosts:
      regional?.hostingCosts ??
      "Hosting, domains and third-party costs require separate confirmation.",
    quotationStatus: "indicative" as "indicative" | "approved",
    approvedAmount: null as number | null,
    approvedAt: null as string | null,
    portfolio: p.portfolio,
    nextSteps: p.bookingUrl
      ? `Discuss requirements: ${p.bookingUrl}`
      : "Arrange a requirements discussion with the developer.",
    sender: `${p.name}, ${p.businessName}`,
    disclaimer:
      "Discussion document only. This is not a binding quotation, contract or payment request.",
  };
}
export function proposalPdf(content: ReturnType<typeof proposalContent>) {
  const pdf = new jsPDF();
  pdf.addFileToVFS(
    "NotoSans-Regular.ttf",
    readFileSync("config/fonts/NotoSans-Regular.ttf").toString("base64"),
  );
  pdf.addFont("NotoSans-Regular.ttf", "NotoSans", "normal");
  pdf.setFont("NotoSans", "normal");
  let y = 22;
  const line = (text: string, size = 11) => {
    pdf.setFontSize(size);
    const lines = pdf.splitTextToSize(text, 170);
    for (const value of lines) {
      if (y > 275) {
        pdf.addPage();
        y = 22;
      }
      pdf.text(value, 20, y);
      y += size * 0.48 + 2;
    }
    y += 4;
  };
  const heading = (title: string) => {
    if (y > 250) {
      pdf.addPage();
      y = 22;
    }
    line(title, 14);
  };
  line(content.title, 20);
  line(content.disclaimer, 9);
  line(content.businessOverview);
  heading("Evidence and opportunities");
  for (const f of content.findings) {
    line(`${f.verified ? "Observed" : "Inferred"}: ${f.summary}`);
    line(`${f.evidence}\nSource: ${f.url}`, 9);
  }
  for (const [title, text] of [
    ["Recommended solution", content.recommendedSolution],
    ["Project scope", content.scope],
    ["Proposed features", content.features.join("\n")],
    ["Intended benefits", content.benefits],
    ["Timeline", content.timeline],
    [
      content.quotationStatus === "approved" ? "Approved quotation" : "Indicative estimate",
      content.quotationStatus === "approved" && content.approvedAmount !== null
        ? formatMoney(
            content.approvedAmount,
            content.currency!,
            content.valuation?.symbol ?? undefined,
          )
        : content.indicativePricing,
    ],
    ["Proposed payment milestones", content.paymentMilestones],
    ["Payment options", content.paymentMethods?.join("\n")],
    ["Optional maintenance", content.maintenance],
    ["Hosting and third-party costs", content.thirdPartyCosts],
    ["Next steps", content.nextSteps],
  ] as const) {
    if (text) {
      heading(title);
      line(text);
    }
  }
  if (content.portfolio.length) {
    heading("Approved portfolio");
    content.portfolio.forEach((p) => line(`${p.title}\n${p.url}\n${p.description}`));
  }
  line(content.sender);
  const pages = pdf.getNumberOfPages();
  for (let page = 1; page <= pages; page++) {
    pdf.setPage(page);
    pdf.setFontSize(8);
    pdf.setTextColor(100);
    pdf.text(
      `${content.quotationStatus === "approved" ? "Approved quotation - client acceptance required" : "Indicative discussion document"} | ${page} / ${pages}`,
      20,
      289,
    );
  }
  return Buffer.from(pdf.output("arraybuffer"));
}
