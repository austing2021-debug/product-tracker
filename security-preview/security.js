/* Product Tracker V2 candidate: pure validation and revision utilities. */
(function(root,factory){const api=factory();if(typeof module==="object"&&module.exports)module.exports=api;else root.TrackerSecurity=api;})(globalThis,function(){
"use strict";
const MAX_BYTES=2*1024*1024,MAX_IMAGE=512*1024,MAX_QTY=1000000;
const EMPTY=()=>({items:[],shopping:[],settings:{remindDays:30}});
const str=(v,max=2048)=>{if(v==null)return "";if(typeof v!=="string"&&typeof v!=="number")throw Error("欄位格式錯誤");v=String(v);if(v.length>max)throw Error("欄位過長");return v;};
const qty=v=>{const n=Number(v??0);if(!Number.isSafeInteger(n)||n<0||n>MAX_QTY)throw Error("數量格式錯誤");return n;};
const nonneg=v=>{if(v===""||v==null)return "";const n=Number(v);if(!Number.isFinite(n)||n<0||n>1e9)throw Error("金額格式錯誤");return n;};
const date=v=>{v=str(v,32);if(!v)return "";if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v+"T00:00:00Z"))||new Date(v+"T00:00:00Z").toISOString().slice(0,10)!==v)throw Error("日期格式錯誤");return v;};
const id=v=>{v=str(v,128);if(!/^[a-zA-Z0-9_-]+$/.test(v))throw Error("資料識別碼格式錯誤");return v;};
function safeUrl(value,image=false){
 if(typeof value!=="string"||value.length>MAX_IMAGE*1.5)return "";
 const raw=value.trim();
 if(image&&/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(raw)&&raw.length<=MAX_IMAGE)return raw;
 if(raw.length>4096||/[\u0000-\u0020\u007f]/.test(raw))return "";
 try{const u=new URL(raw.replace(/^http:\/\//i,"https://"));return u.protocol==="https:"&&!u.username&&!u.password?u.href:"";}catch{return "";}
}
function normalizeHistory(h){
 if(!h||typeof h!=="object")throw Error("價格紀錄格式錯誤");
 const price=nonneg(h.price);if(price===""||price<=0)throw Error("價格需大於 0");
 let packCount=null,unitPrice=null;
 if(h.packCount!=null&&h.packCount!==""){packCount=qty(h.packCount);if(packCount<1)throw Error("包裝數量錯誤");unitPrice=price/packCount;}
 return {id:id(h.id),price,source:str(h.source,256),date:date(h.date),url:safeUrl(h.url||""),packCount,unitPrice,priceBasis:packCount?"package":"unknown"};
}
function batchList(i){
 if(!Array.isArray(i.batches)){
  const q=qty(i.qty),expiry=date(i.expiry);
  return q>0?[{id:"legacy-"+id(i.id),qty:q,date:date(i.buyDate),expiry}]:[];
 }
 if(i.batches.length>1000)throw Error("批次過多");
 const seen=new Set();
 return i.batches.map((b,index)=>{if(!b||typeof b!=="object")throw Error("批次格式錯誤");const x={id:b.id?id(b.id):"legacy-"+index,qty:qty(b.qty),date:date(b.date),expiry:date(b.expiry)};if(seen.has(x.id))throw Error("重複批次識別碼");seen.add(x.id);return x;});
}
function totalQty(i){return Array.isArray(i.batches)?i.batches.reduce((a,b)=>a+qty(b.qty),0):qty(i.qty);}
function nearestExpiry(i){if(Array.isArray(i.batches))return i.batches.filter(b=>qty(b.qty)>0&&b.expiry).map(b=>date(b.expiry)).sort()[0]||"";return qty(i.qty)>0?date(i.expiry):"";}
function derive(i){i.qty=totalQty(i);i.expiry=nearestExpiry(i);return i;}
function validate(raw){
 if(!raw||typeof raw!=="object"||!Array.isArray(raw.items))throw Error("商品資料格式錯誤");
 if(new TextEncoder().encode(JSON.stringify(raw)).length>MAX_BYTES)throw Error("資料已超過 2 MiB，請先匯出備份並縮小照片");
 if(raw.items.length>10000||((raw.shopping||[]).length>10000))throw Error("記錄太多");
 const seenItems=new Set(),seenShop=new Set();
 const items=raw.items.map(i=>{
  if(!i||typeof i!=="object")throw Error("商品格式錯誤");
  const out={id:id(i.id),name:str(i.name,256),createdAt:(Number.isFinite(Number(i.createdAt))?Number(i.createdAt):0),qty:qty(i.qty),price:nonneg(i.price),priceBasis:i.priceBasis==="unit"?"unit":"unknown",image:safeUrl(i.image||"",true),productUrl:safeUrl(i.productUrl||""),expiry:date(i.expiry),buyDate:date(i.buyDate),mfgDate:date(i.mfgDate),lowStock:i.lowStock===""||i.lowStock==null?"":qty(i.lowStock)};
  if(!out.name.trim()||seenItems.has(out.id))throw Error("商品名稱空白或識別碼重複");seenItems.add(out.id);
  for(const k of ["barcode","category","brand","manufacturer","origin","shelfLife","store","spec","unit","location","note"])out[k]=str(i[k],k==="note"?8192:512);
  if(i.batches!=null&&!Array.isArray(i.batches))throw Error("批次格式錯誤");
  if(Array.isArray(i.batches)&&i.batches.length===0&&qty(i.qty)>0)throw Error("舊資料存在無批次但有庫存的歧義，請先保留原檔並確認");
  out.batches=batchList(i);out.priceHistory=(Array.isArray(i.priceHistory)?i.priceHistory:[]).map(normalizeHistory);
  const hist=new Set();for(const h of out.priceHistory){if(hist.has(h.id))throw Error("價格紀錄識別碼重複");hist.add(h.id);}
  return derive(out);
 });
 const shopping=(Array.isArray(raw.shopping)?raw.shopping:[]).map(x=>{if(!x||typeof x!=="object")throw Error("購物清單格式錯誤");const o={id:id(x.id),itemId:x.itemId?id(x.itemId):"",name:str(x.name,256),qty:qty(x.qty),estPrice:nonneg(x.estPrice),channel:str(x.channel,256),checked:x.checked===true};if(o.qty<1||!o.name.trim()||seenShop.has(o.id))throw Error("購物清單識別碼或數量錯誤");seenShop.add(o.id);return o;});
 const settings={remindDays:[7,14,30,60].includes(Number(raw.settings?.remindDays))?Number(raw.settings.remindDays):30};
 const result={items,shopping,settings};
 if(typeof raw.updated_at==="string")result.updated_at=str(raw.updated_at,64);
 if(new TextEncoder().encode(JSON.stringify(result)).length>MAX_BYTES)throw Error("資料已超過 2 MiB");
 return result;
}
function key(user,household){if(!user||!household)throw Error("未建立合法的家庭範圍");return "productTracker.v2preview.data."+id(user)+"."+id(household);}
function unpack(value){if(!value)return null;const x=JSON.parse(value);if(!Number.isSafeInteger(x.revision)||x.revision<0||typeof x.dirty!=="boolean")throw Error("本機同步資料格式錯誤");return {...x,state:validate(x.state)};}
function chooseInitial(remote,cache){const r=validate(remote.data);if(!Number.isSafeInteger(Number(remote.revision))||Number(remote.revision)<0)throw Error("雲端版本錯誤");const revision=Number(remote.revision);if(cache?.dirty)return {state:cache.state,revision:cache.revision,dirty:true,conflict:cache.revision!==revision};return {state:r,revision,dirty:false,conflict:false};}
function afterSave(result,ctx,editCount){if(!result||result.ok!==true)return {conflict:true,dirty:true};const revision=Number(result.revision);if(!Number.isSafeInteger(revision)||revision!==ctx.revision+1)throw Error("同步版本不一致");return {revision,dirty:editCount!==ctx.sentEditCount,conflict:false};}
const unitPrice=h=>h?.priceBasis==="package"&&Number.isFinite(Number(h.unitPrice))&&Number(h.unitPrice)>0?Number(h.unitPrice):null;
const csvCell=v=>{let s=String(v??"");if(/^[\t\r\n ]*[=+@-]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';};
return {EMPTY,MAX_BYTES,MAX_IMAGE,safeUrl,validate,totalQty,nearestExpiry,derive,key,unpack,chooseInitial,afterSave,unitPrice,csvCell};
});
