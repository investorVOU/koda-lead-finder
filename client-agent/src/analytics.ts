import type { Db } from "./db.js";

export async function analytics(db: Db) {
  const leads = (
    await db.query(`SELECT count(*)::int total,count(*) FILTER(WHERE discovered_at>=CURRENT_DATE)::int today,
    count(*) FILTER(WHERE score>=70)::int qualified,count(*) FILTER(WHERE score>=85)::int priority,
    count(*) FILTER(WHERE stage='Interested')::int interested,count(*) FILTER(WHERE stage='Won')::int won FROM businesses`)
  ).rows[0];
  const messages = (
    await db.query(`SELECT count(*) FILTER(WHERE direction='outbound' AND status='sent')::int sent,
    count(*) FILTER(WHERE direction='inbound')::int replies,
    count(*) FILTER(WHERE classification IN ('interested','pricing','meeting'))::int positive,
    count(*) FILTER(WHERE status='uncertain')::int uncertain FROM messages`)
  ).rows[0];
  const totals = (
    await db.query(`SELECT (SELECT count(*) FROM proposals)::int proposals,(SELECT count(*) FROM meetings)::int meetings,
    (SELECT count(*) FROM clients)::int clients,(SELECT count(DISTINCT provider_id) FROM provider_events WHERE kind IN ('email.delivered','delivered','read'))::int delivered,
    (SELECT COALESCE(sum(cost),0) FROM usage)::float cost`)
  ).rows[0];
  const revenue = (
    await db.query("SELECT currency,sum(amount)::float amount FROM revenue GROUP BY currency")
  ).rows;
  const costs = (
    await db.query(
      "SELECT kind,provider,sum(cost)::float cost,sum(input_tokens)::int input_tokens,sum(output_tokens)::int output_tokens FROM usage GROUP BY kind,provider",
    )
  ).rows;
  const bySource = (
    await db.query(`SELECT b.source,count(DISTINCT b.id)::int businesses,count(DISTINCT b.id) FILTER(WHERE score>=70)::int qualified,
    count(DISTINCT b.id) FILTER(WHERE stage='Won')::int won,count(DISTINCT m.id) FILTER(WHERE m.direction='outbound' AND m.status='sent')::int sent,
    count(DISTINCT m.id) FILTER(WHERE m.classification IN ('interested','pricing','meeting'))::int positive FROM businesses b LEFT JOIN messages m ON m.business_id=b.id GROUP BY b.source`)
  ).rows;
  const segments = (
    await db.query(`SELECT country,industry,opportunity->>'service' service,count(*)::int businesses,count(*) FILTER(WHERE stage='Won')::int won,
    count(*) FILTER(WHERE score>=70)::int qualified FROM businesses GROUP BY country,industry,opportunity->>'service' ORDER BY businesses DESC LIMIT 100`)
  ).rows;
  const health = (
    await db.query("SELECT *,((status='running' OR status='legacy') AND heartbeat>now()-interval '90 seconds') AS healthy FROM worker_health")
  ).rows;
  const spend = (await db.query("SELECT kind,amount::float FROM budgets WHERE day=CURRENT_DATE"))
    .rows;
  const regionalPipeline = (
    await db.query(`SELECT estimate_currency AS currency,pricing_profile_id AS pricing_profile,CASE WHEN estimate_recurring THEN 'Monthly' ELSE 'Project' END AS billing_period,
    CASE WHEN location_verified AND lower(country) IN ('nigeria','ng','nga') THEN 'Nigeria' WHEN location_verified THEN 'International' ELSE 'Unknown' END AS region,
    count(*)::int opportunities,COALESCE(sum(estimated_min),0)::float minimum,COALESCE(sum(estimated_max),0)::float maximum,
    avg((estimated_min+estimated_max)/2)::float average_project_value
    FROM businesses WHERE estimated_min IS NOT NULL AND estimated_max IS NOT NULL AND estimate_currency IS NOT NULL AND stage NOT IN ('Won','Lost','Suppressed') GROUP BY estimate_currency,pricing_profile_id,region,billing_period`)
  ).rows;
  const byCountry = (
    await db.query(`SELECT country,count(*)::int discovered,count(*) FILTER(WHERE stage='Won')::int won,
    count(*) FILTER(WHERE stage='Won')::float/NULLIF(count(*),0) AS conversion_rate FROM businesses GROUP BY country`)
  ).rows;
  const revenueByService = (
    await db.query(
      "SELECT currency,COALESCE(service_id,'Unassigned') AS service,sum(amount)::float amount,count(*)::int payments FROM revenue GROUP BY currency,service_id",
    )
  ).rows;
  const regionalDiscovery = (
    await db.query(
      `SELECT CASE WHEN location_verified AND lower(country) IN ('nigeria','ng','nga') THEN 'Nigeria' WHEN location_verified THEN 'International' ELSE 'Unknown' END AS region,discovery_strategy_id AS strategy,source,count(*)::int discovered,count(*) FILTER(WHERE score>=70)::int qualified FROM businesses GROUP BY region,discovery_strategy_id,source`,
    )
  ).rows;
  const aiUsage = (
    await db.query(
      "SELECT model,count(*)::int requests,sum(input_tokens)::int input_tokens,sum(output_tokens)::int output_tokens,sum(cost)::float cost FROM usage WHERE provider='groq' GROUP BY model",
    )
  ).rows;
  return {
    communication:(await db.query("SELECT channel,COALESCE(mode,'autonomous') AS mode,status,count(*)::int AS count FROM messages GROUP BY channel,mode,status")).rows,
    evidenceDiscovery:(await db.query("SELECT evidence_type,review_status,count(*)::int AS count FROM signals GROUP BY evidence_type,review_status")).rows,
    ...leads,
    ...messages,
    ...totals,
    revenue,
    costs,
    bySource,
    segments,
    health,
    spend,
    regionalPipeline,
    byCountry,
    revenueByService,
    regionalDiscovery,
    aiUsage,
    costPerQualified: leads.qualified ? totals.cost / leads.qualified : null,
    costPerInterested: leads.interested ? totals.cost / leads.interested : null,
    costPerClient: totals.clients ? totals.cost / totals.clients : null,
    recommendations: bySource
      .filter((x) => x.businesses >= 10 && x.qualified === 0)
      .map(
        (x) =>
          `Review source ${x.source}: no qualified leads among ${x.businesses} observed businesses.`,
      ),
  };
}
