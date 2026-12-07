import React,{useCallback,useEffect,useState}from"react";
import{api}from"./api";
import{BusinessCommunication}from"./business-communication";
const views=[['pending','To be sent'],['queued','Queued & scheduled'],['blocked','Blocked / failed'],['sent','Sent'],['all','All businesses']];
export function BusinessMail(){
 const[data,setData]=useState<any>(null),[error,setError]=useState(""),[view,setView]=useState("pending"),[search,setSearch]=useState(""),[offset,setOffset]=useState(0),[selected,setSelected]=useState<any>(null),[tab,setTab]=useState("email");
 const load=useCallback(()=>api(`/outreach/emails?${new URLSearchParams({view,search,offset:String(offset)})}`).then(value=>{setData(value);setError("");}).catch(e=>setError(e.message)),[view,search,offset]);
 useEffect(()=>{void load();const timer=setInterval(()=>void load(),10000);return()=>clearInterval(timer);},[load]);
 const open=(business:any,details="email")=>{setSelected(business);setTab(details);window.scrollTo({top:0,behavior:"auto"});};
 if(selected)return <div className="business-mail"><button onClick={()=>setSelected(null)}>← Back to business emails</button><section className="detail-title"><div><h2>{selected.name}</h2><p>{selected.country} · {selected.industry}</p></div><span className="badge">{selected.display_status}</span></section><div className="tabs"><button className={tab==="email"?"active":""} onClick={()=>setTab("email")}>Prepared email</button><button className={tab==="progress"?"active":""} onClick={()=>setTab("progress")}>Why it hasn't sent</button></div><BusinessCommunication key={`${selected.id}:${tab}`} lead={selected} progress={tab==="progress"}/></div>;
 return <div className="business-mail">
  <section className="panel"><div className="panel-title"><div><p className="eyebrow">BUSINESS OUTREACH</p><h2>Emails to businesses</h2><p className="muted">Prepared outreach, queued sends and sending blocks for your discovered prospects.</p></div><button onClick={()=>void load()}>Refresh queue</button></div>
   <div className="metric-grid">{[['Queued',data?.counts.queued],['Prepared',data?.counts.prepared],['Accepted by provider',data?.counts.sent],['Failed / uncertain',data?.counts.failed]].map(([label,value])=><div className="metric" key={String(label)}><p>{label}</p><strong>{value??'—'}</strong></div>)}</div>
   <div className="tabs">{views.map(([key,label])=><button key={key} className={view===key?'active':''} onClick={()=>{setView(key);setOffset(0);}}>{label}</button>)}</div>
   <input className="business-mail-search" aria-label="Search business outreach" placeholder="Search business, industry or recipient" value={search} onChange={e=>{setSearch(e.target.value);setOffset(0);}}/>
  </section>
  {error&&<p className="banner error" role="alert">{error}</p>}
  <section className="panel"><h3>{views.find(([key])=>key===view)?.[1]} · {data?.total??0} businesses</h3><div className="table-wrap"><table><thead><tr><th>Business</th><th>Recipient / subject</th><th>Email status</th><th>Next step / blocker</th><th>Actions</th></tr></thead><tbody>{data?.businesses.map((business:any)=><tr key={business.id}><td><button className="text business-link" onClick={()=>open(business)}>{business.name}</button><small>{business.country} · {business.industry}</small></td><td>{business.recipient||'Email discovery pending'}<small>{business.subject||'Personalized message not prepared yet'}</small></td><td><span className="badge">{business.display_status}</span><small>Delivery via {business.provider}</small>{business.scheduled_at&&<small>{new Date(business.scheduled_at).toLocaleString()}</small>}</td><td>{business.next_step}{business.next_attempt&&<small>Next worker attempt: {new Date(business.next_attempt).toLocaleString()}</small>}</td><td><div className="toolbar"><button className="email-button" onClick={()=>open(business)}>View email</button><button onClick={()=>open(business,'progress')}>Why hasn't it sent?</button></div></td></tr>)}</tbody></table></div>
   {!data&&!error&&<p>Loading business outreach…</p>}{data&&!data.businesses.length&&<p>No business emails match this view. Discovery and qualification feed this queue automatically.</p>}
   <div className="toolbar"><button disabled={!offset} onClick={()=>setOffset(Math.max(0,offset-100))}>Previous</button><span className="muted">{data?.total?`${offset+1}–${Math.min(offset+100,data.total)} of ${data.total}`:'0 businesses'}</span><button disabled={!data||offset+100>=data.total} onClick={()=>setOffset(offset+100)}>Next</button></div>
  </section>
 </div>;
}
