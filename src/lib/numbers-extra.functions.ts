/**
 * Extended server functions for the Numbers page features:
 *   Outbound SMS, auto-renew toggle, renewal, call forwarding,
 *   SMS templates, analytics, number labels, SMSPool ops, search, CSV export.
 */

import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { NUMBER_COUNTRIES } from "@/lib/numbers";
import { applyMarkup } from "@/lib/numbers.functions";
import { getSMSPoolRentals, purchaseSMSPoolRental, smsPoolKey } from "@/lib/services/phone-numbers";

// ── Outbound SMS (Telnyx only) ────────────────────────────────────────────────

export const sendOutboundSMS = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      numberId: z.string().uuid(),
      to:       z.string().min(7),
      body:     z.string().min(1).max(1600),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: num } = await supabaseAdmin
      .from("virtual_numbers")
      .select("phone_number, provider, status")
      .eq("id", data.numberId)
      .eq("user_id", userId)
      .single();

    if (!num || num.status !== "active")
      return { error: true, message: "Number not found or not active" } as const;
    if (num.provider !== "telnyx")
      return { error: true, message: "Outbound SMS is only available on Telnyx rental numbers" } as const;

    try {
      const { sendTelnyxSMS } = await import("@/lib/services/phone-numbers");
      const msgId = await sendTelnyxSMS(num.phone_number, data.to, data.body);

      await supabaseAdmin.from("sms_messages").insert({
        number_id:    data.numberId,
        user_id:      userId,
        provider:     "telnyx",
        provider_sid: msgId,
        twilio_sid:   null,
        direction:    "outbound",
        from_number:  num.phone_number,
        to_number:    data.to,
        body:         data.body,
        status:       "sent",
      });

      return { success: true, messageId: msgId } as const;
    } catch (e: unknown) {
      return { error: true, message: e instanceof Error ? e.message : "Send failed" } as const;
    }
  });

// ── Toggle auto-renew ─────────────────────────────────────────────────────────

export const toggleAutoRenew = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      numberId:   z.string().uuid(),
      autoRenew:  z.boolean(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { error } = await supabaseAdmin
      .from("virtual_numbers")
      .update({ auto_renew: data.autoRenew })
      .eq("id", data.numberId)
      .eq("user_id", userId);
    if (error) return { error: true, message: error.message } as const;
    return { success: true, autoRenew: data.autoRenew } as const;
  });

// ── Extend number by 1 month (wallet debit + Telnyx renewal) ─────────────────

export const extendNumber = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: num } = await supabaseAdmin
      .from("virtual_numbers")
      .select("phone_number, provider, provider_sid, twilio_sid, monthly_ngn, monthly_usd, country_code, expires_at")
      .eq("id", data.numberId)
      .eq("user_id", userId)
      .single();

    if (!num) return { error: true, message: "Number not found" } as const;
    if (num.provider !== "telnyx") return { error: true, message: "Only Telnyx numbers can be manually extended" } as const;

    const { debitWallet } = await import("@/lib/wallet.server");
    const ok = await debitWallet({
      userId,
      amountNgn: num.monthly_ngn,
      phoneNumber: num.phone_number,
    });
    if (!ok) return { error: true, message: "Insufficient wallet balance" } as const;

    const currentExpiry = num.expires_at ? new Date(num.expires_at) : new Date();
    const newExpiry = new Date(Math.max(currentExpiry.getTime(), Date.now()) + 31 * 24 * 60 * 60 * 1000);

    await supabaseAdmin
      .from("virtual_numbers")
      .update({ expires_at: newExpiry.toISOString(), status: "active" })
      .eq("id", data.numberId)
      .eq("user_id", userId);

    return { success: true, expiresAt: newExpiry.toISOString() } as const;
  });

// ── Configure call forwarding ─────────────────────────────────────────────────

// E.164 phone format: +<country_code><number>, e.g. +14155552671
const e164Regex = /^\+[1-9]\d{6,14}$/;

export const setCallForward = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      numberId:  z.string().uuid(),
      // Strict E.164 validation prevents premium-rate / SIP URI abuse
      forwardTo: z.string().regex(e164Regex, "Must be a valid E.164 phone number (e.g. +14155552671)").nullable(),
      enabled:   z.boolean(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: num } = await supabaseAdmin
      .from("virtual_numbers")
      .select("provider_sid, provider")
      .eq("id", data.numberId)
      .eq("user_id", userId)
      .single();

    if (!num) return { error: true, message: "Number not found" } as const;

    // Update DB first
    await supabaseAdmin
      .from("virtual_numbers")
      .update({
        call_forward_to:      data.forwardTo,
        call_forward_enabled: data.enabled && !!data.forwardTo,
      })
      .eq("id", data.numberId)
      .eq("user_id", userId);

    // Tell Telnyx (best-effort — may fail if number not in Call Control mode)
    if (num.provider === "telnyx" && num.provider_sid) {
      try {
        const { configureTelnyxCallForward } = await import("@/lib/services/phone-numbers");
        await configureTelnyxCallForward(num.provider_sid, data.enabled ? data.forwardTo : null);
      } catch (e) {
        console.warn("[callForward] Telnyx config error (non-fatal):", e);
      }
    }

    return { success: true } as const;
  });

// ── Update number label ───────────────────────────────────────────────────────

export const updateNumberLabel = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      numberId: z.string().uuid(),
      label:    z.string().max(50).nullable(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { error } = await supabaseAdmin
      .from("virtual_numbers")
      .update({ label: data.label })
      .eq("id", data.numberId)
      .eq("user_id", userId);
    if (error) return { error: true, message: error.message } as const;
    return { success: true } as const;
  });

// ── SMS Templates ─────────────────────────────────────────────────────────────

export const getTemplates = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    const { data, error } = await supabaseAdmin
      .from("sms_templates")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    if (error) return { error: true, message: error.message, templates: [] } as const;
    return { templates: data ?? [] } as const;
  });

export const createTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      name: z.string().min(1).max(50),
      body: z.string().min(1).max(1600),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;
    const { data: tpl, error } = await supabaseAdmin
      .from("sms_templates")
      .insert({ user_id: userId, name: data.name, body: data.body })
      .select("*")
      .single();
    if (error) return { error: true, message: error.message } as const;
    return { success: true, template: tpl } as const;
  });

export const deleteTemplate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ templateId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await supabaseAdmin
      .from("sms_templates")
      .delete()
      .eq("id", data.templateId)
      .eq("user_id", userId);
    return { success: true } as const;
  });

// ── Number analytics ──────────────────────────────────────────────────────────

export const getNumberAnalytics = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: messages, error } = await supabaseAdmin
      .from("sms_messages")
      .select("from_number, received_at, direction")
      .eq("number_id", data.numberId)
      .eq("user_id", userId)
      .order("received_at", { ascending: false });

    if (error) return { error: true, message: error.message } as const;

    const msgs = messages ?? [];
    const inbound  = msgs.filter((m) => m.direction !== "outbound");
    const outbound = msgs.filter((m) => m.direction === "outbound");

    // Sender frequency
    const freq: Record<string, number> = {};
    for (const m of inbound) freq[m.from_number] = (freq[m.from_number] ?? 0) + 1;
    const topSenders = Object.entries(freq)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([number, count]) => ({ number, count }));

    // 30-day count
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const last30        = inbound.filter((m) => m.received_at >= thirtyDaysAgo).length;

    return {
      totalInbound:  inbound.length,
      totalOutbound: outbound.length,
      last30Days:    last30,
      lastActivity:  inbound[0]?.received_at ?? null,
      topSenders,
    } as const;
  });

// ── Mark messages as read ─────────────────────────────────────────────────────

export const markMessagesRead = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;
    await supabaseAdmin
      .from("sms_messages")
      .update({ is_read: true })
      .eq("number_id", data.numberId)
      .eq("user_id", userId)
      .eq("is_read", false);
    return { success: true } as const;
  });

// ── Search messages ───────────────────────────────────────────────────────────

export const searchMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z.object({
      query:    z.string().min(1).max(200),
      numberId: z.string().uuid().optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    let q = supabaseAdmin
      .from("sms_messages")
      .select("*, virtual_numbers(phone_number, country_code)")
      .eq("user_id", userId)
      .ilike("body", `%${data.query}%`)
      .order("received_at", { ascending: false })
      .limit(100);

    if (data.numberId) q = q.eq("number_id", data.numberId);

    const { data: msgs, error } = await q;
    if (error) return { error: true, message: error.message, messages: [] } as const;
    return { messages: msgs ?? [] } as const;
  });

// ── Export all messages for a number as CSV data ──────────────────────────────

export const exportMessages = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    let q = supabaseAdmin
      .from("sms_messages")
      .select("received_at, direction, from_number, to_number, body, status, provider")
      .eq("user_id", userId)
      .order("received_at", { ascending: false })
      .limit(5000);

    if (data.numberId) q = q.eq("number_id", data.numberId);

    const { data: msgs, error } = await q;
    if (error) return { error: true, message: error.message, csv: "" } as const;

    const rows = msgs ?? [];
    const header = "Date,Direction,From,To,Body,Status,Provider\n";
    const body = rows
      .map((m) =>
        [
          new Date(m.received_at).toISOString(),
          m.direction,
          m.from_number,
          m.to_number,
          `"${(m.body ?? "").replace(/"/g, '""')}"`,
          m.status,
          m.provider,
        ].join(","),
      )
      .join("\n");

    return { csv: header + body } as const;
  });

// ── SMSPool: List active temp orders ─────────────────────────────────────────

export const listSMSPoolOrders = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { userId } = context;
    // Pull active SMSPool numbers from our own DB (not SMSPool API — more reliable)
    const { data, error } = await supabaseAdmin
      .from("virtual_numbers")
      .select("id, phone_number, country_code, provider_sid, twilio_sid, status, expires_at, created_at")
      .eq("user_id", userId)
      .eq("provider", "smspool")
      .neq("status", "released")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) return { error: true, message: error.message, orders: [] } as const;
    return { orders: data ?? [] } as const;
  });

// ── SMSPool: Cancel temp order + refund wallet ────────────────────────────────

export const cancelSMSPoolTempOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: num } = await supabaseAdmin
      .from("virtual_numbers")
      .select("id, provider_sid, twilio_sid, monthly_ngn, status")
      .eq("id", data.numberId)
      .eq("user_id", userId)
      .eq("provider", "smspool")
      .single();

    if (!num) return { error: true, message: "Order not found" } as const;
    if (num.status === "expired" || num.status === "released")
      return { error: true, message: "Order is already closed" } as const;

    const orderId = num.provider_sid ?? num.twilio_sid;

    // Try to cancel on SMSPool (best-effort — may already be expired)
    if (orderId && !orderId.startsWith("smspool_pending_")) {
      try {
        const { cancelSMSPoolOrder } = await import("@/lib/services/phone-numbers");
        await cancelSMSPoolOrder(orderId);
      } catch { /* SMSPool may reject if already expired — still mark released */ }
    }

    // Refund the actual amount debited. If the row has no recorded amount, do not invent a static price.
    const refundNgn = Number(num.monthly_ngn ?? 0);
    if (refundNgn > 0) {
      const { creditWallet } = await import("@/lib/wallet.server");
      await creditWallet({
        userId,
        amountNgn:   refundNgn,
        type:        "refund",
        description: "Refund: cancelled SMSPool order",
      });
    }

    await supabaseAdmin
      .from("virtual_numbers")
      .update({ status: "released" })
      .eq("id", data.numberId)
      .eq("user_id", userId);

    return { success: true } as const;
  });

// ── SMSPool: Resend SMS request ───────────────────────────────────────────────

export const resendSMSPoolOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => z.object({ numberId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const { data: num } = await supabaseAdmin
      .from("virtual_numbers")
      .select("provider_sid, twilio_sid")
      .eq("id", data.numberId)
      .eq("user_id", userId)
      .eq("provider", "smspool")
      .single();

    if (!num) return { error: true, message: "Order not found" } as const;

    const orderId = num.provider_sid ?? num.twilio_sid;
    if (!orderId || orderId.startsWith("smspool_pending_"))
      return { error: true, message: "No active order ID" } as const;

    try {
      const { resendSMSPoolSMS } = await import("@/lib/services/phone-numbers");
      await resendSMSPoolSMS(orderId);
      return { success: true } as const;
    } catch (e: unknown) {
      return { error: true, message: e instanceof Error ? e.message : "Resend failed" } as const;
    }
  });

// SMSPool: Rental numbers (multi-day)

const smsPoolRentalSchema = z.object({
  rentalId: z.string().min(1),
  country: z.string().min(1).max(50),
  service: z.string().min(1).max(50).default("any"),
  days: z.number().int().min(1).max(30),
});

type SMSPoolRentalApiItem = {
  ID?: number | string;
  name?: string;
  tag?: string;
  region?: string;
  pricing?: Record<string, number | string>;
  priority?: number;
  pool?: number;
  single_service?: string | null;
  single_service_extend?: string | null;
  is_refundable?: number;
  refund_within?: number;
  refund_min_days?: number;
};

type SMSPoolRentalListResponse = {
  success?: number;
  message?: string;
  data?: SMSPoolRentalApiItem[];
};

type SMSPoolRentalPurchaseResponse = {
  success?: number;
  message?: string;
  phonenumber?: string;
  days?: number;
  rental_code?: string;
  expiry?: number;
};

function getSMSPoolApiKey(): string {
  const key =
    process.env.SMSPOOL_API_KEY ??
    process.env.SMSPOOL_KEY;

  if (!key) {
    throw new Error(
      "SMSPool API key is missing. Set SMSPOOL_API_KEY or SMSPOOL_KEY."
    );
  }

  return key;
}

/**
 * Convert the country coming from the frontend into names SMSPool
 * uses in /rental/retrieve_all.
 */
function smsPoolRentalCountryMatches(
  requestedCountry: string,
  rental: SMSPoolRentalApiItem
): boolean {
  const requested = requestedCountry
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, "");

  const name = String(rental.name ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, "");

  const tag = String(rental.tag ?? "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/g, "");

  const aliases: Record<string, string[]> = {
    US: ["US", "USA", "UNITEDSTATES", "UNITEDSTATESOFAMERICA"],
    USA: ["US", "USA", "UNITEDSTATES", "UNITEDSTATESOFAMERICA"],

    GB: ["GB", "UK", "UNITEDKINGDOM", "GREATBRITAIN"],
    UK: ["GB", "UK", "UNITEDKINGDOM", "GREATBRITAIN"],

    CA: ["CA", "CANADA"],
    AU: ["AU", "AUSTRALIA"],
    NZ: ["NZ", "NEWZEALAND"],

    RU: ["RU", "RUSSIA"],
    FR: ["FR", "FRANCE"],
    DE: ["DE", "GERMANY"],
    ES: ["ES", "SPAIN"],
    IT: ["IT", "ITALY"],
    IE: ["IE", "IRELAND"],
    NL: ["NL", "NETHERLANDS"],
    BE: ["BE", "BELGIUM"],
    CH: ["CH", "SWITZERLAND"],
    AT: ["AT", "AUSTRIA"],
    SE: ["SE", "SWEDEN"],
    NO: ["NO", "NORWAY"],
    DK: ["DK", "DENMARK"],
    FI: ["FI", "FINLAND"],
    PL: ["PL", "POLAND"],
    CZ: ["CZ", "CZECHREPUBLIC"],
    PT: ["PT", "PORTUGAL"],

    NG: ["NG", "NIGERIA"],
    ZA: ["ZA", "SOUTHAFRICA"],
    GH: ["GH", "GHANA"],
    KE: ["KE", "KENYA"],

    MX: ["MX", "MEXICO"],
    BR: ["BR", "BRAZIL"],
    AR: ["AR", "ARGENTINA"],

    IN: ["IN", "INDIA"],
    PK: ["PK", "PAKISTAN"],
    ID: ["ID", "INDONESIA"],
    MY: ["MY", "MALAYSIA"],
    SG: ["SG", "SINGAPORE"],
    TH: ["TH", "THAILAND"],
    PH: ["PH", "PHILIPPINES"],
    JP: ["JP", "JAPAN"],
    KR: ["KR", "SOUTHKOREA", "KOREA"],

    IL: ["IL", "ISRAEL"],
    TR: ["TR", "TURKEY"],
    AE: ["AE", "UNITEDARABEMIRATES", "UAE"],
    SA: ["SA", "SAUDIARABIA"],

    KZ: ["KZ", "KAZAKHSTAN"],
    KG: ["KG", "KYRGYZSTAN"],
    CY: ["CY", "CYPRUS"],
  };

  const accepted = aliases[requested] ?? [requested];

  return accepted.some((alias) => {
    return (
      name === alias ||
      tag === alias ||
      name.includes(alias) ||
      tag.includes(alias)
    );
  });
}


// ------------------------------------------------------
// GET SMSPOOL RENTAL OPTIONS
// ------------------------------------------------------

export const getSmsPoolRentalOptions = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    z
      .object({
        country: z.string().min(1).max(50),

        // SMSPool:
        // 0 / 1 controls whether the returned rental type
        // is extendable according to their API.
        type: z
          .union([z.literal(0), z.literal(1)])
          .default(0),
      })
      .parse(d)
  )
  .handler(async ({ data }) => {
    const { country, type } = data;

    const baseUrl =
      process.env.SMSPOOL_BASE ??
      "https://api.smspool.net";

    const endpoint = `${baseUrl}/rental/retrieve_all`;

    try {
      const body = new FormData();

      body.append("key", getSMSPoolApiKey());
      body.append("type", String(type));

      console.info("[smspool] loading rental options", {
        endpoint,
        country,
        type,
      });

      const response = await fetch(endpoint, {
        method: "POST",
        body,
      });

      const rawText = await response.text();

      let json: SMSPoolRentalListResponse | null = null;

      try {
        json = rawText
          ? (JSON.parse(rawText) as SMSPoolRentalListResponse)
          : null;
      } catch {
        json = null;
      }

      console.info("[smspool] rental options response", {
        status: response.status,
        ok: response.ok,
        success: json?.success,
        message: json?.message,
        total:
          Array.isArray(json?.data)
            ? json.data.length
            : 0,
      });

      if (!response.ok) {
        return {
          error: true,
          message:
            json?.message ??
            `SMSPool rental lookup failed with HTTP ${response.status}`,
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service: "any",
          operation: "list_rental_tiers",
          rentals: [],
        } as const;
      }

      if (
        !json ||
        json.success !== 1 ||
        !Array.isArray(json.data)
      ) {
        return {
          error: true,
          message:
            json?.message ??
            "SMSPool did not return any rental products.",
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service: "any",
          operation: "list_rental_tiers",
          rentals: [],
        } as const;
      }

      /*
       * SMSPool may return several rental products for the
       * same country, for example:
       *
       * United States
       * United States (Single service)
       *
       * We keep all products matching the requested country.
       */
      const matchingProducts = json.data.filter((item) =>
        smsPoolRentalCountryMatches(country, item)
      );

      const rentals = matchingProducts
        .map((item) => {
          const pricing: Record<string, number> = {};

          for (const [days, rawPrice] of Object.entries(
            item.pricing ?? {}
          )) {
            const parsedDays = Number(days);
            const parsedPrice = Number(rawPrice);

            if (
              Number.isInteger(parsedDays) &&
              parsedDays >= 1 &&
              parsedDays <= 30 &&
              Number.isFinite(parsedPrice) &&
              parsedPrice >= 0
            ) {
              pricing[String(parsedDays)] = parsedPrice;
            }
          }

          return {
            rentalId: String(item.ID ?? ""),

            /*
             * Keep country as the code/value requested by
             * your frontend so BuyNumberDialog can continue
             * matching against tempCountry.
             */
            country,

            name:
              item.name ??
              item.tag ??
              country,

            tag:
              item.tag ??
              item.name ??
              country,

            region:
              item.region ??
              null,

            pricing,

            priority:
              item.priority ??
              0,

            pool:
              item.pool ??
              null,

            singleService:
              item.single_service ??
              null,

            singleServiceExtend:
              item.single_service_extend ??
              null,

            isRefundable:
              item.is_refundable === 1,

            refundWithin:
              item.refund_within ??
              0,

            refundMinDays:
              item.refund_min_days ??
              0,
          };
        })
        .filter(
          (item) =>
            item.rentalId.length > 0 &&
            Object.keys(item.pricing).length > 0
        );

      if (rentals.length === 0) {
        return {
          error: true,
          message: `SMSPool currently has no rental products available for ${country}.`,
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service: "any",
          operation: "list_rental_tiers",
          rentals: [],
        } as const;
      }

      return {
        success: true,
        provider: "smspool",
        status: response.status,
        country,
        type,
        rentals,
      } as const;
    } catch (error) {
      console.error(
        "[smspool] rental option lookup failed",
        error
      );

      return {
        error: true,
        message:
          error instanceof Error
            ? error.message
            : "Unable to retrieve SMSPool rental numbers.",
        provider: "smspool",
        endpoint,
        status: 500,
        country,
        service: "any",
        operation: "list_rental_tiers",
        rentals: [],
      } as const;
    }
  });


// ------------------------------------------------------
// PURCHASE SMSPOOL RENTAL
// ------------------------------------------------------

export const buyRentalSMSPool = createServerFn({
  method: "POST",
})
  .middleware([requireSupabaseAuth])
  .inputValidator((d) =>
    smsPoolRentalSchema.parse(d)
  )
  .handler(async ({ data, context }) => {
    const { userId } = context;

    const {
      rentalId,
      country,
      service,
      days,
    } = data;

    const baseUrl =
      process.env.SMSPOOL_BASE ??
      "https://api.smspool.net";

    const endpoint = `${baseUrl}/purchase/rental`;

    try {
      const body = new FormData();

      body.append("key", getSMSPoolApiKey());
      body.append("id", rentalId);
      body.append("days", String(days));

      /*
       * service_id is OPTIONAL.
       *
       * Do not send "any" because SMSPool expects an actual
       * service ID if service_id is present.
       */
      if (
        service &&
        service !== "any" &&
        service !== "all"
      ) {
        body.append("service_id", service);
      }

      /*
       * We do not need a shareable rental token for normal
       * purchases, so explicitly disable it.
       */
      body.append("create_token", "0");

      console.info("[smspool] rental purchase attempt", {
        userId,
        rentalId,
        country,
        service,
        days,
        endpoint,
      });

      const response = await fetch(endpoint, {
        method: "POST",
        body,
      });

      const rawText = await response.text();

      let json: SMSPoolRentalPurchaseResponse | null = null;

      try {
        json = rawText
          ? (JSON.parse(
              rawText
            ) as SMSPoolRentalPurchaseResponse)
          : null;
      } catch {
        json = null;
      }

      console.info("[smspool] rental purchase response", {
        status: response.status,
        ok: response.ok,
        success: json?.success,
        message: json?.message,
        days: json?.days,
        expiry: json?.expiry,

        // Don't dump the actual rental code into logs.
        hasRentalCode: Boolean(
          json?.rental_code
        ),

        hasPhoneNumber: Boolean(
          json?.phonenumber
        ),
      });

      if (!response.ok) {
        return {
          error: true,
          message:
            json?.message ??
            `SMSPool rental purchase failed with HTTP ${response.status}`,
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service,
          operation: "purchase_rental",
        } as const;
      }

      if (
        !json ||
        json.success !== 1
      ) {
        return {
          error: true,
          message:
            json?.message ??
            "SMSPool rejected the rental purchase.",
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service,
          operation: "purchase_rental",
        } as const;
      }

      if (
        !json.phonenumber ||
        !json.rental_code
      ) {
        console.error(
          "[smspool] successful rental response missing required fields",
          {
            status: response.status,
            success: json.success,
            hasPhoneNumber: Boolean(
              json.phonenumber
            ),
            hasRentalCode: Boolean(
              json.rental_code
            ),
          }
        );

        return {
          error: true,
          message:
            "SMSPool created the rental but did not return the expected phone number or rental code.",
          provider: "smspool",
          endpoint,
          status: response.status,
          country,
          service,
          operation: "purchase_rental",
        } as const;
      }

      return {
        success: true,
        provider: "smspool",

        message:
          json.message ??
          "Rental purchased successfully.",

        phoneNumber:
          json.phonenumber,

        /*
         * Important:
         * The rentalCode is SMSPool's identifier for this
         * rental. We will store this server-side when we wire
         * the database.
         */
        rentalCode:
          json.rental_code,

        days:
          Number(json.days ?? days),

        /*
         * SMSPool returns expiry as Unix seconds.
         */
        expiry:
          json.expiry ?? null,

        expiresAt:
          json.expiry
            ? new Date(
                json.expiry * 1000
              ).toISOString()
            : null,

        rentalId,
        country,
        service,
      } as const;
    } catch (error) {
      console.error(
        "[smspool] rental purchase failed",
        {
          userId,
          rentalId,
          country,
          service,
          days,
          error:
            error instanceof Error
              ? error.message
              : String(error),
        }
      );

      return {
        error: true,
        message:
          error instanceof Error
            ? error.message
            : "Unable to purchase SMSPool rental.",
        provider: "smspool",
        endpoint,
        status: 500,
        country,
        service,
        operation: "purchase_rental",
      } as const;
    }
  });