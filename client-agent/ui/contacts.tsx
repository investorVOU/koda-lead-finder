import React, { useEffect, useState } from "react";
import { api, download } from "./api";
export function Contacts({ openBusiness }: { openBusiness: (id: string) => void }) {
  const [rows, setRows] = useState<any[]>([]);
  const [search, setSearch] = useState("");
  const [channel, setChannel] = useState("all");
  const [scope, setScope] = useState("research");
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const filter = { search, channel, scope };
  useEffect(() => {
    let active = true;
    let fetching = false;
    setLoading(true);
    const load = async () => {
      if (fetching) return;
      fetching = true;
      await api(`/finder/contacts?${new URLSearchParams({ search, channel, scope })}`)
        .then((r) => {
          if (active) { setRows(r); setError(""); }
        })
        .catch((e) => {
          if (active) setError(e.message);
        }).finally(() => {
          fetching = false;
          if (active) setLoading(false);
        });
    };
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [search, channel, scope]);
  async function copy(values: string[]) {
    try {
      await navigator.clipboard.writeText([...new Set(values)].join("\n"));
      setNotice(`${values.length} contacts copied`);
    } catch {
      setError("Clipboard unavailable; use TXT export.");
    }
  }
  return (
    <>
      <section className="panel">
        <h2>Public business contacts</h2>
        <p role="status">{loading ? "Loading public contacts…" : `${rows.length} contacts match your filters. Updates refresh automatically.`}</p>
        <p>
          Actual extracted contacts with exact source pages. Public listing and DNS/MX records do
          not establish consent or mailbox existence.
        </p>
        {notice && <p role="status">{notice}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="toolbar">
          <input
            aria-label="Search contact database"
            placeholder="Business or contact"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Contact channel"
            value={channel}
            onChange={(e) => setChannel(e.target.value)}
          >
            {["all", "email", "phone", "whatsapp", "social", "contact_form"].map((v) => (
              <option value={v} key={v}>
                {v.replaceAll("_", " ")}
              </option>
            ))}
          </select>
          <select
            aria-label="Contact export eligibility"
            value={scope}
            onChange={(e) => setScope(e.target.value)}
          >
            <option value="research">Research contacts</option>
            <option value="eligible">Eligible for communication</option>
          </select>
          <button onClick={() => void copy(rows.map((r) => r.address))}>
            Copy all filtered contacts
          </button>
          <button
            disabled={!selected.length}
            onClick={() =>
              void copy(rows.filter((r) => selected.includes(r.id)).map((r) => r.address))
            }
          >
            Copy selected contacts
          </button>
          {["csv", "xlsx", "txt", "json"].map((format) => (
            <button
              key={format}
              onClick={() =>
                void download(
                  "/finder/export",
                  { format, filter },
                  `contacts-${scope}.${format}`,
                ).catch((e) => setError(e.message))
              }
            >
              {format.toUpperCase()}
            </button>
          ))}
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Select all filtered contacts"
                    checked={!!rows.length && rows.every((r) => selected.includes(r.id))}
                    onChange={(e) => setSelected(e.target.checked ? rows.map((r) => r.id) : [])}
                  />
                </th>
                <th>Business</th>
                <th>Contact</th>
                <th>Source</th>
                <th>Validation / eligibility</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`Select ${r.address}`}
                      checked={selected.includes(r.id)}
                      onChange={(e) =>
                        setSelected(
                          e.target.checked
                            ? [...selected, r.id]
                            : selected.filter((id) => id !== r.id),
                        )
                      }
                    />
                  </td>
                  <td>
                    <button className="text" onClick={() => openBusiness(r.business_id)}>
                      {r.name}
                    </button>
                    <small>
                      {r.city}, {r.country}
                    </small>
                  </td>
                  <td>
                    <strong className="wrap-code">{r.address}</strong>
                    <small>{r.channel}</small>
                    <button onClick={() => void copy([r.address])}>Copy</button>
                  </td>
                  <td>
                    <a href={r.source_url} target="_blank" rel="noreferrer">
                      Exact source page ↗
                    </a>
                    <small>{r.website}</small>
                  </td>
                  <td>
                    {r.channel === "email"
                      ? `${r.validation?.mxStatus ?? "DNS pending"} · mailbox unverified`
                      : "Public business listing"}
                    <small>
                      {r.eligibility} · {r.eligibilityReason}
                    </small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!loading && !rows.length && (
          <p>
            No matching extracted contacts yet. Start discovery in Email Finder; blocked or missing
            contacts are explained in each business.
          </p>
        )}
      </section>
    </>
  );
}
export function BusinessContacts({ lead }: { lead: any }) {
  const [notice, setNotice] = useState("");
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied");
    } catch {
      setNotice("Clipboard unavailable");
    }
  };
  return (
    <div className="business-contacts">
      {(lead.contacts ?? []).slice(0, 8).map((ct: any) => {
        const phone = ct.address.replace(/[^\d]/g, "");
        const whatsappMessage = `Hello ${lead.name} team, I found your business and would like to discuss a possible website or software project. Could we speak briefly?`;
        return (
          <div key={ct.id}>
            <small>{ct.channel}</small>
            <span className="wrap-code">{ct.address}</span>{" "}
            <button
              className="text"
              aria-label={`Copy ${ct.address}`}
              onClick={() => void copy(ct.address)}
            >
              Copy
            </button>
            {["phone", "whatsapp"].includes(ct.channel) && phone && (
              <button
                type="button"
                className="text"
                onClick={() =>
                  window.open(
                    `https://wa.me/${phone}?text=${encodeURIComponent(whatsappMessage)}`,
                    "_blank",
                    "noopener,noreferrer",
                  )
                }
              >
                WhatsApp
              </button>
            )}
            {ct.channel === "email" && (
              <button
                className="text"
                title="Queues email preparation, then applies consent, activation, provider, suppression and delivery checks"
                onClick={() => void api(`/leads/${lead.id}/send-mail`, "POST", {}).then(() => setNotice("Email preparation queued; consent, activation, provider and delivery checks will apply")).catch((e) => setNotice(e.message))}
              >
                Send mail
              </button>
            )}
          </div>
        );
      })}
      <small>
        {notice ||
          `${lead.scraping?.state ?? "pending"}: ${lead.scraping?.reason ?? "Contact extraction queued"}`}
      </small>
    </div>
  );
}
export function ManualWhatsApp({ lead }: { lead: any }) {
  const [data, setData] = useState<any>(null);
  const [notice, setNotice] = useState("");
  const [outcome, setOutcome] = useState("opened");
  const load = () =>
    api(`/leads/${lead.id}/whatsapp-manual`)
      .then(setData)
      .catch((e) => setNotice(e.message));
  useEffect(() => {
    void load();
  }, [lead.id]);
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setNotice("Copied");
    } catch {
      setNotice("Clipboard unavailable");
    }
  };
  return (
    <section className="panel">
      <h3>WhatsApp manual mode · Free</h3>
      <p>{data?.note}</p>
      <p role="status">{notice}</p>
      {data?.contacts.map((ct: any) => (
        <section className="panel" key={ct.id}>
          <strong>{ct.phone}</strong>
          <p>
            {ct.explicitWhatsAppLink
              ? "Business explicitly published a WhatsApp link"
              : "Public phone; WhatsApp availability is unverified"}
          </p>
          <a href={ct.sourceUrl} target="_blank" rel="noreferrer">
            Public source
          </a>
          <textarea aria-label="Prepared WhatsApp message" readOnly value={ct.message} rows={9} />
          <div className="toolbar">
            <button onClick={() => void copy(ct.phone)}>Copy phone number</button>
            <button onClick={() => void copy(ct.message)}>Copy message</button>
            {ct.url ? (
              <button
                type="button"
                onClick={() =>
                  window.open(ct.url, "_blank", "noopener,noreferrer")
                }
              >
                Open in WhatsApp
              </button>
            ) : (
              <small>Message preparation only: {ct.reason}</small>
            )}
          </div>
          <label>
            Record the actual outcome
            <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
              {[
                "opened",
                "sent_manually",
                "replied",
                "interested",
                "not_interested",
                "opt_out",
                "not_on_whatsapp",
              ].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <button
            onClick={() =>
              void api(`/leads/${lead.id}/whatsapp-manual/outcome`, "POST", {
                contactId: ct.id,
                outcome,
                message: ct.message,
              })
                .then(() => {
                  setNotice("Manual outcome recorded; opening alone is never counted as sent");
                  return load();
                })
                .catch((e) => setNotice(e.message))
            }
          >
            Save manual outcome
          </button>
        </section>
      ))}
      {!data?.contacts.length && (
        <p>No public business phone found yet. Contact extraction never invents missing numbers.</p>
      )}
      <h4>Manual history</h4>
      {data?.history.map((h: any) => (
        <p key={h.id}>
          {h.outcome} · {new Date(h.created_at).toLocaleString()}
        </p>
      ))}
    </section>
  );
}
