import type { Config } from "./config.js";
import { activity, profile, settings, type Database } from "./db.js";
import { enqueue } from "./queue.js";
import { discover } from "./discovery.js";
import { discoverEvidence } from "./evidence.js";
import { research } from "./research.js";
import { qualify, analyzeOpportunity } from "./intelligence.js";
import { compose, deliver, deleteLead, dueFollowups, providerHealth } from "./outreach.js";
import { conversation, pollGmail, processEvent } from "./inbox.js";
import { notify, flushNotifications } from "./notifications.js";
import { analytics } from "./analytics.js";
import { finderDiscovery, validateContact } from "./email-finder.js";
import { generateProposal } from "./proposals.js";
import { pricingProfiles, storeValuation } from "./pricing.js";
import { getLead } from "./leads.js";
import { verifyPlaceLocation } from "./locations.js";
import { discoverContacts, directoryDiscovery } from "./contact-pipeline.js";
import { monitorWorkers } from "./worker-health.js";
import { telegramCommand, syncTelegramCommands, telegramSyncKey } from "./telegram-agent.js";
import { senderApproval, replyMonitoring } from "./email-identity.js";

export function handlers(db: Database, c: Config): Record<string, (payload: any) => Promise<void>> {
  return {
    discover: async () => discover(db, c, await settings(db)),
    evidence: async (p: any) => discoverEvidence(db,c,p.businessId,p.sourceUrl),
    finder: async (p: any) => finderDiscovery(db, c, await settings(db), p.keyword, p.target),
    "find-email": async (p: any) => discoverContacts(db, c, await settings(db), p.businessId),
    "directory-discovery": async (p: any) => directoryDiscovery(db, c, await settings(db), p),
    "validate-email": async (p: any) => validateContact(db, c, p.contactId),
    "verify-location": async (p: any) =>
      verifyPlaceLocation(db, c, await settings(db), p.businessId),
    proposal: async (p: any) => generateProposal(db, c, await settings(db), p.businessId),
    "revalue-profile": async (p: any) => {
      const rows = (
        await db.query("SELECT id FROM businesses ORDER BY id LIMIT 100 OFFSET $1", [p.offset ?? 0])
      ).rows;
      const prices = await pricingProfiles(db);
      for (const row of rows) {
        const lead = await getLead(db, row.id);
        if (lead)
          await storeValuation(
            db,
            lead,
            prices,
            lead.project_requirements?.serviceId || lead.opportunity?.service,
          );
      }
      if (rows.length === 100)
        await enqueue(
          db,
          "revalue-profile",
          { offset: (p.offset ?? 0) + 100, revision: p.revision },
          `revalue:${p.revision}:${(p.offset ?? 0) + 100}`,
        );
      await activity(db, "pricing", "Regional estimates refreshed", null, { count: rows.length });
    },
    research: async (p: any) => research(db, c, await settings(db), p.businessId),
    qualify: async (p: any) => qualify(db, c, await settings(db), p.businessId),
    "analyze-opportunity": async (p: any) => analyzeOpportunity(db, c, await settings(db), p.businessId, p.revision),
    compose: async (p: any) => compose(db, c, await settings(db), p.businessId),
    send: async (p: any) => deliver(db, c, p.messageId),
    followups: async () => dueFollowups(db, c, await settings(db)),
    conversation: async (p: any) => conversation(db, c, await settings(db), p.messageId),
    event: async (p: any) => processEvent(db, c, await settings(db), p.eventId),
    gmail: async () => pollGmail(db, c),
    notify: async (p: any) => {
      await notify(db, c, p);
      await flushNotifications(db, c);
    },
    notifications: async () => flushNotifications(db, c),
    "telegram-sync": async () => syncTelegramCommands(db, c),
    "telegram-command": async (p: any) => telegramCommand(db, c, p),
    report: async () => {
      const a = await analytics(db);
      await notify(db, c, {
        type: "daily_report",
        text: `Daily client-agent report\nDiscovered today: ${a.today}\nQualified: ${a.qualified}\nSent (lifetime): ${a.sent}\nReplies (lifetime): ${a.replies}\nInterested: ${a.interested}\nMeetings: ${a.meetings}\nEstimated pipeline by currency/profile: ${a.regionalPipeline.map((x: any) => `${x.currency} ${x.minimum}–${x.maximum} (${x.pricing_profile})`).join("; ") || "none"}\nRecorded revenue: ${a.revenue.map((r: any) => `${r.currency} ${r.amount}`).join(", ") || "none"}\nEstimated API + AI spend (lifetime): $${a.cost.toFixed(3)}\nUncertain provider submissions: ${a.uncertain}`,
      });
      await flushNotifications(db, c);
    },
    retention: async () => {
      const s = await settings(db);
      const expired = (
        await db.query(
          "SELECT id FROM businesses WHERE source_expires_at<now() OR (updated_at<now()-($1::integer*interval '1 day') AND stage NOT IN ('Won','Negotiating','Proposal sent','Meeting scheduled'))",
          [s.retentionDays],
        )
      ).rows;
      for (const x of expired) await deleteLead(db, c, x.id);
      await db.query("DELETE FROM sessions WHERE expires_at<now()");
      await db.query("DELETE FROM operator_challenges WHERE expires_at<now()");
      await db.query(
        "DELETE FROM notification_deliveries WHERE created_at<now()-interval '30 days'",
      );
      await db.query("DELETE FROM cache WHERE expires_at<now()");
      await db.query(
        "DELETE FROM ai_windows WHERE key NOT LIKE '%' || to_char(CURRENT_DATE,'YYYY-MM-DD') AND key NOT LIKE '%' || floor(extract(epoch FROM now())/60)::text",
      );
      await db.query("DELETE FROM provider_events WHERE created_at<now()-interval '90 days'");
      await db.query("DELETE FROM activity WHERE created_at<now()-($1::integer*interval '1 day')", [
        s.retentionDays,
      ]);
      await db.query(
        "DELETE FROM jobs WHERE state='done' AND finished_at<now()-interval '30 days'",
      );
      await activity(db, "supervisor", "Retention maintenance completed", null, {
        deleted: expired.length,
      });
    },
  };
}
export async function tick(db: Database, c: Config) {
  await db.transaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock(9012028)");
    const s = await settings(tx);
    const now = Date.now();
    const minute = Math.floor(now / 60000);
    const day = new Date(now).toISOString().slice(0, 10);
    await enqueue(tx, "notifications", {}, `notifications:${minute}`);
    if (
      c.integrations.TELEGRAM_BOT_TOKEN &&
      c.integrations.TELEGRAM_CHAT_ID &&
      c.integrations.TELEGRAM_USER_IDS
    ) {
      const signature = telegramSyncKey(c);
      const old = (await tx.query("SELECT value FROM cursors WHERE key='telegram-command-menu'"))
        .rows[0]?.value;
      if (old?.signature !== signature || !(Date.parse(old?.at) > now - 3600000))
        await enqueue(tx, "telegram-sync", {}, `telegram-sync:${signature}:${Math.floor(now / 3600000)}`);
    }
    for (const [location, zone] of Object.entries(s.timezones))
      await tx.query(
        "UPDATE businesses SET timezone=$2 WHERE timezone IS NULL AND (city||', '||country=$1 OR country=$1)",
        [location, zone],
      );
    await enqueue(tx, "retention", {}, `retention:${day}`);
    await enqueue(tx, "report", {}, `report:${day}`, new Date(`${day}T18:00:00Z`));
    if (c.integrations.GMAIL_REFRESH_TOKEN) await enqueue(tx, "gmail", {}, `gmail:${minute}`);
    if (!s.paused && !s.operation.emergencyStop) {
      for (const b of (
        await tx.query(
          "SELECT id FROM businesses WHERE location_verified=false AND source='google-places' LIMIT 5",
        )
      ).rows)
        await enqueue(
          tx,
          "verify-location",
          { businessId: b.id },
          `verify-location:${b.id}:${day}`,
        );
      if (!s.finder.paused && s.finder.scheduled)
        await enqueue(
          tx,
          "finder",
          {},
          `finder-schedule:${Math.floor(now / (s.discoveryIntervalMinutes * 60000))}`,
        );
      for (const contact of (
        await tx.query(
          "SELECT id FROM contacts WHERE channel='email' AND (validated_at IS NULL OR validated_at<now()-interval '1 day') LIMIT 100",
        )
      ).rows)
        await enqueue(
          tx,
          "validate-email",
          { contactId: contact.id },
          `validate:${contact.id}:${day}`,
        );
      await enqueue(
        tx,
        "discover",
        {},
        `discover:${Math.floor(now / (s.discoveryIntervalMinutes * 60000))}`,
      );
      await enqueue(tx, "followups", {}, `followups:${minute}`);
      for (const b of (
        await tx.query(
          "SELECT b.id FROM businesses b WHERE NOT EXISTS(SELECT 1 FROM audits WHERE business_id=b.id) AND stage IN ('Discovered','Researching') AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.kind='research' AND j.state IN ('pending','running') AND j.payload->>'businessId'=b.id::text) ORDER BY discovered_at LIMIT 50",
        )
      ).rows)
        await enqueue(
          tx,
          "research",
          { businessId: b.id },
          `research-retry:${b.id}:${Math.floor(now / 3600000)}`,
        );
      {
        const ready = (
          await tx.query(
            "SELECT id FROM messages WHERE direction='outbound' AND status='queued' LIMIT 100",
          )
        ).rows;
        for (const m of ready)
          await enqueue(
            tx,
            "send",
            { messageId: m.id },
            `send-recheck:${m.id}:${Math.floor(now / 900000)}`,
          );
        for (const b of (
          await tx.query(
            "SELECT id FROM businesses WHERE score>=$1 AND stage='Qualified' AND NOT takeover LIMIT 50",
            [s.minScore],
          )
        ).rows)
          await enqueue(
            tx,
            "compose",
            { businessId: b.id },
            `compose-recheck:${b.id}:${Math.floor(now / 3600000)}`,
          );
      }
    }
  });
  await monitorWorkers(db, c);
  await providerHealth(db, c, await settings(db));
}
export async function activationCheck(db: Database, c: Config) {
  const p = await profile(db);
  const s = await settings(db);
  const errors = [];
  if (!p.name || !p.businessName || !p.bio || !p.postalAddress || !p.skills.length)
    errors.push("Complete developer identity, biography, postal address and skills");
  if (c.OUTBOUND_ENABLED !== "true" || c.DRY_RUN === "true")
    errors.push("Live outbound is disabled; use the explicit live operation control");
  if (!Object.values(s.countryPolicies).some((x) => x.enabled && x.reviewNote.length >= 10))
    errors.push("Review and enable at least one country policy");
  if (!senderApproval(c, s) || !(await replyMonitoring(db, c, s)).ready)
    errors.push("Confirm sending-domain authentication and a monitored reply mailbox");
  return errors;
}
