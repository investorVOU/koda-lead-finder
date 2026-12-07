import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer/index.js";
import { Resend } from "resend";
import type { Config, Settings } from "./config.js";
import { apiJson } from "./network.js";
import { DeferredJob } from "./ai.js";
import { senderIdentity, checkProviderSender } from "./email-identity.js";

export type Envelope = {
  id: string;
  to: string;
  subject: string;
  text: string;
  inReplyTo?: string;
  threadId?: string;
  template?: any;
  media?: any;
  unsubscribeUrl: string;
  cc?: string[];
  bcc?: string[];
  attachments?: {name:string;type:string;content:string}[];
};
export type Receipt = { id: string; threadId?: string; rfcMessageId?: string };
export class SubmissionError extends Error {
  constructor(public ambiguous: boolean) {
    super(ambiguous ? "Provider submission outcome unknown" : "Provider rejected submission");
  }
}
export function providerStatus(c: Config, s: Settings) {
  const e = c.integrations;
  return {
    database: true,
    ai: !!e.GROQ_API_KEY,
    aiProvider: "groq",
    googlePlaces: !!e.GOOGLE_PLACES_API_KEY,
    braveSearch: !!e.BRAVE_SEARCH_API_KEY,
    pagespeed: !!e.PAGESPEED_API_KEY,
    resend: !!e.RESEND_API_KEY,
    gmail: !!(e.GMAIL_CLIENT_ID && e.GMAIL_CLIENT_SECRET && e.GMAIL_REFRESH_TOKEN),
    smtp: !!(e.SMTP_HOST && e.SMTP_USER && e.SMTP_PASSWORD),
    brevo: !!e.BREVO_API_KEY,
    searxng: !!e.SEARXNG_URL,
    whatsapp: !!(
      e.WHATSAPP_ACCESS_TOKEN &&
      e.WHATSAPP_PHONE_NUMBER_ID &&
      e.META_APP_SECRET &&
      e.WHATSAPP_VERIFY_TOKEN
    ),
    telegram: !!(
      e.TELEGRAM_BOT_TOKEN &&
      e.TELEGRAM_CHAT_ID &&
      e.TELEGRAM_USER_IDS &&
      e.TELEGRAM_WEBHOOK_SECRET
    ),
    outboundEnvironment: c.OUTBOUND_ENABLED === "true" && c.DRY_RUN !== "true",
    selectedEmail: s.emailProvider,
  };
}
export async function gmailToken(c: Config) {
  const e = c.integrations;
  const token = await apiJson("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: e.GMAIL_CLIENT_ID!,
      client_secret: e.GMAIL_CLIENT_SECRET!,
      refresh_token: e.GMAIL_REFRESH_TOKEN!,
      grant_type: "refresh_token",
    }),
  });
  return token.access_token as string;
}
function header(value: string) {
  if (/[\r\n]/.test(value)) throw new Error("Invalid mail header");
  return value;
}
export async function sendEmail(c: Config, s: Settings, m: Envelope): Promise<Receipt> {
  const e = c.integrations;
  if (c.OUTBOUND_ENABLED !== "true" || c.DRY_RUN === "true")
    throw new Error("Real outbound disabled");
  if (!providerStatus(c, s)[s.emailProvider])
    throw new Error("Selected email provider is not configured");
  let identity: ReturnType<typeof senderIdentity>;
  try { identity = senderIdentity(c, s.emailProvider); } catch { throw new SubmissionError(false); }
  const from = header(identity.from);
  const replyTo = header(identity.replyTo);
  const rfcId = `<${m.id}@${from.match(/@([^>\s]+)/)?.[1] ?? "client-agent.invalid"}>`;
  const headers: Record<string, string> = {
    "Message-ID": rfcId,
    "List-Unsubscribe": `<${m.unsubscribeUrl}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    ...(m.inReplyTo ? { "In-Reply-To": header(m.inReplyTo), References: header(m.inReplyTo) } : {}),
  };
  if (s.emailProvider === "resend") {
    try {
      const result = await new Resend(e.RESEND_API_KEY).emails.send(
        { from, to: [m.to], cc:m.cc?.length ? m.cc : undefined,bcc:m.bcc?.length ? m.bcc : undefined,attachments:m.attachments?.map(a=>({filename:a.name,content:a.content,contentType:a.type})),replyTo, subject: m.subject, text: m.text, headers },
        { idempotencyKey: `client-agent/${m.id}` },
      );
      if (result.error) {
        if ((result.error as any).statusCode === 429 || result.error.name === "rate_limit_exceeded")
          throw new DeferredJob(60, "Resend capacity deferred");
        throw new SubmissionError(false);
      }
      return { id: result.data!.id, rfcMessageId: rfcId };
    } catch (err) {
      if (err instanceof SubmissionError || err instanceof DeferredJob) throw err;
      throw new SubmissionError(true);
    }
  }
  if (s.emailProvider === "gmail") {
    let access: string;
    try { access = await gmailToken(c); await checkProviderSender(c, "gmail", access); } catch { throw new SubmissionError(false); }
    const compiled = new MailComposer({from,to:header(m.to),cc:m.cc,bcc:m.bcc,replyTo,subject:m.subject,text:m.text,headers,attachments:m.attachments?.map(a=>({filename:a.name,content:Buffer.from(a.content,"base64"),contentType:a.type}))}).compile();
    compiled.keepBcc = true;
    const raw = await compiled.build();
    try {
      const r = await apiJson("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
        method: "POST",
        headers: { Authorization: `Bearer ${access}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          raw: Buffer.from(raw).toString("base64url"),
          ...(m.threadId ? { threadId: m.threadId } : {}),
        }),
      });
      return { id: r.id, threadId: r.threadId, rfcMessageId: rfcId };
    } catch {
      throw new SubmissionError(true);
    }
  }
  if (s.emailProvider === "brevo") {
    try { await checkProviderSender(c,"brevo"); } catch { throw new SubmissionError(false); }
    const match = from.match(/^(.*?)\s*<([^>]+)>$/);
    const sender = { name: match?.[1] || "Developer", email: match?.[2] || from };
    try {
      const r = await apiJson("https://api.brevo.com/v3/smtp/email", {
        method: "POST",
        headers: { "api-key": e.BREVO_API_KEY!, "Content-Type": "application/json" },
        body: JSON.stringify({
          sender,
          to: [{ email: m.to }],
          ...(m.cc?.length ? {cc:m.cc.map(email=>({email}))} : {}),
          ...(m.bcc?.length ? {bcc:m.bcc.map(email=>({email}))} : {}),
          ...(m.attachments?.length ? {attachment:m.attachments.map(a=>({name:a.name,content:a.content}))} : {}),
          replyTo: { email: replyTo },
          subject: m.subject,
          textContent: m.text,
          headers,
        }),
      });
      return { id: r.messageId, rfcMessageId: rfcId };
    } catch {
      throw new SubmissionError(true);
    }
  }
  const transport = nodemailer.createTransport({
    host: e.SMTP_HOST,
    port: Number(e.SMTP_PORT ?? 465),
    secure: e.SMTP_SECURE !== "false",
    requireTLS: e.SMTP_SECURE === "false",
    auth: { user: e.SMTP_USER, pass: e.SMTP_PASSWORD },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: { rejectUnauthorized: true },
  });
  try {
    const r = await transport.sendMail({
      from,
      to: m.to,
      cc:m.cc,bcc:m.bcc,
      attachments:m.attachments?.map(a=>({filename:a.name,content:Buffer.from(a.content,"base64"),contentType:a.type})),
      replyTo,
      subject: m.subject,
      text: m.text,
      headers,
      messageId: rfcId,
    });
    return { id: r.messageId, rfcMessageId: rfcId };
  } catch {
    throw new SubmissionError(true);
  } finally {
    transport.close();
  }
}
export async function sendWhatsApp(c: Config, m: Envelope): Promise<Receipt> {
  if (c.OUTBOUND_ENABLED !== "true" || c.DRY_RUN === "true")
    throw new Error("Real outbound disabled");
  const e = c.integrations;
  if (!e.WHATSAPP_ACCESS_TOKEN || !e.WHATSAPP_PHONE_NUMBER_ID)
    throw new Error("WhatsApp is not configured");
  if(m.template){
    if(!e.WHATSAPP_BUSINESS_ACCOUNT_ID)throw new SubmissionError(false);
    const list=await apiJson(`https://graph.facebook.com/${e.META_GRAPH_VERSION??"v23.0"}/${e.WHATSAPP_BUSINESS_ACCOUNT_ID}/message_templates?fields=name,status,language&limit=100`,{headers:{Authorization:`Bearer ${e.WHATSAPP_ACCESS_TOKEN}`}});
    if(!list.data?.some((t:any)=>t.name===m.template.name&&t.language===m.template.language&&t.status==="APPROVED"))throw new SubmissionError(false);
  }
  const content = m.template
    ? {
        type: "template",
        template: {
          name: m.template.name,
          language: { code: m.template.language },
          components: m.template.components ?? [],
        },
      }
    : m.media
      ? {
          type: m.media.type,
          [m.media.type]: {
            id: m.media.id,
            ...(m.media.caption ? { caption: m.media.caption } : {}),
          },
        }
      : { type: "text", text: { body: m.text, preview_url: false } };
  try {
    const r = await apiJson(
      `https://graph.facebook.com/${e.META_GRAPH_VERSION ?? "v23.0"}/${e.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${e.WHATSAPP_ACCESS_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: m.to.replace(/^\+/, ""),
          ...content,
        }),
      },
    );
    return { id: r.messages[0].id };
  } catch {
    throw new SubmissionError(true);
  }
}
export async function telegram(c: Config, text: string) {
  const e = c.integrations;
  if (!e.TELEGRAM_BOT_TOKEN || !e.TELEGRAM_CHAT_ID) return;
  await apiJson(`https://api.telegram.org/bot${e.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: e.TELEGRAM_CHAT_ID,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
    }),
  });
}
