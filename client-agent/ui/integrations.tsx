import React, { useEffect, useState } from "react";
import { api } from "./api";
const stamp = (value: any) => (value ? new Date(value).toLocaleString() : "Never");
const copy = (value: string) => navigator.clipboard.writeText(value);
export function OperationControls({ act }: { act: any }) {
  const [state, setState] = useState<any>(null);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const load = () => void api("/operation").then((value) => { setState(value); setError(""); }).catch((e) => setError(e.message));
    load();
    const id = setInterval(load, 10000);
    return () => clearInterval(id);
  }, []);
  const change = (action: string) =>
    act(
      async () => {
        setState(await api("/operation", "POST", { action, confirmation }));
        setConfirmation("");
      },
      "Operating state updated",
    );
  if (!state) return <p role="status">{error || "Loading agent status…"}</p>;
  const running = !state.paused && !state.emergencyStop;
  return (
    <section className="panel operation-controls">
      <h3>{state.live ? "Live autonomous · Running" : `${state.label}${running ? " · Running" : ""}`}</h3>
      {error && <p role="alert">{error}</p>}
      <p className="muted">
        {state.live
          ? "Discovery, contact extraction and eligible client communication are running automatically."
          : "Discovery and message preparation follow the selected mode. Client sending requires confirmed live operation and recipient eligibility."}
        {" "}{state.worker.some((x: any) => x.healthy) ? "Worker online." : "Waiting for a healthy worker."}
      </p>
      <div className="toolbar">
        {running && <button onClick={() => change("pause")}>Pause agent</button>}
        {state.paused && !state.emergencyStop && <button onClick={() => change("resume")}>Resume agent</button>}
        {!state.emergencyStop && <button className="danger" onClick={() => change("emergency-stop")}>
          Emergency stop
        </button>}
      </div>
      <details>
        <summary>Change operating mode</summary>
        <div className="toolbar">
          <button onClick={() => change("research")}>Research only</button>
          <button onClick={() => change("dry-run")}>Dry run</button>
        </div>
      </details>
      {!state.live && <details>
        <summary>Enable live autonomous communication</summary>
        <p>
          Eligible messages and routine replies will send automatically without individual draft
          approval. Quotes, payment commitments and sensitive questions still require human
          approval. Already accepted provider submissions cannot be recalled.
        </p>
        {state.activationErrors.map((e: string) => (
          <p key={e} className="muted">
            • {e}
          </p>
        ))}
        <label>
          Type ENABLE LIVE OUTBOUND
          <input value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        </label>
        <button
          className="primary"
          disabled={confirmation !== "ENABLE LIVE OUTBOUND"}
          onClick={() => change("live")}
        >
          Confirm live autonomous mode
        </button>
      </details>}
    </section>
  );
}
function IntegrationCard({
  item,
  refresh,
  run,
}: {
  item: any;
  refresh: () => Promise<void>;
  run: (work: () => Promise<any>) => Promise<void>;
}) {
  const [enabled, setEnabled] = useState(item.enabled);
  const [values, setValues] = useState<Record<string, string | null>>({});
  const [saveStatus,setSaveStatus]=useState("Saved");
  useEffect(()=>setEnabled(item.enabled),[item.enabled]);
  const [pair, setPair] = useState<any>(null);
  const [query, setQuery] = useState("car dealerships in Lagos Nigeria");
  const [results, setResults] = useState<any>(null);
  const [templates, setTemplates] = useState<any[]>([]);
  const [selectedTemplate, setSelectedTemplate] = useState("");
  const [ownerConfirmation, setOwnerConfirmation] = useState(false);
  const [emailChallenge, setEmailChallenge] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const save = () =>
    run(async () => {
      setSaveStatus("Saving");
      try {
      await api(`/integrations/${item.id}`, "PUT", { enabled, revision: item.revision, values });
      setValues({});
      await refresh();
      setSaveStatus("Saved");
      return { detail: "Configuration saved. Changes apply to the next request/job." };
      } catch(e) {setSaveStatus("Save failed");throw e;}
    });
  return (
    <details className="panel integration-card">
      <summary>
        <strong>{item.name}</strong> · {item.enabled ? "Enabled" : "Disabled"} · {item.status}
        {item.activeEmail ? " · Active email provider" : ""}
      </summary>
      <p>
        Last successful connection: {stamp(item.lastSuccess)}. Verified webhook event:{" "}
        {stamp(item.webhookVerifiedAt)}.
      </p>
      <label className="check">
        <input type="checkbox" checked={enabled} onChange={(e) => {setEnabled(e.target.checked);setSaveStatus("Unsaved changes");}} />
        Enable {item.name}
      </label>
      <div className="integration-fields">
        {item.fields.map((f: any) => (
          <label key={f.key}>
            {f.label}
            {f.required ? " *" : ""}
            <small>
              {f.configured
                ? `Configured (${f.source}) — saved value stays hidden`
                : `Not configured (${f.source})`}
            </small>
            <div className="toolbar">
              {f.options ? <select aria-label={f.label} value={values[f.key] ?? ""} onChange={(e) => setValues({...values,[f.key]:e.target.value})}>
                <option value="">{f.configured ? "Keep saved choice" : "Choose a value"}</option>
                {f.options.map((option:string)=><option key={option} value={option}>{option}</option>)}
              </select> : <input
                autoComplete="off"
                aria-label={f.label}
                type={f.secret ? "password" : "text"}
                value={Object.hasOwn(values,f.key) ? values[f.key] ?? "" : f.secret ? "" : f.value ?? ""}
                placeholder={
                  f.configured ? "•••••••• — leave blank to preserve" : (f.default ?? "Enter value")
                }
                onChange={(e) => {setValues({ ...values, [f.key]: e.target.value });setSaveStatus("Unsaved changes");}}
              />}
              <button onClick={() => {setValues({ ...values, [f.key]: null });setSaveStatus("Unsaved changes");}}>Clear</button>
              {values[f.key] === null && <small>Will clear on Save</small>}
            </div>
          </label>
        ))}
      </div>
      {["resend","gmail","brevo","smtp"].includes(item.id) && <section>
        <h4>Sender & reply monitoring</h4>
        <p>{item.replyMonitoring?.detail}</p>
        <label className="check"><input type="checkbox" checked={ownerConfirmation} onChange={(e)=>setOwnerConfirmation(e.target.checked)}/>I request an operator verification/test email. This does not contact prospects or change the active provider.</label>
        <div className="toolbar">
          <button disabled={!ownerConfirmation} onClick={()=>run(async()=>{const result=await api("/integrations/email/verify/start","POST",{provider:item.id,confirmation:"SEND OWNER VERIFICATION EMAIL"});setEmailChallenge(result.id);return result;})}>Verify this Reply-To mailbox</button>
          <button disabled={!ownerConfirmation||!item.verifiedEmail} onClick={()=>run(()=>api("/integrations/email/test-send","POST",{provider:item.id,confirmation:"SEND TEST TO VERIFIED OWNER"}))}>Send test email with {item.name}</button>
        </div>
        {emailChallenge && <div className="toolbar"><input aria-label={`${item.name} mailbox verification code`} value={emailCode} onChange={e=>setEmailCode(e.target.value)} placeholder="Code from your mailbox"/><button onClick={()=>run(()=>api("/integrations/email/verify/confirm","POST",{id:emailChallenge,code:emailCode}))}>Confirm mailbox</button></div>}
      </section>}
      <div className="toolbar">
        <span role="status">{saveStatus}</span>
        <button className="primary" onClick={save}>
          Save configuration
        </button>
        <button onClick={() => run(() => api(`/integrations/${item.id}/test`, "POST", {}))}>
          Test connection
        </button>
        {["resend", "gmail", "smtp", "brevo"].includes(item.id) && (
          <button
            onClick={() =>
              run(async () => {
                await api("/integrations/email/active", "POST", { provider: item.id });
                await refresh();
                return { detail: "Active provider selected" };
              })
            }
          >
            Use for email
          </button>
        )}
      </div>
      {item.webhook && (
        <label>
          {item.id === "gmail" ? "OAuth callback" : "Webhook callback"}
          <code className="wrap-code">{item.webhook}</code>
          <button
            onClick={() =>
              run(async () => {
                await copy(item.webhook);
                return { detail: "Callback URL copied" };
              })
            }
          >
            Copy URL
          </button>
        </label>
      )}
      {item.inbound && (
        <p className="muted">
          {item.inbound} Last authenticated inbound activity: {stamp(item.inboundLastSuccess)}.
        </p>
      )}
      {!!item.recentErrors.length && (
        <div role="alert">
          {item.recentErrors.map((e: any, i: number) => (
            <p key={i}>
              {stamp(e.at)}: {e.message}
            </p>
          ))}
        </div>
      )}
      {item.id === "searxng" && (
        <section>
          <h4>Bundled search health & test</h4>
          <div className="toolbar">
            <button
              onClick={() =>
                run(async () => {
                  const h = await api("/integrations/searxng/health");
                  return { detail: `${h.available ? "Available" : "Unavailable"} (${h.mode})` };
                })
              }
            >
              Check search health
            </button>
            <input
              aria-label="Test search query"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              onClick={() =>
                run(async () => {
                  const data = await api("/integrations/searxng/search", "POST", { query });
                  setResults(data);
                  return {
                    detail: `${data.results.length} real search results; ${data.unresponsive_engines.length} engine failures`,
                  };
                })
              }
            >
              Test search
            </button>
            <button
              onClick={() =>
                run(() => api("/finder/control", "POST", { action: "start", keyword: query }))
              }
            >
              Start discovery & contact extraction
            </button>
          </div>
          {results && (
            <>
              <p>
                {results.cached ? "Cached results" : "Live results"}. Search URLs become contact
                extraction jobs after relevance checks.
              </p>
              <ul>
                {results.results.map((r: any) => (
                  <li key={r.url}>
                    <a href={r.url} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>
                    <small>
                      {r.content} ({r.engines.join(", ")})
                    </small>
                  </li>
                ))}
              </ul>
              {results.unresponsive_engines.length > 0 && (
                <p>Unavailable engines: {results.unresponsive_engines.join(", ")}</p>
              )}
            </>
          )}
        </section>
      )}
      {item.id === "telegram" && (
        <section>
          <h4>Guided owner pairing</h4>
          <p>
            1. Create a bot with{" "}
            <a href="https://t.me/BotFather" target="_blank" rel="noreferrer">
              @BotFather
            </a>
            . 2. Save and enable its token above. 3. Pair below; your token is never returned by the
            server.
          </p>
          <button
            onClick={() =>
              run(async () => {
                const data = await api("/integrations/telegram/pair/start", "POST", {});
                setPair(data);
                return { detail: data.instruction };
              })
            }
          >
            Begin secure pairing
          </button>
          {pair && (
            <>
              <p>
                <a href={pair.link} target="_blank" rel="noreferrer">
                  Open bot & press Start
                </a>
              </p>
              <button
                onClick={() =>
                  run(async () => {
                    const data = await api("/integrations/telegram/pair/detect", "POST", {
                      id: pair.id,
                    });
                    setPair({ ...pair, ...data });
                    return {
                      detail: data.detected
                        ? "Confirm the detected owner identity below"
                        : data.instruction,
                    };
                  })
                }
              >
                Detect pairing
              </button>
              {pair.candidate && (
                <>
                  <p>
                    Owner: {pair.candidate.name} · user {pair.candidate.userId} · private chat{" "}
                    {pair.candidate.chatId}
                  </p>
                  <label className="check">
                    <input
                      type="checkbox"
                      checked={ownerConfirmation}
                      onChange={(e) => setOwnerConfirmation(e.target.checked)}
                    />
                    I confirm this is my Telegram identity. Register the webhook and send me a test
                    notification.
                  </label>
                  <button
                    disabled={!ownerConfirmation}
                    onClick={() =>
                      run(async () => {
                        const data = await api("/integrations/telegram/pair/confirm", "POST", {
                          id: pair.id,
                          confirmation: "CONFIRM TELEGRAM OWNER",
                        });
                        setPair(null);
                        await refresh();
                        return data;
                      })
                    }
                  >
                    Confirm owner & connect
                  </button>
                </>
              )}
            </>
          )}
          <details>
            <summary>Replace an existing bot webhook</summary>
            <p>Use only a dedicated bot. This disconnects its currently registered webhook.</p>
            <button
              onClick={() =>
                run(async () => {
                  const d = await api("/integrations/telegram/disconnect", "POST", {
                    confirmation: "DISCONNECT BOT WEBHOOK",
                  });
                  await refresh();
                  return d;
                })
              }
            >
              Disconnect bot webhook
            </button>
          </details>
          <button onClick={() => run(() => api("/integrations/telegram/commands", "POST", {}))}>Refresh Telegram command menu</button>
          <p>Commands: /start /help /status /leads /interested /report /pause /resume /costs /discover /audit /qualify /proposal /research /dryrun /stop /diagnostics /settings /ask</p>
          <p>Authorized owners can ask Groq questions or request supported research actions in natural language. Live activation and binding quotations stay in the private dashboard.</p>
        </section>
      )}
      {item.id === "gmail" && (
        <button
          onClick={() =>
            run(async () => {
              const data = await api("/integrations/gmail/oauth/start", "POST", {});
              window.location.assign(data.url);
              return { detail: "Opening Google authorization" };
            })
          }
        >
          Connect Gmail with Google OAuth
        </button>
      )}
      {item.id === "whatsapp" && (
        <section>
          <h4>Cloud API setup & owner test</h4>
          <button
            onClick={() => {
              const bytes = crypto.getRandomValues(new Uint8Array(32));
              setValues({
                ...values,
                WHATSAPP_VERIFY_TOKEN: Array.from(bytes, (n) =>
                  n.toString(16).padStart(2, "0"),
                ).join(""),
              });
            }}
          >
            Generate new verification token
          </button>
          {values.WHATSAPP_VERIFY_TOKEN && (
            <>
              <code className="wrap-code">{values.WHATSAPP_VERIFY_TOKEN}</code>
              <button
                onClick={() =>
                  run(async () => {
                    await copy(values.WHATSAPP_VERIFY_TOKEN!);
                    return {
                      detail:
                        "New token copied. Paste into Meta and save this configuration; it cannot be retrieved later.",
                    };
                  })
                }
              >
                Copy new token once
              </button>
            </>
          )}
          <div className="toolbar">
            <button
              onClick={() =>
                run(async () => {
                  const d = await api("/integrations/whatsapp/templates");
                  setTemplates(d.templates);
                  return { detail: d.detail ?? `${d.templates.length} approved templates loaded` };
                })
              }
            >
              Load approved templates
            </button>
            <select
              aria-label="Approved WhatsApp test template"
              value={selectedTemplate}
              onChange={(e) => setSelectedTemplate(e.target.value)}
            >
              <option value="">Choose approved template</option>
              {templates.map((t) => (
                <option value={`${t.name}|${t.language}`} key={t.id}>
                  {t.name} ({t.language})
                </option>
              ))}
            </select>
          </div>
          <label className="check">
            <input
              type="checkbox"
              checked={ownerConfirmation}
              onChange={(e) => setOwnerConfirmation(e.target.checked)}
            />
            The configured test phone is mine, authorized and opted in. Send a test template (Meta
            charges may apply).
          </label>
          <button
            disabled={!ownerConfirmation || !selectedTemplate}
            onClick={() =>
              run(() =>
                api("/integrations/whatsapp/test-send", "POST", {
                  confirmation: "SEND TO MY OPTED-IN TEST PHONE",
                  template: selectedTemplate.split("|")[0],
                  language: selectedTemplate.split("|")[1],
                }),
              )
            }
          >
            Send owner test template
          </button>
          <p>
            Use each business’s WhatsApp manual tab without Meta credentials. Opening a wa.me link
            does not send a message.
          </p>
        </section>
      )}
      <h4>Setup instructions</h4>
      <ol>
        {item.steps.map((step: string) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
      <div className="toolbar">
        {item.links.map((link: any) => (
          <a href={link.url} key={link.url} target="_blank" rel="noreferrer">
            {link.label} ↗
          </a>
        ))}
      </div>
      <p className="muted">
        {item.pricing}{" "}
        {item.pricingChecked
          ? `Checked ${item.pricingChecked}; verify your account before use.`
          : "Pricing/quota estimate not independently verified for your account."}
      </p>
    </details>
  );
}
export function Integrations({ state, act }: { state: any; act: any }) {
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [emailId, setEmailId] = useState("");
  const [code, setCode] = useState("");
  const [notifications, setNotifications] = useState(state.settings.notifications);
  const [emailConfirmed, setEmailConfirmed] = useState(false);
  const refresh = async () => setData(await api("/integrations"));
  useEffect(() => {
    void refresh().catch((e) => setError(e.message));
  }, []);
  const run = async (work: () => Promise<any>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const d = await work();
      setNotice(d?.detail ?? "Saved");
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const oauthId = new URLSearchParams(location.search).get("gmail_setup");
  return (
    <div className={busy ? "integrations busy" : "integrations"}>
      <h2>Settings → Integrations</h2>
      <p>{data?.precedence}</p>
      <p className="notice" role="status">
        {notice}
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {busy && <p>Checking connection or saving configuration…</p>}
      {oauthId && (
        <section className="panel">
          <p>
            Google authorization returned. Confirm this connection in your original owner session.
          </p>
          <button
            onClick={() =>
              run(async () => {
                const d = await api("/integrations/gmail/oauth/complete", "POST", { id: oauthId });
                history.replaceState(null, "", "/");
                return d;
              })
            }
          >
            Complete Gmail connection
          </button>
        </section>
      )}
      {data?.integrations.map((item: any) => (
        <IntegrationCard
          key={`${item.id}:${item.revision}`}
          item={{...item,verifiedEmail:data.verifiedEmail}}
          refresh={refresh}
          run={run}
        />
      ))}
      <section className="panel">
        <h3>Owner email verification & test</h3>
        <p>
          Test mail is sent only to your verified owner mailbox. These explicit operator tests are
          independent of prospect dry-run controls.
        </p>
        <label className="check">
          <input
            type="checkbox"
            checked={emailConfirmed}
            onChange={(e) => setEmailConfirmed(e.target.checked)}
          />
          I request a verification email to my configured Reply-To or a test email to my verified
          owner mailbox.
        </label>
        <button
          disabled={!emailConfirmed}
          onClick={() =>
            run(async () => {
              const d = await api("/integrations/email/verify/start", "POST", {
                confirmation: "SEND OWNER VERIFICATION EMAIL",
              });
              setEmailId(d.id);
              return d;
            })
          }
        >
          Send owner verification code
        </button>
        {emailId && (
          <>
            <label>
              Code from your inbox
              <input
                autoComplete="one-time-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
              />
            </label>
            <button
              onClick={() =>
                run(() => api("/integrations/email/verify/confirm", "POST", { id: emailId, code }))
              }
            >
              Confirm mailbox
            </button>
          </>
        )}
        <button
          disabled={!data?.verifiedEmail || !emailConfirmed}
          onClick={() =>
            run(() =>
              api("/integrations/email/test-send", "POST", {
                confirmation: "SEND TEST TO VERIFIED OWNER",
              }),
            )
          }
        >
          Send test to verified owner
        </button>
      </section>
      <section className="panel">
        <h3>Telegram notification preferences</h3>
        <label className="check">
          <input
            type="checkbox"
            checked={notifications.enabled}
            onChange={(e) => setNotifications({ ...notifications, enabled: e.target.checked })}
          />
          Enable notifications
        </label>
        <label>
          Minimum lead score
          <input
            type="number"
            min={0}
            max={100}
            value={notifications.minLeadScore}
            onChange={(e) =>
              setNotifications({ ...notifications, minLeadScore: Number(e.target.value) })
            }
          />
        </label>
        <label>
          Digest interval in minutes (0 = immediate)
          <input
            type="number"
            min={0}
            max={1440}
            value={notifications.frequencyMinutes}
            onChange={(e) =>
              setNotifications({ ...notifications, frequencyMinutes: Number(e.target.value) })
            }
          />
        </label>
        {Object.entries(notifications.events).map(([name, enabled]) => (
          <label className="check" key={name}>
            <input
              type="checkbox"
              checked={!!enabled}
              onChange={(e) =>
                setNotifications({
                  ...notifications,
                  events: { ...notifications.events, [name]: e.target.checked },
                })
              }
            />
            {name.replaceAll("_", " ")}
          </label>
        ))}
        <button
          onClick={() =>
            act(
              () => api("/settings", "PUT", { notifications }),
              "Notification preferences saved",
            )
          }
        >
          Save notification preferences
        </button>
      </section>
    </div>
  );
}
