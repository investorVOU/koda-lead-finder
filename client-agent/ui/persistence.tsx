import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";

type SaveState = "Saved" | "Unsaved changes" | "Saving" | "Save failed";
const pending = new Set<() => Promise<unknown>>();
export async function flushPendingForms() { await Promise.all([...pending].map(save=>save())); }
export function changedFields(before: any,after: any): any {
  if (JSON.stringify(before)===JSON.stringify(after)) return undefined;
  if (!before || !after || Array.isArray(after) || typeof after!=="object") return after;
  const patch: any={};
  for (const key of Object.keys(after)) { const value=changedFields(before[key],after[key]);if(value!==undefined) patch[key]=value; }
  return patch;
}
function merge(before: any,patch: any): any {
  if(!patch || typeof patch!=="object" || Array.isArray(patch))return patch;
  return {...before,...Object.fromEntries(Object.entries(patch).map(([key,value])=>[key,merge(before?.[key],value)]))};
}
function expectedFields(before:any,patch:any):any {
  if(!patch||typeof patch!=="object"||Array.isArray(patch))return before;
  return Object.fromEntries(Object.keys(patch).map(key=>[key,expectedFields(before?.[key],patch[key])]));
}
// Hydrate only fields which are not locally edited. Polling can never discard a draft.
export function useConfiguration<T>(initial:T,path:string,autosave=true,method="PUT") {
  const [value,setValue]=useState(initial),[status,setStatus]=useState<SaveState>("Saved"),[error,setError]=useState("");
  const baseline=useRef(initial),current=useRef(initial),flight=useRef<Promise<any> | null>(null);
  const incoming=useRef(JSON.stringify(initial));
  const set=useCallback((next:T | ((before:T)=>T))=>{
    current.current=typeof next==="function" ? (next as (v:T)=>T)(current.current) : next;
    setValue(current.current);setStatus("Unsaved changes");setError("");
  },[]);
  useEffect(()=>{
    if(incoming.current===JSON.stringify(initial))return;
    incoming.current=JSON.stringify(initial);
    const edits=changedFields(baseline.current,current.current);
    baseline.current=initial;
    current.current=edits===undefined ? initial : merge(initial,edits);
    setValue(current.current);
  },[initial]);
  const save=useCallback(async()=>{
    while(flight.current) { await flight.current; }
    const patch=changedFields(baseline.current,current.current);
    if(patch===undefined) {setStatus("Saved");return;}
    const submitted=current.current;
    setStatus("Saving");
    const body=["/settings","/profile"].includes(path)?{...patch,_expected:expectedFields(baseline.current,patch)}:patch;
    const request=api(path,method,body).then(saved=>{
      const newer=changedFields(submitted,current.current);
      baseline.current=saved;
      current.current=newer===undefined ? saved : merge(saved,newer);
      setValue(current.current);setStatus(newer===undefined ? "Saved" : "Unsaved changes");setError("");
    }).catch(e=>{setStatus("Save failed");setError(e.message);throw e;}).finally(()=>{flight.current=null;});
    flight.current=request;await request;
  },[path,method]);
  useEffect(()=>{
    const handler=()=>save();pending.add(handler);
    return ()=>{pending.delete(handler);void save().catch(()=>{});};
  },[save]);
  useEffect(()=>{
    if(!autosave || status!=="Unsaved changes")return;
    const timer=setTimeout(()=>void save().catch(()=>{}),900);return()=>clearTimeout(timer);
  },[value,status,save,autosave]);
  useEffect(()=>{
    const handler=(event:BeforeUnloadEvent)=>{if(changedFields(baseline.current,current.current)!==undefined){event.preventDefault();}};
    window.addEventListener("beforeunload",handler);return()=>window.removeEventListener("beforeunload",handler);
  },[]);
  return {value,set,status,error,save};
}
export function SaveIndicator({form}:{form:{status:string;error:string;save:()=>Promise<unknown>}}) {
  return <span role="status" className={`save-indicator ${form.status==="Save failed" ? "error" : ""}`}>{form.status}{form.error && `: ${form.error}`}{form.status==="Save failed" && <button onClick={()=>void form.save().catch(()=>{})}>Retry save</button>}</span>;
}
export function useFormDraft(key:string,initial:any) {
  const [loaded,setLoaded]=useState(false),[error,setError]=useState("");
  const [seed,setSeed]=useState(initial);
  const revision=useRef(0);
  const [value,setValue]=useState(initial),[status,setStatus]=useState<SaveState>("Saved");
  const current=useRef(value),baseline=useRef(initial),flight=useRef<Promise<unknown> | null>(null);
  current.current=value;
  useEffect(()=>{
    let active=true;setLoaded(false);
    api(`/form-drafts/${key}`).then(data=>{if(active){const next=data.value ?? initial;revision.current=data.revision;baseline.current=next;current.current=next;setValue(next);setSeed(next);setLoaded(true);setStatus("Saved");}}).catch(e=>{if(active)setError(e.message);});
    return()=>{active=false;};
  },[key]); // initial is a fallback only; it is never saved before hydration.
  const save=useCallback(async()=>{
    if(!loaded)return;
    while(flight.current)await flight.current;
    if(JSON.stringify(current.current)===JSON.stringify(baseline.current))return;
    const submitted=current.current;setStatus("Saving");
    const request=api(`/form-drafts/${key}`,"PUT",{value:submitted,revision:revision.current}).then(data=>{revision.current=data.revision;baseline.current=submitted;setStatus(JSON.stringify(current.current)===JSON.stringify(submitted)?"Saved":"Unsaved changes");setError("");}).catch(e=>{setStatus("Save failed");setError(e.message);throw e;}).finally(()=>{flight.current=null;});flight.current=request;await request;
  },[loaded,key]);
  useEffect(()=>{if(!loaded)return;pending.add(save);return()=>{pending.delete(save);void save().catch(()=>{});};},[save,loaded]);
  useEffect(()=>{
    if(!loaded || JSON.stringify(value)===JSON.stringify(baseline.current))return;
    setStatus("Unsaved changes");const timer=setTimeout(()=>void save().catch(()=>{}),900);return()=>clearTimeout(timer);
  },[value,loaded,save]);
  return {value,set:setValue,loaded,status,error,save,seed};
}
