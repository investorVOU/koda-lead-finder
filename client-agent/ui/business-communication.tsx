import React,{useEffect,useState} from "react";
import{api}from"./api";
export function BusinessCommunication({lead,progress=false}:{lead:any;progress?:boolean}){
 const[data,setData]=useState<any>(null),[error,setError]=useState(""),[notice,setNotice]=useState("");
 useEffect(()=>{let active=true;const load=()=>api(`/leads/${lead.id}/communication`).then(value=>{if(active){setData(value);setError("");}}).catch(e=>{if(active)setError(e.message);});void load();const timer=setInterval(()=>void load(),10000);return()=>{active=false;clearInterval(timer);};},[lead.id]);
 if(!data)return <section className="panel"><p>{error||"Loading communication details…"}</p></section>;
 const copy=async(value:string)=>{try{await navigator.clipboard.writeText(value);setNotice("Copied");}catch{setError("Clipboard unavailable; select and copy the prepared text.");}};
 const emails=data.contacts.filter((ct:any)=>ct.channel==="email");
 return <section className="panel communication-progress">
  <h3>{progress?"Communication progress & sending checks":"Email · prepared from business research"}</h3>
  {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
  {progress?<>
   <p>{data.summary}</p>
   <div className="progress-checks">{data.gates.map((gate:any)=><div key={gate.name} className="finding"><strong>{gate.passed?"✓":"○"} {gate.name}</strong><p>{gate.detail}</p></div>)}</div>
   <h4>Discovery & research</h4><p>Discovered: {new Date(data.research.discoveredAt).toLocaleString()} · Website audits: {data.research.audits} · AI analysis: {data.research.analysis}</p><p>Contact extraction: {data.research.scraping?.state??"pending"} — {data.research.scraping?.reason??"Waiting for the extraction worker"}</p><a href={data.research.source} target="_blank" rel="noreferrer">Discovery source</a>
   <h4>Contacts</h4>{data.contacts.map((ct:any)=><p key={ct.id}><strong>{ct.channel}: {ct.address}</strong><small>{ct.eligibility.reason} · DNS: {ct.validation?.mxStatus??"not checked"}; mailbox existence remains unverified.</small></p>)}
   <h4>Queue jobs & recent errors</h4><div className="table-wrap"><table><thead><tr><th>Task</th><th>State / attempts</th><th>Scheduled</th><th>Reason</th></tr></thead><tbody>{data.jobs.map((job:any)=><tr key={job.id}><td>{job.kind}</td><td>{job.state} · {job.attempts}</td><td>{new Date(job.run_at).toLocaleString()}</td><td>{job.last_error||"No recorded error"}</td></tr>)}</tbody></table></div>{!data.jobs.length&&<p>No queued work recorded for this business.</p>}
   <h4>Messages, provider submissions & replies</h4>{data.messages.map((m:any)=><div className="finding" key={m.id}><strong>{m.channel} · {m.direction} · {m.status}</strong><p>{m.blockedReason||"No recorded sending block"}</p><small>{m.provider??"Provider not assigned"} · created {new Date(m.createdAt).toLocaleString()}{m.sentAt?` · accepted ${new Date(m.sentAt).toLocaleString()}`:""}</small></div>)}{!data.messages.length&&<p>No message has been prepared or submitted yet. Check qualification, contact eligibility and AI queue capacity above.</p>}
   <h4>Today's usage</h4>{data.budgets.map((b:any)=><p key={b.kind}>{b.kind}: {b.amount}</p>)}
  </>:<>
   <p>Open your mail app with a prefilled message, or request agent preparation and sending checks. Opening an email app does not send a message.</p>
   <label className="field">Subject<input readOnly value={data.subject}/></label><label className="field">Prepared message<textarea readOnly rows={12} value={data.text}/></label>
   <div className="toolbar"><button onClick={()=>void copy(data.subject)}>Copy subject</button><button onClick={()=>void copy(data.text)}>Copy message</button><button className="email-button" onClick={()=>void api(`/leads/${lead.id}/send-mail`,"POST",{}).then(()=>setNotice("Agent preparation queued. Provider configuration, recipient validation, suppression, daily limits and live-operation checks apply.")).catch(e=>setError(e.message))}>Prepare & check agent email</button></div>
   {!emails.length&&<p>No business email extracted yet. Open Communication progress to inspect discovery and extraction.</p>}
   {emails.map((ct:any)=><div className="finding" key={ct.id}><strong>{ct.address}</strong><p>{ct.eligibility.reason}</p><div className="toolbar"><button onClick={()=>void copy(ct.address)}>Copy email</button>{ct.eligibility.allowed&&<a className="button email-button" href={`mailto:${encodeURIComponent(ct.address)}?subject=${encodeURIComponent(data.subject)}&body=${encodeURIComponent(data.text)}`}>✉ Open email app</a>}</div></div>)}
  </>}
 </section>;
}
