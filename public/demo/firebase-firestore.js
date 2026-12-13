// Demo database: the made-up data in seed.js, with dates moved to "now", kept in this browser's storage.
import seed from './seed.js';
const KEY='vrcDemoStore',DAY='vrcDemoDay';
const pad=n=>String(n).padStart(2,'0'),ds=d=>`${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
const today=new Date();today.setHours(12,0,0,0);
const add=n=>{const d=new Date(today);d.setDate(d.getDate()+n);return d};
const monday=add(-((today.getDay()+6)%7));
const wk=(w,dw)=>{const d=new Date(monday);d.setDate(d.getDate()+7*w+dw);return d};
const y0=today.getMonth()>=9?today.getFullYear():today.getFullYear()-1;
const T={'@SEASON':`${y0}/${pad((y0+1)%100)}`,'@SID':`${y0}-${pad((y0+1)%100)}`,'@SS':`${y0}-10-01`,'@SE':`${y0+1}-09-30`};
const fix=s=>s.replace(/@SEASON|@SID|@SS|@SE/g,m=>T[m]).replace(/@K(-?\d+):(\d)/g,(m,w,d)=>ds(wk(+w,+d)).replace(/-/g,'')).replace(/@Y(-?\d+)/g,(m,n)=>ds(add(+n)));
const val=v=>{if(typeof v!=='string')return v;let m;
  if((m=v.match(/^@D([+-]\d+)$/)))return ds(add(+m[1]));if((m=v.match(/^@T([+-]\d+)$/)))return add(+m[1]).toISOString();
  if((m=v.match(/^@W(-?\d+):(\d)$/)))return ds(wk(+m[1],+m[2]));return fix(v)};
const walk=o=>Array.isArray(o)?o.map(walk):o&&typeof o==='object'?Object.fromEntries(Object.entries(o).map(([k,v])=>[fix(k),walk(v)])):val(o);
function fresh(){const s={};for(const [k,v] of Object.entries(seed))s[fix(k)]=walk(v);return s}
let store=null;
// a new seed.js (new demo data after an update) replaces the stored copy straight away – no ↺ Reset needed
const VER='vrcDemoSeed',sv=(t=>{let h=5381;for(let i=0;i<t.length;i++)h=(h*33^t.charCodeAt(i))>>>0;return h.toString(36)})(JSON.stringify(seed));
try{const d=localStorage.getItem(DAY);if(d&&(Date.now()-+d)<2*864e5&&localStorage.getItem(VER)===sv)store=JSON.parse(localStorage.getItem(KEY)||'null')}catch(e){}
if(!store){store=fresh();try{localStorage.setItem(DAY,String(Date.now()));localStorage.setItem(VER,sv);localStorage.removeItem(KEY)}catch(e){}}
let saveT=null;const save=()=>{clearTimeout(saveT);saveT=setTimeout(()=>{try{localStorage.setItem(KEY,JSON.stringify(store))}catch(e){}},300)};
window.__demoReset=()=>{try{localStorage.removeItem(KEY);localStorage.removeItem(DAY);localStorage.removeItem(VER)}catch(e){}location.reload()};
const listeners=new Set();let seq=0;
const segs=(base,parts)=>[...(base&&base.path?base.path.split('/'):[]),...parts.flatMap(p=>String(p).split('/'))];
const mkRef=path=>{const p=path.split('/');return p.length%2===0?{type:'doc',path,id:p[p.length-1]}:{type:'col',path,id:p[p.length-1]}};
export function initializeFirestore(){return {path:''}}
export const persistentLocalCache=()=>undefined,persistentMultipleTabManager=()=>undefined,terminate=async()=>{},clearIndexedDbPersistence=async()=>{};
export function doc(base,...parts){if(base.type==='col'&&parts.length===0)return mkRef(base.path+'/demo'+Date.now().toString(36)+(++seq));return mkRef(segs(base,parts).join('/'))}
export function collection(base,...parts){return mkRef(segs(base,parts).join('/'))}
export function where(f,op,v){return {f,op,v}}export const orderBy=()=>null,limit=()=>null;
export function query(q,...c){return {...q,filters:[...(q.filters||[]),...c.filter(x=>x&&x.f)]}}
const copy=v=>v===undefined?undefined:JSON.parse(JSON.stringify(v));
const snapD=r=>({id:r.id,ref:r,exists:()=>store[r.path]!==undefined,data:()=>copy(store[r.path]),metadata:{fromCache:false,hasPendingWrites:false}});
const ok=(d,f)=>{const x=d&&d[f.f];return f.op==='=='?x===f.v:f.op==='array-contains'?Array.isArray(x)&&x.includes(f.v):f.op==='in'?f.v.includes(x):true};
const inCol=c=>Object.keys(store).filter(k=>k.slice(0,k.lastIndexOf('/'))===c.path&&(c.filters||[]).every(f=>ok(store[k],f))).sort();
const snapQ=c=>{const docs=inCol(c).map(k=>snapD(mkRef(k)));return {docs,size:docs.length,empty:!docs.length,metadata:{fromCache:false},docChanges:()=>[]}};
const notify=()=>{save();setTimeout(()=>listeners.forEach(l=>l()),0)};
export async function getDoc(r){return snapD(r)}
export async function getDocs(c){return snapQ(c)}
// like Firestore: set(…, {merge:true}) merges nested maps too
const deepMerge=(a,b)=>{const o={...a};for(const [k,v] of Object.entries(b))o[k]=v&&typeof v==='object'&&!Array.isArray(v)&&a[k]&&typeof a[k]==='object'&&!Array.isArray(a[k])?deepMerge(a[k],v):v;return o};
export async function setDoc(r,d,o){store[r.path]=o&&o.merge?deepMerge(store[r.path]||{},copy(d)):copy(d);notify()}
export async function updateDoc(r,d){if(store[r.path]===undefined){const e=new Error('No document');e.code='not-found';throw e}
  for(const [k,v] of Object.entries(copy(d))){const ks=k.split('.');let o=store[r.path];ks.slice(0,-1).forEach(x=>{o=o[x]=(o[x]&&typeof o[x]==='object')?o[x]:{}});o[ks[ks.length-1]]=v}notify()}
export async function deleteDoc(r){delete store[r.path];notify()}
export async function addDoc(c,d){const r=doc(c);await setDoc(r,d);return r}
export function onSnapshot(r,next,err){if(next&&typeof next==='object'&&!next.call){next=err;err=arguments[3]}const fire=()=>{try{next(r.type==='doc'?snapD(r):snapQ(r))}catch(e){err&&err(e)}};listeners.add(fire);setTimeout(fire,0);return()=>listeners.delete(fire)}
