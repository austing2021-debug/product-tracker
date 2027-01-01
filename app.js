"use strict";
/* ===== 常數與狀態 ===== */
const CFG = window.PRODUCT_TRACKER_CONFIG || {};
/* ===== Auth + per-user/household cache + optimistic concurrency ===== */
const DEFAULT_CATEGORIES=["食品","飲料","日用品","清潔","藥品保健","其他"];
const SEC = window.TrackerSecurity;
const LS_PREFIX = "productTracker.v2.data.";
let state = SEC.EMPTY();
let authClient = null, authUser = null, ctx = null, selectionRun = 0, authRun = 0;
let households = [], syncTimer = null, syncing = false, editCount = 0;
let pendingConflict = false, syncError = "", recoverDraft = null;
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g,
  c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const uid = () => crypto.randomUUID();
const todayStr = () => {
  const d = new Date();
  return d.getFullYear() + "-" + String(d.getMonth()+1).padStart(2,"0") +
         "-" + String(d.getDate()).padStart(2,"0");
};
const normalizeImageUrl = u => SEC.safeUrl(String(u || ""), true);
const safeLink = u => SEC.safeUrl(String(u || ""), false);
function toast(msg){const t=$("toast");t.textContent=String(msg);t.style.display="block";clearTimeout(t._h);t._h=setTimeout(()=>t.style.display="none",2600);}
function setSyncStatus(msg){$("syncStatus").textContent=msg;}
function showAuthError(msg){$("authError").textContent=msg||"";$("authError").hidden=!msg;}
function normalizeState(){state=SEC.validate(state);}
function remindDays(){return Number(state.settings?.remindDays)||30;}
function totalQty(i){return SEC.totalQty(i);}
function nearestExpiry(i){return SEC.nearestExpiry(i);}
function syncDerived(i){SEC.derive(i);}
function isLow(i){return i.lowStock!==""&&i.lowStock!=null&&totalQty(i)<=Number(i.lowStock);}
function cacheKey(c=ctx){return SEC.key(c.userId,c.householdId);}
function saveLocal(){
 if(!ctx)return false;
 try{localStorage.setItem(cacheKey(),JSON.stringify({state,dirty:ctx.dirty,revision:ctx.revision}));return true;}
 catch(e){syncError="本機儲存空間不足：請先匯出 JSON，保持此頁開啟";setSyncStatus(syncError);return false;}
}
function refreshSyncStatus(){
 if(!ctx){setSyncStatus(authUser?"請選擇有權限的家庭":"登入後使用");return;}
 if(pendingConflict){setSyncStatus("同步衝突：請至設定下載草稿並處理");return;}
 if(syncError){setSyncStatus(syncError);return;}
 if(!navigator.onLine){setSyncStatus(ctx.dirty?"離線修改尚未上傳":"離線中");return;}
 setSyncStatus(syncing?"同步中…":ctx.dirty?"等待同步":"已同步 · 版本 "+ctx.revision);
}
function setConflict(x){
 pendingConflict=x;
 $("syncConflictBox").hidden=!x;
 $("settingsMsg").textContent=x?"本機草稿與雲端版本皆保留，未覆蓋。":"";
 refreshSyncStatus();
}
function touch(){
 if(!ctx)throw Error("登入後才能修改家庭資料");
 ctx.dirty=true;editCount++;
 // Preserve the draft even if size/shape validation fails; no upload occurs until fixed.
 saveLocal();scheduleSync();
}
async function rpc(name,args={}){
 if(!authClient||!authUser)throw Error("尚未登入");
 const {data,error}=await authClient.rpc(name,args);
 if(error){const e=Error(error.message||"同步失敗");e.code=error.code;throw e;}
 return data;
}
function scheduleSync(){
 refreshSyncStatus();if(!ctx||pendingConflict||!navigator.onLine)return;
 clearTimeout(syncTimer);syncTimer=setTimeout(()=>void syncNow(),1000);
}
function updateUi(){
 $("familyName").textContent=ctx?String(ctx.name||"我的家庭")+" · 帳號與家庭":"家庭同步";
 $("accountOptions").open=!ctx;
 $("privateMain").hidden=!ctx;$("privateNav").hidden=!ctx;
 $("btnGoogleLogin").hidden=Boolean(authUser);$("btnSignOut").hidden=!authUser;$("householdControls").hidden=!authUser;
 $("sessionLabel").textContent=authUser?("已登入 "+(authUser.email||"Google 帳號")+"｜"+(ctx?ctx.name:"請選擇家庭")):"請使用 Google 帳號登入";
 if(ctx){$("remindDaysSelect").value=String(remindDays());$("btnInviteMember").disabled=ctx.role!=="owner";$("memberActions").hidden=ctx.role!=="owner";renderAll();}
}
function lockPrivate(){
 selectionRun++;clearTimeout(syncTimer);ctx=null;state=SEC.EMPTY();editCount++;syncing=false;syncError="";setConflict(false);
 for(const d of document.querySelectorAll("dialog[open]"))d.close();
 $("packAuto").checked=false;$("filterTools").hidden=true;$("filtersBtn").setAttribute("aria-expanded","false");$("priorityCard").open=false;stopScan();clearForm();$("editForm").reset();$("shopForm").reset();$("lookupMsg").textContent="";$("lookupLinks").textContent="";$("searchInput").value="";$("filterStatus").value="";$("p-price").value="";$("p-source").value="";$("p-url").value="";switchView("home");
 $("priceHistory").textContent="";$("autoPriceResults").textContent="";$("batchResults").textContent="";$("overviewList").textContent="";$("batchEditor").textContent="";
 for(const p of ["e","f"]){$(p+"-nameResults").textContent="";$(p+"-imagePreview").textContent="";$(p+"-searchMsg").textContent="";}
 $("inviteResult").textContent="";$("inviteResult").hidden=true;$("memberList").replaceChildren();$("memberActions").hidden=true;$("btnRecoverDraft").hidden=true;recoverDraft=null;
 priceItemId=null;currentOffers=[];batchLowest=[];nameCandidates={f:[],e:[]};
 $("privateMain").hidden=true;$("privateNav").hidden=true;
 renderAll();refreshSyncStatus();
}
async function loadHouseholds(userId){
 const list=await rpc("tracker_list_households");
 if(!authUser||authUser.id!==userId)return false;
 households=Array.isArray(list)?list:[];
 const select=$("householdSelect");select.replaceChildren(new Option("請選擇家庭",""));
 for(const h of households)select.append(new Option(h.name,h.id));
 let prior="";
 try{prior=localStorage.getItem("productTracker.v2.selected."+userId)||""}catch{}
 if(households.some(x=>x.id===prior))await switchHousehold(prior);
 else if(households.length===1)await switchHousehold(households[0].id);
 else updateUi();
 return true;
}
async function switchHousehold(id){
 if(!authUser)return;
 const h=households.find(x=>x.id===id);if(!h){lockPrivate();updateUi();return;}
 if(ctx?.householdId===id)return;
 if(ctx?.dirty&&!saveLocal()){alert("目前的未同步草稿無法保存。請先匯出 JSON，避免遺失資料。");$("householdSelect").value=ctx.householdId;return;}
 const userId=authUser.id;lockPrivate();const token=selectionRun;setSyncStatus("正在驗證家庭權限…");
 try{
  const remote=await rpc("tracker_get_document",{p_household:id});
  if(!authUser||authUser.id!==userId||token!==selectionRun)return;
  let cache=null;
  try{cache=SEC.unpack(localStorage.getItem(SEC.key(userId,id)));}catch(e){recoverDraft={userId,householdId:id,raw:localStorage.getItem(SEC.key(userId,id))};$("btnRecoverDraft").hidden=false;throw Error("本機草稿需要修復或備份；尚未覆寫："+e.message)}
  const init=SEC.chooseInitial(remote,cache);
  state=init.state;ctx={userId,householdId:id,name:h.name,role:h.member_role,revision:init.revision,dirty:init.dirty};editCount++;
  $("householdSelect").value=id;try{localStorage.setItem("productTracker.v2.selected."+userId,id);}catch{}
  updateUi();setConflict(init.conflict);saveLocal();if(ctx.dirty&&!pendingConflict)scheduleSync();showAuthError("");
 }catch(e){if(token===selectionRun){showAuthError("家庭資料未開啟："+e.message);setSyncStatus("未開啟家庭資料");}}
}
async function syncNow(){
 if(!ctx||!navigator.onLine||pendingConflict)return;
 if(syncing){scheduleSync();return;}
 const c=ctx, sentEditCount=editCount;syncing=true;syncError="";refreshSyncStatus();
 try{
  if(c.dirty){
    const data=SEC.validate(state);
    const result=await rpc("tracker_cas_document",{p_household:c.householdId,p_expected_revision:c.revision,p_data:data});
    if(ctx!==c)return;
    const next=SEC.afterSave(result,{revision:c.revision,sentEditCount},editCount);
    if(next.conflict){setConflict(true);saveLocal();return;}
    c.revision=next.revision;c.dirty=next.dirty;
    if(!c.dirty&&result.updated_at)state.updated_at=result.updated_at;
    saveLocal();
  }else{
    const remote=await rpc("tracker_get_document",{p_household:c.householdId});
    if(ctx!==c||c.dirty||editCount!==sentEditCount)return;
    if(Number(remote.revision)!==c.revision){state=SEC.validate(remote.data);c.revision=Number(remote.revision);saveLocal();renderAll();}
  }
 }catch(e){
  if(ctx===c){if(e.code==="42501"||/access denied|authentication required|JWT expired/i.test(e.message)){saveLocal();lockPrivate();updateUi();showAuthError("已失去此家庭存取權；請重新選擇或登入。");}else{syncError="同步失敗：未刪除本機草稿。"+e.message;refreshSyncStatus();}}
 }finally{
  if(ctx===c){syncing=false;refreshSyncStatus();if(c.dirty&&editCount!==sentEditCount&&!pendingConflict&&!syncError)scheduleSync();}
 }
}
function downloadState(value, name){const blob=new Blob([JSON.stringify(value,null,2)],{type:"application/json"});const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);}
$("btnConflictExport").addEventListener("click",()=>downloadState(state,"product-tracker-conflict-"+todayStr()+".json"));
$("btnUseRemote").addEventListener("click",async()=>{
 if(!ctx||!pendingConflict||!confirm("請先下載本機草稿。採用雲端會捨棄這個裝置尚未同步的修改，確定？"))return;
 const c=ctx;try{const remote=await rpc("tracker_get_document",{p_household:c.householdId});if(ctx!==c||!pendingConflict)return;state=SEC.validate(remote.data);c.revision=Number(remote.revision);c.dirty=false;editCount++;setConflict(false);saveLocal();renderAll();}
 catch(e){toast("雲端資料未讀取，草稿仍保留");}
});
$("btnSyncNow").addEventListener("click",syncNow);
$("householdSelect").addEventListener("change",e=>void switchHousehold(e.target.value));
$("btnNewHousehold").addEventListener("click",async()=>{
 if(!authUser)return;const name=prompt("新家庭名稱");
 if(!name||name.trim().length>80)return;
 try{const newId=await rpc("tracker_create_household",{p_name:name.trim()});await loadHouseholds(authUser.id);await switchHousehold(newId);toast("已建立家庭");}catch(e){toast(e.message);}
});
$("btnJoinHousehold").addEventListener("click",async()=>{
 const token=prompt("輸入家庭擁有者提供的一次性邀請碼（登入帳號加入；不再用舊家庭碼）");
 if(!token||!/^[a-f0-9]{64}$/i.test(token.trim()))return;
 try{const id=await rpc("tracker_join_household",{p_token:token.trim().toLowerCase()});await loadHouseholds(authUser.id);await switchHousehold(id);toast("已加入家庭");}catch(e){toast(e.message);}
});
$("btnInviteMember").addEventListener("click",async()=>{
 if(!ctx||ctx.role!=="owner")return;const c=ctx;
 try{const token=await rpc("tracker_create_invite",{p_household:c.householdId});if(ctx!==c)return;$("inviteResult").hidden=false;$("inviteResult").textContent="一次性邀請碼（24 小時內使用，僅分享給家人）： "+token;}
 catch(e){toast(e.message);}
});
$("btnRecoverDraft").addEventListener("click",()=>{
 if(!recoverDraft||recoverDraft.userId!==authUser?.id||!households.some(h=>h.id===recoverDraft.householdId))return;
 const blob=new Blob([recoverDraft.raw||""],{type:"application/json"}),a=document.createElement("a");
 a.href=URL.createObjectURL(blob);a.download="tracker-local-recovery-"+todayStr()+".json";a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
});
async function renderMembers(){
 if(!ctx||ctx.role!=="owner")return;const c=ctx;
 try{const list=await rpc("tracker_list_members",{p_household:c.householdId});if(ctx!==c)return;
  const box=$("memberList");box.replaceChildren();
  for(const m of list){const row=document.createElement("div");row.className="row";
   const label=document.createElement("span");label.className="grow";label.textContent=(m.email||"(未設定電子郵件)")+" · "+(m.member_role==="owner"?"擁有者":"成員");row.append(label);
   if(m.member_role!=="owner"){const button=document.createElement("button");button.type="button";button.className="btn-danger btn-small";button.textContent="移除";button.addEventListener("click",async()=>{if(ctx!==c||!confirm("確定撤銷此成員的家庭權限？"))return;try{await rpc("tracker_remove_member",{p_household:c.householdId,p_user:m.user_id});if(ctx===c)await renderMembers();}catch(e){toast(e.message);}});row.append(button);}box.append(row);
  }
 }catch(e){toast(e.message);}
}
$("btnListMembers").addEventListener("click",renderMembers);
$("btnRevokeInvites").addEventListener("click",async()=>{if(!ctx||ctx.role!=="owner"||!confirm("確定撤銷此家庭未使用的邀請碼？"))return;const c=ctx;try{const n=await rpc("tracker_revoke_invites",{p_household:c.householdId});if(ctx!==c)return;$("inviteResult").textContent="";$("inviteResult").hidden=true;toast("已撤銷 "+n+" 組邀請");}catch(e){toast(e.message);}});
$("btnGoogleLogin").addEventListener("click",async()=>{
 if(!authClient)return;const to=CFG.REDIRECT_URL;
 if(!to||new URL(to).origin!==location.origin){showAuthError("尚未設定正確的 OAuth 回跳網址");return;}
 const {error}=await authClient.auth.signInWithOAuth({provider:"google",options:{redirectTo:to,queryParams:{prompt:"select_account"}}});
 if(error)showAuthError("登入啟動失敗："+error.message);
});
$("btnSignOut").addEventListener("click",async()=>{
 if(!authUser)return;await syncNow();const userId=authUser.id;
 // Do not discard pending drafts accidentally. The local cache is scoped yet plaintext.
 let dirty=false;try{for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith(LS_PREFIX+userId+".")){try{if(JSON.parse(localStorage.getItem(k)).dirty)dirty=true;}catch{dirty=true;}}}}catch{dirty=true;}
 if(dirty){alert("尚有未同步草稿。請先同步或下載 JSON 並解決衝突，再登出，以免資料遺失。");return;}
 const {error}=await authClient.auth.signOut({scope:"local"});
 if(error){showAuthError("登出失敗："+error.message);return;}
 try{for(let i=localStorage.length-1;i>=0;i--){const k=localStorage.key(i);if(k?.startsWith(LS_PREFIX+userId+"."))localStorage.removeItem(k);}localStorage.removeItem("productTracker.v2.selected."+userId);}catch{}
 authUser=null;lockPrivate();updateUi();
});
async function onSession(session){
 const run=++authRun;
 if(!session?.user){authUser=null;lockPrivate();updateUi();return;}
 if(authUser?.id===session.user.id&&ctx)return;
 // Verified account identity; a network outage before verification fails closed.
 if(ctx&&ctx.userId!==session.user.id)lockPrivate();
 try{const {data,error}=await authClient.auth.getUser();if(run!==authRun)return;if(error||data?.user?.id!==session.user.id)throw Error("登入狀態尚未驗證");
  authUser=data.user;updateUi();await loadHouseholds(authUser.id);showAuthError("");
 }catch(e){if(run===authRun){authUser=null;lockPrivate();updateUi();showAuthError("登入或家庭驗證失敗，請重新整理或重新登入："+e.message);}}
}
async function initAuth(){
 if(!CFG.SUPABASE_URL||!CFG.SUPABASE_PUBLISHABLE_KEY||!window.supabase){$("sessionLabel").textContent="安全測試候選版：尚未安裝正式設定。";showAuthError("需要發布負責人設定公開金鑰與 OAuth 回跳網址。");return;}
 // The release config accepts only a public key; never use service role/secret keys.
 const k=CFG.SUPABASE_PUBLISHABLE_KEY;
 let publicKey=k.startsWith("sb_publishable_");
 if(!publicKey){try{publicKey=JSON.parse(atob(k.split(".")[1].replace(/-/g,"+").replace(/_/g,"/"))).role==="anon";}catch{}}
 if(!publicKey){showAuthError("無效的公開金鑰；拒絕啟動");return;}
 try{
  authClient=window.supabase.createClient(CFG.SUPABASE_URL,k,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true,flowType:"pkce",storageKey:CFG.AUTH_STORAGE_KEY||"productTracker.v2.auth"}});
  authClient.auth.onAuthStateChange((event,session)=>setTimeout(()=>void onSession(session),0));
  const {data,error}=await authClient.auth.getSession();if(error)throw error;await onSession(data.session);
 }catch(e){showAuthError("無法啟動安全登入："+e.message);}
}
window.addEventListener("online",()=>{syncError="";if(authClient&&!authUser){authClient.auth.getSession().then(({data})=>void onSession(data.session)).catch(()=>{});}else scheduleSync();});window.addEventListener("offline",refreshSyncStatus);
document.addEventListener("visibilitychange",()=>{if(!document.hidden){syncError="";scheduleSync();}});
setInterval(()=>{if(ctx&&navigator.onLine&&!pendingConflict){syncError="";void syncNow();}},30000);
document.addEventListener("error",e=>{const im=e.target;if(im?.tagName==="IMG"&&im.closest(".product-img, #f-imagePreview,#e-imagePreview")){const p=document.createElement("p");p.className="notice";p.textContent="圖片載入失敗";im.replaceWith(p);}},true);


/* ===== 效期計算 ===== */
function daysUntil(dateStr){
  if (!dateStr) return null;
  const t = new Date(todayStr() + "T00:00:00");
  const d = new Date(dateStr + "T00:00:00");
  if (isNaN(d)) return null;
  return Math.round((d - t) / 86400000);
}
function expiryBadge(item){
  const days = daysUntil(nearestExpiry(item));
  if (days === null) return "";
  if (days < 0) return '<span class="badge danger">已過期 ' + (-days) + ' 天</span>';
  if (days === 0) return '<span class="badge danger">今天到期</span>';
  if (days <= remindDays()) return '<span class="badge warn">剩 ' + days + ' 天</span>';
  return "";
}
function comparablePrices(item){const ps=(item.priceHistory||[]).map(SEC.unitPrice).filter(p=>p!==null);if(item.priceBasis==="unit"&&Number(item.price)>0)ps.push(Number(item.price));return ps;}
function lowestPrice(item){const p=comparablePrices(item);return p.length?Math.min(...p):null;}
/* ===== 列表渲染 ===== */
function allCategories(){
  const set = new Set(DEFAULT_CATEGORIES);
  state.items.forEach(i => { if (i.category) set.add(i.category); });
  return [...set];
}
function renderLocationOptions(){
  const set = new Set();
  state.items.forEach(i => { if (i.location) set.add(i.location); });
  const current = $("filterLocation").value;
  $("filterLocation").innerHTML = '<option value="">全部位置</option>' +
    [...set].map(c => '<option value="' + esc(c) + '">' + esc(c) +
      "</option>").join("");
  $("filterLocation").value = set.has(current) ? current : "";
}
function renderCategoryOptions(){
  const cats = allCategories();
  const current = $("filterCategory").value;
  $("filterCategory").innerHTML = '<option value="">全部分類</option>' +
    cats.map(c => '<option value="' + esc(c) + '">' + esc(c) + '</option>').join("");
  $("filterCategory").value = cats.includes(current) ? current : "";
  $("categoryList").innerHTML =
    cats.map(c => '<option value="' + esc(c) + '">').join("");
}
function shopTotals(){
  const pending = state.shopping.filter(x => !x.checked);
  const est = pending.reduce((sum, x) =>
    sum + (Number(x.estPrice) || 0) * (Number(x.qty) || 1), 0);
  return { pending: pending.length, est,
           done: state.shopping.length - pending.length };
}
function renderStats(){
  let soon = 0, expired = 0, low = 0;
  state.items.forEach(i => {
    const d = daysUntil(nearestExpiry(i));
    if (d !== null && d < 0) expired++;
    else if (d !== null && d <= remindDays()) soon++;
    if (isLow(i)) low++;
  });
  const shop = shopTotals();
  $("statTotal").textContent = state.items.length;
  $("statExpiredSub").textContent = expired ? "過期 "+expired+" 件" : "";
  $("statSoon").textContent = soon;
  $("statSoonLabel").textContent = "即將到期";$("statCardSoon").title=remindDays()+" 天內到期";
  $("statLow").textContent = low;
  $("statShop").textContent = shop.pending;
  $("statCardShop").title=$("statShopSub").textContent = "預估 NT$ " + Math.round(shop.est).toLocaleString();
  const badge = $("shopBadge");
  badge.textContent = shop.pending;
  badge.style.display = shop.pending ? "" : "none";
}
function renderPriority(){
  const list = state.items.map(i => ({ i, d: daysUntil(nearestExpiry(i)) }))
    .filter(x => (x.d !== null && x.d <= remindDays()) || isLow(x.i))
    .sort((a, b) => {
      const rank = x => x.d !== null && x.d < 0 ? 0
        : x.d !== null && x.d <= remindDays() ? 1 : 2;
      return rank(a) - rank(b) || ((a.d ?? 9999) - (b.d ?? 9999));
    }).slice(0, 5);
  $("priorityCard").style.display = list.length ? "" : "none";
  $("priorityList").innerHTML = list.map(({ i, d }) => {
    const tags = [];
    if (d !== null && d < 0) tags.push('<span class="badge danger">已過期 ' + (-d) + ' 天</span>');
    else if (d === 0) tags.push('<span class="badge danger">今天到期</span>');
    else if (d !== null && d <= remindDays()) tags.push('<span class="badge warn">剩 ' + d + ' 天</span>');
    if (isLow(i)) tags.push('<span class="badge danger">低庫存（剩 ' + esc(totalQty(i)) + '）</span>');
    return '<div class="priority-row"><span class="grow" title="' + esc(i.name) + '">' +
      esc(i.name) + '</span>' + tags.join(" ") +
      '<button type="button" class="btn-small" data-pri="shop" data-id="' + esc(i.id) + '">補貨</button>' +
      '<button type="button" class="btn-small" data-pri="edit" data-id="' + esc(i.id) + '">查看</button></div>';
  }).join("");
}
function visibleItems(){
  const q = $("searchInput").value.trim().toLowerCase();
  const cat = $("filterCategory").value;
  const status = $("filterStatus").value;
  const loc = $("filterLocation").value;
  const sort = $("sortSelect").value;
  let list = state.items.filter(i => {
    if (cat && i.category !== cat) return false;
    if (loc && i.location !== loc) return false;
    if (status) {
      const d = daysUntil(nearestExpiry(i));
      const soon = d !== null && d >= 0 && d <= remindDays();
      const expired = d !== null && d < 0;
      if (status === "soon" && !soon) return false;
      if (status === "expired" && !expired) return false;
      if (status === "low" && !isLow(i)) return false;
      if (status === "normal" && (soon || expired || isLow(i))) return false;
    }
    if (!q) return true;
    return [i.name, i.barcode, i.brand, i.location, i.category, i.spec, i.store,
            i.origin, i.manufacturer, i.shelfLife, i.note]
      .some(v => String(v || "").toLowerCase().includes(q));
  });
  const byExpiry = (a, b) => {
    const da = daysUntil(nearestExpiry(a)), db = daysUntil(nearestExpiry(b));
    if (da === null && db === null) return 0;
    if (da === null) return 1;
    if (db === null) return -1;
    return da - db;
  };
  if (sort === "expiry") list.sort(byExpiry);
  else if (sort === "name")
    list.sort((a,b) => String(a.name).localeCompare(String(b.name), "zh-Hant"));
  else if (sort === "created")
    list.sort((a,b) => (b.createdAt || 0) - (a.createdAt || 0));
  else if (sort === "qty")
    list.sort((a,b) => totalQty(a) - totalQty(b));
  return list;
}
function productPageUrl(item){
  const checked=safeLink(item.productUrl); if(checked)return checked;
  if (item.barcode)
    return "https://feebee.com.tw/s/?q=" +
      encodeURIComponent(item.barcode);
  return "https://www.google.com/search?q=" +
    encodeURIComponent(item.name || "");
}
let viewMode = "card";
function statusTags(i){
  const d = daysUntil(nearestExpiry(i));
  const tags = [];
  if (d !== null && d < 0) tags.push('<span class="badge danger">已過期</span>');
  else if (d !== null && d <= remindDays())
    tags.push('<span class="badge warn">剩 ' + d + ' 天</span>');
  if (isLow(i)) tags.push('<span class="badge danger">低庫存</span>');
  if (!tags.length) tags.push('<span class="badge">正常</span>');
  return tags.join(" ");
}
function renderTable(list){
  $("itemList").innerHTML = '<div class="card" style="grid-column:1/-1;overflow-x:auto">' +
    '<table style="min-width:660px"><tr><th>商品</th><th>分類／位置</th><th>數量</th>' +
    "<th>最近到期</th><th>狀態</th><th>操作</th></tr>" +
    list.map(i => "<tr><td>" + esc(i.name) + "</td><td>" +
      esc([i.category, i.location].filter(Boolean).join("・") || "—") +
      "</td><td>" + totalQty(i) + esc(i.unit || "") + "</td><td>" +
      esc(nearestExpiry(i) || "—") + "</td><td>" + statusTags(i) +
      '</td><td style="white-space:nowrap">' +
      '<button class="btn-small" data-act="shop" data-id="' + esc(i.id) + '">補貨</button> ' +
      '<button class="btn-small" data-act="price" data-id="' + esc(i.id) + '">查價</button> ' +
      '<button class="btn-small" data-act="edit" data-id="' + esc(i.id) + '">編輯</button> ' +
      '<button class="btn-small btn-danger" data-act="del" data-id="' + esc(i.id) + '">刪除</button>' +
      "</td></tr>").join("") + "</table></div>";
}
function renderList(){
  syncFilters();
  const list = visibleItems();
  if (viewMode === "table" && list.length) { renderTable(list); return; }
  if (!list.length) {
    $("itemList").innerHTML = '<div class="card empty empty-card">' +
      (state.items.length ? "找不到符合的商品，換個關鍵字試試。"
                          : "還沒有商品。拍照、掃條碼或按下方「新增」即可建檔。") +
      "</div>";
    return;
  }
  $("itemList").innerHTML = list.map(i => {
    const imgUrl = normalizeImageUrl(i.image);
    const img = imgUrl
      ? '<img src="' + esc(imgUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
      : '<div class="noimg">無圖片</div>';
    return '<article class="product-card">' +
      '<a class="product-img" href="' + esc(productPageUrl(i)) +
        '" target="_blank" rel="noopener" title="開啟商品網頁" ' +
        'aria-label="開啟「' + esc(i.name) + '」商品網頁">' + img + '</a>' +
      '<div><h3 title="' + esc(i.name) + '">' + esc(i.name) + '</h3>' +
      cardFacts(i)+'</div>'+
      '<div class="amt">'+esc(totalQty(i))+'<small>'+esc(i.unit||"件")+'</small></div>'+
      '<div class="card-actions">' +
        '<span class="grow"></span>' +
        '<button data-act="shop" data-id="' + esc(i.id) + '">補貨</button>' +
        '<button data-act="price" data-id="' + esc(i.id) + '">查價</button>' +
        '<button data-act="edit" data-id="' + esc(i.id) + '">編輯</button>' +

      '</div></article>';
  }).join("");
}
function renderAll(){ renderCategoryOptions(); renderLocationOptions(); renderStats(); renderPriority(); renderList(); renderShopping(); }

/* ===== 表單（新增/編輯） ===== */
const FIELDS = ["name","barcode","category","brand","manufacturer","origin",
                "mfgDate","shelfLife","expiry","store","buyDate","price",
                "spec","qty","lowStock","unit","location","image","productUrl","note"];
function updateImagePreview(prefix){
  const box=$(prefix+"-imagePreview"),url=normalizeImageUrl($(prefix+"-image").value);
  const remote=$(prefix+"-imageUrl");
  remote.value=/^https:\/\//i.test(url)?url:"";
  remote.placeholder=url&&!remote.value?"已附照片，貼上網址即可替換":"https://…";
  box.replaceChildren();
  if(!url)return;
  const img=document.createElement("img");
  img.referrerPolicy="no-referrer";img.alt="商品照片";img.src=url;
  const remove=document.createElement("button");
  remove.type="button";remove.className="btn-small";remove.textContent="移除照片";
  remove.onclick=()=>{
    if(prefix==="f"){lookupId++;lastPack=null;$("ocrRetry").hidden=true;$("packStatus").textContent=""}
    $(prefix+"-image").value="";updateImagePreview(prefix);
  };
  box.append(img,remove);
}
for(const p of ["f","e"]){
  const el=$(p+"-imageUrl");
  el.addEventListener("change",()=>{
    const url=el.value.trim();
    if(url&&!/^https:\/\//i.test(url)){toast("請使用 HTTPS 圖片網址");updateImagePreview(p);return}
    $(p+"-image").value=normalizeImageUrl(url);updateImagePreview(p);
    if(p==="f"){lastPack=null;$("ocrRetry").hidden=true}
  });
}
function autoExpiry(prefix){
  const mfg = $(prefix + "-mfgDate").value;
  const shelf = $(prefix + "-shelfLife").value.trim();
  const expiryEl = $(prefix + "-expiry");
  if (!mfg || !shelf || expiryEl.value) return;
  const m = shelf.match(/(\d+(?:\.\d+)?)\s*(年|個月|月|週|星期|天|日)/);
  if (!m) return;
  const n = parseFloat(m[1]), unit = m[2];
  const d = new Date(mfg + "T00:00:00");
  if (isNaN(d)) return;
  if (unit === "年") d.setFullYear(d.getFullYear() + n);
  else if (unit === "個月" || unit === "月") d.setMonth(d.getMonth() + n);
  else if (unit === "週" || unit === "星期") d.setDate(d.getDate() + n * 7);
  else d.setDate(d.getDate() + n);
  expiryEl.value = d.getFullYear() + "-" +
    String(d.getMonth()+1).padStart(2,"0") + "-" +
    String(d.getDate()).padStart(2,"0");
}
["f","e"].forEach(prefix => ["mfgDate","shelfLife"].forEach(f =>
  $(prefix + "-" + f).addEventListener("change", () => autoExpiry(prefix))));
function clearForm(){
  invalidateReads("f");lastPack=null;$("ocrRetry").hidden=true;$("moreFields").open=false;
  $("f-image").value="";
  $("packStatus").textContent="";$("marketLinks").replaceChildren();$("f-nameResults").replaceChildren();$("f-searchMsg").textContent="";
  $("itemForm").reset();
  $("f-id").value = ""; $("f-qty").value = 1;
  $("formTitle").textContent = "商品資料";
  $("btnSave").textContent = "儲存商品";
  $("nameHint").style.display = "none";
  updateImagePreview("f");
}
function fillForm(item, prefix){
  prefix = prefix || "f";
  if (prefix === "f") clearForm(); else $("editForm").reset();
  $(prefix + "-id").value = item.id || "";
  FIELDS.forEach(f => { $(prefix + "-" + f).value = item[f] ?? ""; });
  if ($(prefix + "-qty").value === "") $(prefix + "-qty").value = 1;
  updateImagePreview(prefix);
}
function collectForm(prefix){
  const data = {};
  FIELDS.forEach(f => data[f] = $(prefix + "-" + f).value.trim());
  data.qty = Math.max(0, parseInt(data.qty, 10) || 0);
  data.lowStock = data.lowStock === "" ? ""
    : Math.max(0, parseInt(data.lowStock, 10) || 0);
  data.image=normalizeImageUrl(data.image); data.productUrl=safeLink(data.productUrl);
  return data;
}
function saveItem(data, id){
  if (!data.name) { toast("請填商品名稱"); return false; }
  if (id) {
    const item = state.items.find(i => i.id === id);
    if (!item) return false;
    if (data.barcode!==item.barcode && data.barcode && state.items.some(i=>i.id!==id&&codeKey(i.barcode)===codeKey(data.barcode))){toast("此條碼已有其他商品，請編輯原商品批次");return false;}
    const priceBasis=String(data.price)===String(item.price)?(item.priceBasis||"unknown"):"unit";
    Object.assign(item, data, {priceBasis}); syncDerived(item);
    toast("已更新商品");
  } else {
    if (data.barcode) {
      const dup = state.items.find(i => codeKey(i.barcode)===codeKey(data.barcode));
      if (dup){toast("此條碼已存在，請在原商品增加批次");openEditDialog(dup);return false;}
    } else {
      const dup = state.items.find(i =>
        String(i.name).trim() === data.name.trim());
      if (dup && !confirm("已有同名紀錄「" + dup.name +
          "」（數量 " + totalQty(dup) + "）。要改成更新那一筆的數量嗎？" +
          "\n按「確定」開啟編輯，按「取消」仍新增一筆。")) {
        // 使用者選取消：照常新增
      } else if (dup) {
        openEditDialog(dup);
        return false;
      }
    }
    if (!Array.isArray(data.batches))
      data.batches = (data.qty > 0 || data.expiry)
        ? [{ id: uid(), date: data.buyDate || todayStr(),
             qty: data.qty, expiry: data.expiry || "" }] : [];
    const newItem = Object.assign(
      { id: uid(), createdAt: Date.now(), priceHistory: [], priceBasis: "unit" }, data);
    syncDerived(newItem);
    try{SEC.validate({...state,items:[...state.items,newItem]})}catch(e){toast("尚未新增，"+e.message);return false}
    state.items.push(newItem);
    toast("已新增商品");
  }
  touch(); renderAll();
  return true;
}
$("itemForm").addEventListener("submit", e => {
  e.preventDefault();
  if (!saveItem(collectForm("f"), $("f-id").value)) return;
  clearForm();
  switchView("home");
});
$("btnClearForm").addEventListener("click",()=>{lookupId++;clearForm();$("lookupMsg").textContent="";$("lookupLinks").replaceChildren()});
function batchRowHtml(b){
  return '<div class="grid2 batch-row" data-batch-id="' + esc(b.id||uid()) + '" style="align-items:end">' +
    '<div><label>批次日期</label><input type="date" data-batch="date" value="' +
      esc(b.date || "") + '"></div>' +
    '<div><label>數量</label><input type="number" min="0" step="1" data-batch="qty" value="' +
      esc(b.qty ?? 1) + '"></div>' +
    '<div><label>到期日</label><input type="date" data-batch="expiry" value="' +
      esc(b.expiry || "") + '"></div>' +
    '<div><button type="button" class="btn-small btn-danger" data-batch-del>刪除此批次</button></div>' +
    "</div>";
}
function renderBatchEditor(item){
  let batches = Array.isArray(item.batches) ? item.batches : [];
  if (!Array.isArray(item.batches) && ((Number(item.qty) || 0) > 0 || item.expiry))
    batches = [{ date: item.buyDate || "", qty: Number(item.qty) || 0,
                 expiry: item.expiry || "" }];
  $("batchEditor").innerHTML = batches.map(batchRowHtml).join("") ||
    '<p class="small">尚無批次，按下方新增。</p>';
}
function collectBatches(){
  return [...document.querySelectorAll("#batchEditor .batch-row")]
    .map(row => ({
      id: row.dataset.batchId||uid(),
      date: row.querySelector('[data-batch="date"]').value,
      qty: Math.max(0, parseInt(
        row.querySelector('[data-batch="qty"]').value, 10) || 0),
      expiry: row.querySelector('[data-batch="expiry"]').value
    }));
}
$("btnAddBatch").addEventListener("click", () => {
  if ($("batchEditor").querySelector(".small"))
    $("batchEditor").innerHTML = "";
  $("batchEditor").insertAdjacentHTML("beforeend",
    batchRowHtml({ date: todayStr(), qty: 1, expiry: "" }));
});
$("batchEditor").addEventListener("click", e => {
  const btn = e.target.closest("button[data-batch-del]");
  if (btn){btn.closest(".batch-row").remove();refreshBatchDerived();}
});
function refreshBatchDerived(){const b=collectBatches();$("e-qty").value=SEC.totalQty({batches:b});$("e-expiry").value=SEC.nearestExpiry({batches:b});}
$("batchEditor").addEventListener("input", refreshBatchDerived);

$("btnAddBatch").addEventListener("click",refreshBatchDerived);
$("editForm").addEventListener("invalid",e=>{const d=e.target.closest("details");if(d)d.open=true},true);
function openEditDialog(item){
  invalidateReads("e");$("e-searchMsg").textContent="";$("e-nameResults").replaceChildren();
  fillForm(item, "e");
  renderBatchEditor(item); refreshBatchDerived();
  $("editTitle").textContent="編輯商品";
  $("editMore").open=false;$("editTools").open=false;
  $("editSearchMsg").textContent = "";
  const dlg = $("editDialog");
  if (!dlg.open) dlg.showModal();
  $("e-name").focus();
}
$("editForm").addEventListener("submit", e => {
  e.preventDefault();
  const data = collectForm("e");
  data.batches = collectBatches();
  if (!saveItem(data, $("e-id").value)) return;
  $("editDialog").close();
});
$("btnCancelEdit").addEventListener("click", () => $("editDialog").close());

function removeStock(item){
  if(!item||!ctx||!confirm("確定刪除「"+item.name+"」？此動作無法復原。"))return;
  state.items=state.items.filter(i=>i.id!==item.id);
  $("editDialog").close();touch();renderAll();toast("已刪除");
}
$("deleteItem").onclick=()=>removeStock(state.items.find(i=>i.id===$("e-id").value));
function syncFilters(){
  const status=$("filterStatus").value;
  for(const [id,key] of [["Total",""],["Soon","soon"],["Low","low"]])
    $("statCard"+id).setAttribute("aria-pressed",String(status===key));
  const count=["filterStatus","filterCategory","filterLocation"].filter(k=>$(k).value).length;
  $("filtersBtn").textContent=count?"篩選 ("+count+")":"篩選與比價";
  $("resetFilters").hidden=!count&&!$("searchInput").value&&$("sortSelect").value==="expiry";
}
$("filtersBtn").onclick=()=>{
  const el=$("filterTools");el.hidden=!el.hidden;
  $("filtersBtn").setAttribute("aria-expanded",String(!el.hidden));
};
function resetFilters(){
  for(const key of ["filterCategory","filterLocation","filterStatus","searchInput"])$(key).value="";
  $("sortSelect").value="expiry";renderList();
}
$("resetFilters").onclick=resetFilters;
$("itemForm").addEventListener("invalid",e=>{const d=e.target.closest("details");if(d)d.open=true},true);
/* ===== 列表操作 ===== */
$("itemList").addEventListener("click", e => {
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const item = state.items.find(i => i.id === btn.dataset.id);
  if (!item) return;
  const act = btn.dataset.act;
  if (act === "edit") {
    openEditDialog(item);
  } else if (act === "del") {
    removeStock(item);
  } else if (act === "price") {
    openPriceDialog(item);
  } else if (act === "shop") {
    addToShopping(item);
  }
});
["searchInput","filterCategory","filterStatus","filterLocation","sortSelect"].forEach(id =>
  $(id).addEventListener("input", renderList));

/* ===== 無條碼：照片與常用範本 ===== */
function handlePhotoFile(prefix, file){
  if (!file) return;
  const seq=invalidateReads(prefix);
  if(prefix==="f"){lookupId++;lastPack=null;$("ocrRetry").hidden=true;}
  const c=ctx; if(!c||file.size>20*1024*1024){toast("照片超過 20 MB 或沒有家庭");return;}
  const img = new Image();
  const url = URL.createObjectURL(file);
  img.onload = () => {
    if(ctx!==c||readSeq[prefix]!==seq){URL.revokeObjectURL(url);return;}
    const max = 800;
    const scale = Math.min(1, max / Math.max(img.width, img.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.width * scale);
    canvas.height = Math.round(img.height * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    const compressed=canvas.toDataURL("image/jpeg", 0.75);
    if(compressed.length>SEC.MAX_IMAGE){URL.revokeObjectURL(url);toast("照片太大，請先縮小");return;}
    $(prefix + "-image").value = compressed;
    updateImagePreview(prefix);
    URL.revokeObjectURL(url);
    toast("照片已加入（已壓縮）");
  };
  img.onerror = () => { URL.revokeObjectURL(url); toast("照片讀取失敗"); };
  img.src = url;
}
["f","e"].forEach(prefix =>
  $(prefix + "-photo").addEventListener("change", e => {
    handlePhotoFile(prefix, e.target.files[0]);
    e.target.value = "";
  }));
const QUICK_TEMPLATES = [
  { name: "雞蛋", category: "食品" }, { name: "鮮乳", category: "飲料" },
  { name: "衛生紙", category: "日用品" }, { name: "洗碗精", category: "清潔" },
  { name: "白米", category: "食品" }, { name: "蔬菜", category: "食品" },
  { name: "水果", category: "食品" }, { name: "麵包", category: "食品" },
];
$("quickTemplates").innerHTML = QUICK_TEMPLATES.map((t, idx) =>
  '<button type="button" class="btn-small" data-template="' + idx + '">' +
  esc(t.name) + "</button>").join("");
$("quickTemplates").addEventListener("click", e => {
  const btn = e.target.closest("button[data-template]");
  if (!btn) return;
  const t = QUICK_TEMPLATES[Number(btn.dataset.template)];
  if($("f-name").value.trim()&&!confirm("以「"+t.name+"」取代目前品名和分類？"))return;
  lookupId++;invalidateReads("f");
  $("f-name").value = t.name;
  $("f-category").value = t.category;
  $("f-name").focus();
  $("itemForm").scrollIntoView({ behavior: "smooth" });
});
$("btnManualAdd").addEventListener("click", () => {
  lookupId++;invalidateReads("f");$("lookupLinks").replaceChildren();$("lookupMsg").textContent="";
  $("f-name").focus();
  $("itemForm").scrollIntoView({ behavior: "smooth" });
});

/* ===== 購物清單 ===== */
function bestChannel(item){
  const hist = (item.priceHistory || [])
    .filter(x => SEC.unitPrice(x)!==null)
    .sort((a,b)=>SEC.unitPrice(a)-SEC.unitPrice(b));
  let src = hist.length ? String(hist[0].source || "") : String(item.store || "");
  src = src.replace(/（自動查價）/g, "").trim();
  if (src.startsWith("飛比・")) src = src.slice(3);
  return src;
}
function addToShopping(item){
  const exist = state.shopping.find(x => x.itemId === item.id && !x.checked);
  if (exist) {
    exist.qty = (Number(exist.qty) || 1) + 1;
    toast("已在購物清單，數量 +1");
  } else {
    state.shopping.push({ id: uid(), itemId: item.id, name: item.name,
      qty: 1, estPrice: lowestPrice(item) || "", channel: bestChannel(item),
      checked: false });
    toast("已加入購物清單");
  }
  touch(); renderAll();
}
function renderShopping(){
  const t = shopTotals();
  $("shopSummary").textContent = "待買 " + t.pending + " 項・預估 NT$ " +
    Math.round(t.est).toLocaleString() + "・已勾選 " + t.done + " 項";
  $("btnFinishShop").disabled = t.done === 0;
  if (!state.shopping.length) {
    $("shopGroups").innerHTML =
      '<div class="card empty">購物清單是空的。<br>在商品卡按「補貨」，或下方手動新增。</div>';
    return;
  }
  const groups = new Map();
  state.shopping.forEach(x => {
    const key = x.channel || "未指定通路";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(x);
  });
  const keys = [...groups.keys()].sort((a, b) =>
    (a === "未指定通路") - (b === "未指定通路") || a.localeCompare(b, "zh-Hant"));
  $("shopGroups").innerHTML = keys.map(key => {
    const rows = groups.get(key);
    const sub = rows.filter(x => !x.checked).reduce((sum, x) =>
      sum + (Number(x.estPrice) || 0) * (Number(x.qty) || 1), 0);
    return '<div class="card shop-group"><h2>' + esc(key) +
      ' <span class="small">預估 NT$ ' + Math.round(sub).toLocaleString() +
      '</span></h2>' + rows.map(x =>
      '<div class="shop-row' + (x.checked ? " done" : "") + '">' +
      '<input type="checkbox" data-shop-check="' + esc(x.id) + '"' +
        (x.checked ? " checked" : "") + ' aria-label="已購買">' +
      '<span class="grow"><span class="shop-name">' + esc(x.name) + '</span>' +
      '<span class="small"> × ' + esc(x.qty || 1) +
      (x.estPrice ? "・預估 NT$ " + esc(x.estPrice) : "") + '</span></span>' +
      '<button type="button" class="btn-small btn-danger" data-shop-del="' +
        esc(x.id) + '">刪除</button></div>').join("") + "</div>";
  }).join("");
}
$("shopGroups").addEventListener("change", e => {
  const id = e.target.dataset.shopCheck;
  if (!id) return;
  const entry = state.shopping.find(x => x.id === id);
  if (entry) { entry.checked = e.target.checked; touch(); renderAll(); }
});
$("shopGroups").addEventListener("click", e => {
  const btn = e.target.closest("button[data-shop-del]");
  if (!btn) return;
  state.shopping = state.shopping.filter(x => x.id !== btn.dataset.shopDel);
  touch(); renderAll(); toast("已移除");
});
$("shopForm").addEventListener("submit", e => {
  e.preventDefault();
  const name = $("s-name").value.trim();
  if (!name) return;
  state.shopping.push({ id: uid(), itemId: "", name,
    qty: Math.max(1, parseInt($("s-qty").value, 10) || 1),
    estPrice: $("s-price").value.trim(), channel: $("s-channel").value.trim(),
    checked: false });
  e.target.reset(); $("s-qty").value = 1;
  touch(); renderAll(); toast("已加入購物清單");
});
$("btnFinishShop").addEventListener("click", () => {
  const done = state.shopping.filter(x => x.checked);
  if (!done.length) return;
  done.forEach(x => {
    const item = state.items.find(i => i.id === x.itemId);
    if (item) {
      item.batches = Array.isArray(item.batches) ? item.batches : [];
      if (!item.batches.length && (Number(item.qty) || item.expiry))
        item.batches.push({ id: uid(), date: item.buyDate || "",
          qty: Number(item.qty) || 0, expiry: item.expiry || "" });
      item.batches.push({ id: uid(), date: todayStr(),
        qty: Number(x.qty) || 1, expiry: "" });
      syncDerived(item);
    }
    else state.items.push({ id: uid(), createdAt: Date.now(), priceHistory: [],
      name: x.name, qty: Number(x.qty) || 1, price: x.estPrice || "",priceBasis:"unit",
      store: x.channel || "", category: "", barcode: "", brand: "",
      manufacturer: "", origin: "", mfgDate: "", shelfLife: "", expiry: "",
      buyDate: todayStr(), spec: "", lowStock: "", image: "",
      productUrl: "", note: "" });
  });
  state.shopping = state.shopping.filter(x => !x.checked);
  touch(); renderAll();
  toast("已完成採購，" + done.length + " 項加入庫存");
  switchView("home");
});
$("btnShareShop").addEventListener("click", async () => {
  const pending = state.shopping.filter(x => !x.checked);
  if (!pending.length) { toast("購物清單沒有待買項目"); return; }
  const lines = ["🛒 購物清單"];
  const groups = new Map();
  pending.forEach(x => {
    const key = x.channel || "未指定通路";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(x);
  });
  groups.forEach((rows, key) => {
    lines.push("【" + key + "】");
    rows.forEach(x => lines.push("・" + x.name + " × " + (x.qty || 1) +
      (x.estPrice ? "（預估 NT$ " + x.estPrice + "）" : "")));
  });
  lines.push("預估總額 NT$ " + Math.round(shopTotals().est).toLocaleString());
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toast("清單文字已複製，可貼到 LINE 等地方");
  } catch(e) { toast("複製失敗，請手動抄寫"); }
});
$("priorityList").addEventListener("click", e => {
  const btn = e.target.closest("button[data-pri]");
  if (!btn) return;
  const item = state.items.find(i => i.id === btn.dataset.id);
  if (!item) return;
  if (btn.dataset.pri === "shop") addToShopping(item);
  else openEditDialog(item);
});
$("statCardSoon").addEventListener("click", () => {
  $("filterStatus").value = "soon"; renderList();
});
$("statCardLow").addEventListener("click", () => {
  $("filterStatus").value = "low"; renderList();
});
$("statCardTotal").addEventListener("click", () => {
  resetFilters();
});
$("statCardShop").addEventListener("click", () => switchView("shopping"));
$("remindDaysSelect").addEventListener("change", e => {
  state.settings.remindDays = Number(e.target.value);
  touch(); renderAll(); toast("提醒天數已更新");
});

$("btnViewMode").addEventListener("click", () => {
  viewMode = viewMode === "card" ? "table" : "card";
  $("btnViewMode").textContent = viewMode === "card" ? "表格檢視" : "卡片檢視";
  renderList();
});

/* ===== 比價總覽 ===== */
function renderOverview(){
  const sort = $("overviewSort").value;
  const rows = state.items.map(item => {
    const prices = comparablePrices(item);
    const low = prices.length ? Math.min(...prices) : null;
    const high = prices.length ? Math.max(...prices) : null;
    return { item, low, high, spread: low !== null ? high - low : null,
             count: prices.length };
  });
  if (sort === "spread")
    rows.sort((a, b) => (b.spread ?? -1) - (a.spread ?? -1));
  else if (sort === "lowest")
    rows.sort((a, b) => (a.low ?? Infinity) - (b.low ?? Infinity));
  else rows.sort((a, b) =>
    String(a.item.name).localeCompare(String(b.item.name), "zh-Hant"));
  $("overviewList").innerHTML = rows.length ? rows.map(r =>
    '<div class="offer"><div class="offer-main">' +
    '<div class="offer-title">' + esc(r.item.name) + "</div>" +
    '<div class="small">' + (r.low !== null
      ? "最低 NT$" + r.low.toLocaleString() + "・最高 NT$" +
        r.high.toLocaleString() + "・價差 NT$" + r.spread.toLocaleString() +
        "（" + r.count + " 筆可比單價）"
      : "尚無可比較單價（舊價格可於商品歷史查看）") + "</div></div>" +
    '<button class="btn-small" data-overview-price="' + esc(r.item.id) +
    '">查價</button></div>').join("")
    : '<p class="notice">還沒有商品紀錄。</p>';
}
$("btnPriceOverview").addEventListener("click", () => {
  renderOverview();
  $("overviewDialog").showModal();
});
$("overviewSort").addEventListener("change", renderOverview);
$("btnCloseOverview").addEventListener("click",
  () => $("overviewDialog").close());
$("overviewList").addEventListener("click", e => {
  const btn = e.target.closest("button[data-overview-price]");
  if (!btn) return;
  const item = state.items.find(i => i.id === btn.dataset.overviewPrice);
  if (!item) return;
  $("overviewDialog").close();
  openPriceDialog(item);
});

/* ===== CSV 匯出 ===== */
$("btnExportCsv").addEventListener("click", () => {
  const cols = [["name","商品名稱"],["barcode","條碼"],["category","品項分類"],
    ["brand","品牌"],["manufacturer","製造廠商"],["origin","產地"],
    ["spec","規格"],["qty","數量"],["unit","單位"],["location","存放位置"],
    ["expiry","有效日期"],["store","購買地點"],["buyDate","購買日期"],
    ["price","購買價格"],["lowStock","低庫存門檻"],["note","備註"]];
  const cell = SEC.csvCell;
  const lines = [cols.map(c => cell(c[1])).join(",")];
  state.items.forEach(i => {
    const row = { ...i, qty: totalQty(i), expiry: nearestExpiry(i) };
    lines.push(cols.map(c => cell(row[c[0]])).join(","));
  });
  const blob = new Blob(["\ufeff" + lines.join("\r\n")],
    { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "product-tracker-" + todayStr() + ".csv";
  a.click();
  URL.revokeObjectURL(a.href);
  toast("CSV 已匯出");
});

/* ===== 查價格 ===== */
let priceItemId = null;
function priceSearchLinks(item){
  const q = encodeURIComponent([item.name, item.spec].filter(Boolean).join(" "));
  const qb = encodeURIComponent(item.barcode || item.name);
  return [
    ["飛比比價", "https://feebee.com.tw/s/?q=" + q],
    ["全聯小時達", "https://shop.pxgo.com.tw/search?query=" + q],
    ["蝦皮", "https://shopee.tw/search?keyword=" + q],
    ["momo", "https://www.momoshop.com.tw/search/searchShop.jsp?keyword=" + q],
    ["PChome 24h", "https://24h.pchome.com.tw/search/?q=" + q],
    ["Google 購物", "https://www.google.com/search?tbm=shop&q=" + q],
    ["Google 搜條碼", "https://www.google.com/search?q=" + qb]
  ];
}
/* ===== 自動查價：抓各通路價格並判斷最低單價 ===== */
const PRICE_KEYWORDS = ["豆漿","薄荷錠","口香糖","沙茶醬","餅乾","糖果",
  "巧克力","咖啡","牛奶","果汁","衛生紙","洗髮精","沐浴乳","牙膏","洗衣",
  "泡麵","醬油","橄欖油","食用油","白米","雞蛋","優格","起司","奶油",
  "西瓜","葡萄","草莓","檸檬","無糖","低糖","高纖","無加糖"];
function priceQueries(item){
  const clean = String(item.name || "")
    .replace(/\d+(\.\d+)?\s*(ml|g|kg|l|入|罐|瓶|包|盒)$/i, "").trim();
  const core = clean.replace(/^泰國|^日本|^韓國/, "")
    .replace(/風味/g, " ").replace(/\s+/g, " ").trim();
  const queries = [clean, core,
    [item.brand, core.replace(item.brand || "", "").trim()]
      .filter(Boolean).join(" ")];
  return [...new Set(queries.filter(q => q.length >= 2))].slice(0, 2);
}
function packCount(title){
  const m = String(title).match(/(\d+)\s*(入|罐|瓶|包|盒|袋|組|支|條|箱)/g);
  let count = 1;
  (m || []).forEach(x => {
    const n = parseInt(x, 10);
    if (n > count && n <= 200) count = n;
  });
  const x = String(title).match(/[xX*×]\s*(\d+)/);
  if (x) { const n = parseInt(x[1], 10); if (n > count && n <= 200) count = n; }
  return count;
}
function scoreOffer(item, title){
  const t = String(title || "");
  if (/二手|福利品|贈品|空盒|展示品|模型|貼紙/.test(t) &&
      !/二手|福利|贈品|模型|貼紙/.test(item.name || "")) return -1;
  let score = 0;
  if (item.barcode && t.includes(item.barcode)) score += 3;
  if (item.brand && t.toLowerCase().includes(
      String(item.brand).toLowerCase())) score += 2;
  const spec = String(item.spec || "").replace(/\s+/g, "");
  if (spec && t.replace(/\s+/g, "").toLowerCase()
      .includes(spec.toLowerCase())) score += 2;
  PRICE_KEYWORDS.forEach(k => {
    if ((item.name || "").includes(k) && t.includes(k)) score += 1;
  });
  return score;
}
async function fetchFeebeePrices(queries,timeout=20000){
  if(!ctx||!authClient)throw new Error("尚未登入家庭");
  const c=ctx;
  const {data,error}=await authClient.auth.getSession();
  const token=data?.session?.access_token;
  if(error||!token||ctx!==c||data.session.user.id!==c.userId)throw new Error("登入已失效");
  const res=await fetchWithTimeout(CFG.SUPABASE_URL.replace(/\/$/,"")+"/functions/v1/"+(CFG.PRICE_FUNCTION||"product-price-v2"),timeout,{method:"POST",headers:{"Content-Type":"application/json","apikey":CFG.SUPABASE_PUBLISHABLE_KEY,"Authorization":"Bearer "+token},body:JSON.stringify({queries,household_id:c.householdId})});
  if(!res.ok||ctx!==c)throw new Error("price proxy "+res.status);
  const payload=await res.json();
  return (Array.isArray(payload?.offers)?payload.offers:[]).map(o=>({source:String(o.source||"飛比比價").slice(0,256),title:String(o.title||"").slice(0,500),price:Number(o.price)||0,url:safeLink(o.url)})).filter(o=>o.price>0&&o.title&&o.url);
}
async function autoPriceCheck(item){
  const queries = priceQueries(item);
  let rows = null;
  try { rows = await fetchFeebeePrices(queries); } catch(e) { rows = null; }
  const diag = { "飛比比價": { ok: rows ? 1 : 0,
                                raw: rows ? rows.length : 0 } };
  const seen = new Set();
  const offers = [];
  (rows || []).forEach(o => {
    const key = o.title + "|" + o.price;
    if (seen.has(key)) return;
    seen.add(key);
    const score = scoreOffer(item, o.title);
    if (score < 3||conflicts(spec,x.quantity||candName)||(selectedCode&&codeKey(selectedCode)!==codeKey(x.code))) return;
    const count = packCount(o.title);
    offers.push({ ...o, score, count, unit: o.price / count });
  });
  offers.sort((a, b) => a.unit - b.unit || b.score - a.score);
  return { offers: offers.slice(0, 6), failed: rows ? 0 : 1, total: 1, diag };
}
let currentOffers = [];
function offerHtml(o, idx, isLowest){
  return '<div class="offer' + (isLowest ? " lowest" : "") + '">' +
    '<div class="offer-main">' +
    (isLowest ? '<span class="lowest-tag">最低單價</span>' : "") +
    '<div class="offer-title"><a href="' + esc(safeLink(o.url)||'#') +
    '" target="_blank" rel="noopener">' + esc(o.title) + "</a></div>" +
    '<div class="small">' + esc(o.source) +
    (o.count > 1 ? "・" + o.count + " 入" : "") + "</div></div>" +
    '<div class="offer-price">NT$' + o.price.toLocaleString() +
    (o.count > 1 ? '<div class="offer-unit">單件約 NT$' +
      Math.round(o.unit * 10) / 10 + "</div>" : "") +
    '<div><button class="btn-small" data-record-offer="' + idx +
    '">記錄此價</button></div></div></div>';
}
async function runAutoPrice(item){
  const c=ctx;
  const box = $("autoPriceResults");
  box.innerHTML = '<p class="notice">自動查價中…（飛比比價彙整各商店）</p>';
  currentOffers = [];
  try {
    const { offers, failed, total, diag } = await autoPriceCheck(item);
    if (ctx!==c||priceItemId !== item.id) return;
    currentOffers = offers;
    if (!offers.length) {
      let diagText = Object.entries(diag || {}).map(([src, d]) =>
        src + (d.ok ? "回傳 " + d.raw + " 筆但不符合" : "連不上"))
        .join("、");
      box.innerHTML = '<p class="notice">自動查價沒有找到符合的價格（' +
        esc(diagText) + "），可用下方連結手動查，再記錄價格。</p>";
      return;
    }
    box.innerHTML = offers.map((o, i) => offerHtml(o, i, i === 0)).join("") +
      '<p class="small">依單件價格排序（多入裝已換算），' +
      "價格為查詢當下通路標價，不含運費與折扣券；下單前請點連結確認規格。</p>";
  } catch(e) {
    if(ctx!==c)return;
    box.innerHTML = '<p class="notice">自動查價失敗，可用下方連結手動查。</p>';
  }
}
$("autoPriceResults").addEventListener("click", e => {
  const btn = e.target.closest("button[data-record-offer]");
  if (!btn) return;
  const item = state.items.find(i => i.id === priceItemId);
  const offer = currentOffers[Number(btn.dataset.recordOffer)];
  if (!item || !offer) return;
  item.priceHistory = item.priceHistory || [];
  item.priceHistory.push({ id: uid(), price: offer.price,
    source: offer.source + "（自動查價）", date: todayStr(),
    url: safeLink(offer.url), packCount:offer.count,unitPrice:offer.unit,priceBasis:"package" });
  touch(); renderAll(); renderPriceHistory(item);
  toast("已記錄 NT$" + offer.price + "（" + offer.source + "）");
});
/* ===== 全部查價 ===== */
let batchLowest = [];
$("btnBatchPrice").addEventListener("click", async () => {
  if (!state.items.length) { toast("還沒有商品紀錄"); return; }
  const c=ctx, items=[...state.items];
  const dlg = $("batchDialog");
  batchLowest = [];
  $("btnBatchRecord").disabled = true;
  $("batchResults").innerHTML = "";
  dlg.showModal();
  for (let i = 0; i < items.length; i++) {
    if(ctx!==c||!dlg.open)return;
    const item = items[i];
    $("batchStatus").textContent = "查價中 " + (i + 1) + " / " +
      state.items.length + "：" + item.name;
    let lowest = null;
    try {
      const { offers } = await autoPriceCheck(item);
      lowest = offers[0] || null;
    } catch(e) { lowest = null; }
    if(ctx!==c||!dlg.open)return;
    batchLowest.push({ item, offer: lowest });
    $("batchResults").innerHTML = batchLowest.map(({ item, offer }) =>
      '<div class="offer"><div class="offer-main">' +
      '<div class="offer-title">' + esc(item.name) + "</div>" +
      '<div class="small">' + (offer
        ? esc(offer.source) + "・" + esc(offer.title)
        : "查不到符合價格，可用商品卡的查價連結手動查") +
      "</div></div>" +
      '<div class="offer-price">' + (offer
        ? "NT$" + offer.price.toLocaleString() +
          (offer.count > 1 ? '<div class="offer-unit">' + offer.count +
            " 入・單件約 NT$" + Math.round(offer.unit * 10) / 10 + "</div>"
            : "")
        : "—") + "</div></div>").join("");
  }
  const found = batchLowest.filter(x => x.offer).length;
  $("batchStatus").textContent = "查價完成：" + found + " / " +
    state.items.length + " 件找到價格（依單件價格判斷最低）。";
  $("btnBatchRecord").disabled = !found;
});
$("btnBatchRecord").addEventListener("click", () => {
  let n = 0;
  batchLowest.forEach(({ item, offer }) => {
    if (!offer) return;
    item.priceHistory = item.priceHistory || [];
    item.priceHistory.push({ id: uid(), price: offer.price,
      source: offer.source + "（自動查價）", date: todayStr(),
      url: safeLink(offer.url),packCount:offer.count,unitPrice:offer.unit,priceBasis:"package" });
    n++;
  });
  if (n) { touch(); renderAll(); }
  $("btnBatchRecord").disabled = true;
  toast("已記錄 " + n + " 件最低價到價格歷史");
});
$("btnCloseBatch").addEventListener("click", () => $("batchDialog").close());
function renderPriceHistory(item){
  const hist = [...(item.priceHistory || [])]
    .sort((a,b) => String(b.date).localeCompare(String(a.date)));
  const low = lowestPrice(item);
  if (!hist.length) {
    $("priceHistory").innerHTML = '<p class="notice">尚無價格紀錄' +
      (item.price ? "（購買價 NT$" + esc(item.price) + "）" : "") + "。</p>";
    return;
  }
  $("priceHistory").innerHTML =
    (low !== null ? '<p class="notice">歷史最低：<b>NT$' + low + '</b></p>' : "") +
    "<table><tr><th>日期</th><th>來源</th><th>價格</th><th></th></tr>" +
    hist.map(p => "<tr><td>" + esc(p.date) + "</td><td>" +
      (safeLink(p.url) ? '<a href="' + esc(safeLink(p.url)) + '" target="_blank" rel="noopener noreferrer">' +
               esc(p.source || "連結") + "</a>" : esc(p.source)) +
      "</td><td>NT$" + esc(p.price) + (SEC.unitPrice(p)!==null?"（每件 NT$"+esc(Math.round(SEC.unitPrice(p)*100)/100)+"）":"（舊紀錄，單價未確認）") + "</td>" +
      '<td><button class="btn-small btn-danger" data-price-del="' + esc(p.id) +
      '">刪</button></td></tr>').join("") + "</table>";
}
function openPriceDialog(item){
  priceItemId = item.id;
  $("priceTitle").textContent = "查價格：" + item.name;
  $("priceLinks").innerHTML = priceSearchLinks(item).map(([label, url]) =>
    '<a class="linkbtn" href="' + url + '" target="_blank" rel="noopener">' +
    label + " ↗</a>").join("");
  $("p-price").value = ""; $("p-source").value = ""; $("p-url").value = "";
  $("p-date").value = todayStr();
  renderPriceHistory(item);
  $("priceDialog").showModal();
  runAutoPrice(item);
}
$("btnAddPrice").addEventListener("click", () => {
  const item = state.items.find(i => i.id === priceItemId);
  if (!item) return;
  const price = Number($("p-price").value);
  if (!isFinite(price) || price <= 0) { toast("請填正確價格"); return; }
  item.priceHistory = item.priceHistory || [];
  item.priceHistory.push({
    id: uid(), price,
    source: $("p-source").value.trim() || "手動記錄",
    date: $("p-date").value || todayStr(),
    url: safeLink($("p-url").value.trim()),packCount:1,unitPrice:price,priceBasis:"package"
  });
  touch(); renderAll(); renderPriceHistory(item);
  $("p-price").value = "";
  toast("已記錄價格");
});
$("priceHistory").addEventListener("click", e => {
  const btn = e.target.closest("button[data-price-del]");
  if (!btn) return;
  const item = state.items.find(i => i.id === priceItemId);
  if (!item) return;
  item.priceHistory = (item.priceHistory || [])
    .filter(p => p.id !== btn.dataset.priceDel);
  touch(); renderAll(); renderPriceHistory(item);
});
$("btnClosePrice").addEventListener("click", () => $("priceDialog").close());

/* ===== 名稱搜尋同款＋拍照文字辨識 ===== */
let nameCandidates = { f: [], e: [] };
async function searchByName(prefix){
  const c=ctx;
  if(!c)return;
  const name = $(prefix + "-name").value.trim();
  const brand = $(prefix + "-brand").value.trim();
  const spec = $(prefix + "-spec").value.trim();
  const msg = $(prefix + "-searchMsg");
  const box = $(prefix + "-nameResults");
  if (!name||badText(name)) { msg.textContent = "請先選擇或輸入清楚的商品名稱。"; return; }
  const seq=invalidateReads(prefix);
  if(prefix==="f"){lookupId++;$("packStatus").textContent=""}
  const query = distinctParts(name,brand,spec).join(" ");
  msg.textContent = "用名稱搜尋公開商品庫中…";
  box.innerHTML = "";
  const hosts = ["world.openfoodfacts.org", "world.openproductsfacts.org",
                 "world.openbeautyfacts.org"];
  const fields = "code,countries_tags,countries,product_name_zh_tw,product_name_zh_Hant,product_name,product_name_zh,product_name_zh-TW," +
    "product_name_en,product_name_ja,product_name_ko,product_name_th,brands,brands_zh,quantity,image_front_small_url," +
    "image_front_url,origins,manufacturing_places,countries,manufacturer";
  const results = await Promise.all(hosts.map(async host => {
    try {
      const res = await fetchWithTimeout("https://" + host +
        "/api/v2/search?search_terms=" + encodeURIComponent(query) +
        "&fields=" + fields + "&page_size=8&lc=zh", 9000);
      if (!res.ok) return [];
      const data = await res.json();
      return (data.products || []).map(x => ({ host, ...x }));
    } catch(e) { return []; }
  }));
  // 相關性過濾：公開庫名稱搜尋常回不相關商品，只留名稱/品牌沾邊的
  const bigrams = t => {
    const clean = String(t || "").replace(/\s+/g, "").toLowerCase();
    const set = new Set();
    for (let i = 0; i + 1 < clean.length; i++) set.add(clean.slice(i, i + 2));
    return set;
  };
  const queryGrams = bigrams(name + brand);
  const relevance = candName => {
    const norm=x=>String(x).normalize("NFKC").replace(/\s+/g,"").toLowerCase();
    const term=norm(name);
    if(term.length>=2&&norm(candName).includes(term))return 10;
    if(term.length<4)return 0;
    const grams = bigrams(candName);
    let hit = 0;
    grams.forEach(g => { if (queryGrams.has(g)) hit++; });
    return hit;
  };
  const seen = new Set();
  const list = [];
  const selectedCode=digitsOf($(prefix+"-barcode").value);
  // 已知台灣商品：名稱沾邊直接列為候選
  Object.entries(KNOWN_PRODUCTS).forEach(([code, known]) => {
    if ((!selectedCode||codeKey(selectedCode)===codeKey(code))&&!conflicts(known.name,spec)&&relevance(known.name + (known.brand || "")) >= 2) {
      seen.add(code);
      list.push({ code, name: known.name, brand: known.brand || "",
        spec: "", image: known.image || "", origin: "",
        manufacturer: "",
        productUrl: known.productUrl || "", category: "食品", score: 99 });
    }
  });
  results.flat().sort((a,b)=>twInfo(b).score-twInfo(a).score).forEach(x => {
    const info=twInfo(x),candName=info.name;
    if (!candName || !x.code || seen.has(x.code)||badText(candName)) return;
    const rawBrand = String(x.brands_zh || x.brands || "").split(",")[0].trim();
    const score = relevance(candName + rawBrand);
    if (score < 3) return;
    seen.add(x.code);
    list.push({ score:score+info.score*3,
      code: x.code, name: candName,
      brand: rawBrand,
      spec: x.quantity || "",
      image: normalizeImageUrl(x.image_front_url || x.image_front_small_url),
      origin: countryZh(x.manufacturing_places),
      manufacturer: x.manufacturer || "",
      productUrl: "https://" + x.host + "/product/" + encodeURIComponent(x.code),
      category: x.host.includes("openfoodfacts") ? "食品" : "其他"
    });
  });
  if(ctx!==c||readSeq[prefix]!==seq||$(prefix+"-name").value.trim()!==name)return;
  nameCandidates[prefix] = list.sort((a, b) => b.score - a.score).slice(0, 10);
  if (!nameCandidates[prefix].length) {
    const q = encodeURIComponent(query);
    msg.innerHTML = "公開商品庫查不到同款（台灣商品常見）。可用 " +
      '<a target="_blank" rel="noopener" href="https://www.google.com/search?q=' +
      q + '">Google 搜名稱 ↗</a>、' +
      '<a target="_blank" rel="noopener" href="https://www.google.com/search?tbm=isch&q=' +
      q + '">Google 圖片 ↗</a> 或 ' +
      '<a target="_blank" rel="noopener" href="https://feebee.com.tw/s/?q=' +
      q + '">飛比搜名稱 ↗</a> 手動確認，再填回欄位；查價仍可用名稱自動查。';
    return;
  }
  msg.textContent = "找到 " + nameCandidates[prefix].length +
    " 個候選，點選正確的同款帶入資料：";
  box.innerHTML = nameCandidates[prefix].map((c, idx) =>
    '<button type="button" class="candidate" data-cand="' + idx + '">' +
    (c.image ? '<img src="' + esc(c.image) + '" alt="" loading="lazy" referrerpolicy="no-referrer">'
             : '<img alt="">') +
    '<span class="cand-main"><span>' + esc(c.name) + '</span>' +
    '<span class="small" style="display:block">' +
    esc([...distinctParts(c.name,c.brand,c.spec).slice(1),"條碼 "+c.code].join("・")) +
    "</span></span></button>").join("");
}
function applyCandidate(prefix, cand){
  if(!cand)return;
  const existing=digitsOf($(prefix+"-barcode").value);
  if(existing&&cand.code&&codeKey(existing)!==codeKey(cand.code)){
    $(prefix+"-searchMsg").textContent="條碼不同，未帶入。請核對包裝。";return;
  }
  const setBlank = (field, value) => {
    const el = $(prefix + "-" + field);
    if (el && value && !el.value.trim()) { el.value = value; return true; }
    return false;
  };
  const filled = [];
  if (setBlank("barcode", cand.code)) filled.push("條碼");
  if(setBlank("name",cand.name))filled.push("商品名稱");
  [["brand","品牌"],["spec","規格"],["origin","產地"],
   ["manufacturer","製造廠商"],["category","品項分類"],
   ["image","圖片"],["productUrl","商品網址"]].forEach(([f, label]) => {
    if (setBlank(f, cand[f])) filled.push(label);
  });
  updateImagePreview(prefix);
  $(prefix + "-searchMsg").textContent = filled.length
    ? "已帶入：" + filled.join("、") + "。確認後儲存。"
    : "已選同款，欄位都已填好，沒有其他可補的資料。";
  $(prefix + "-nameResults").innerHTML = "";
}
["f","e"].forEach(prefix => {
  $(prefix + "-btnNameSearch").addEventListener("click",
    () => searchByName(prefix));
  $(prefix + "-nameResults").addEventListener("click", e => {
    const btn = e.target.closest("button[data-cand]");
    if (btn) applyCandidate(prefix,
      nameCandidates[prefix][Number(btn.dataset.cand)]);
    const chip = e.target.closest("button[data-ocr-line]");
    if (chip) {
      if(prefix==="f"){lookupId++;$("ocrRetry").hidden=true}
      invalidateReads(prefix);
      $(prefix + "-name").value = chip.dataset.ocrLine;
      $(prefix+"-nameResults").replaceChildren();
      $(prefix + "-searchMsg").textContent =
        "已帶入品名，可以搜尋同款或直接儲存。";
    }
  });
  $(prefix + "-btnOcr").addEventListener("click",
    () => $(prefix + "-ocrFile").click());
  $(prefix + "-ocrFile").addEventListener("change", e => {
    const file = e.target.files[0];
    e.target.value = "";
    if (file) runOcr(prefix, file);
  });
});
let tesseractLoading = null;
function loadTesseract(){
  if (window.Tesseract) return Promise.resolve();
  if (!tesseractLoading) {
    tesseractLoading = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
      script.onload = resolve;
      script.onerror = () => {tesseractLoading=null;reject(new Error("load failed"));};
      document.head.appendChild(script);
    });
  }
  return tesseractLoading;
}
const readSeq={e:0,f:0};
let lastPack=null;
function invalidateReads(prefix){
  $(prefix+"-matches").replaceChildren();$(prefix+"-source").textContent="";
  return ++readSeq[prefix];
}
function showWords(prefix,words){
  const box=$(prefix+"-nameResults"),msg=$(prefix+"-searchMsg");
  box.replaceChildren();
  if(words.spec&&!$(prefix+"-spec").value)$(prefix+"-spec").value=words.spec;
  for(const name of words.names){
    const b=document.createElement("button");
    b.type="button";b.className="ocrChoice";b.dataset.ocrLine=name;b.textContent=name;box.append(b);
  }
  msg.textContent=words.names.length?"點選正確品名，或直接輸入。":"沒讀到清楚品名。請靠近包裝正面重拍、改語言或手動輸入。";
}
async function recognizePack(canvas,lang,current){
  await loadTesseract();
  if(!current())return;
  const languages=lang==="eng"?"eng":lang+"+eng";
  const worker=await Tesseract.createWorker(languages,1);
  try{
    if(!current())return;
    await worker.setParameters({tessedit_pageseg_mode:"11"});
    let {data}=await worker.recognize(canvas);
    if(!current())return;
    const read=d=>packWords(d.lines?.length?d.lines:(d.blocks||[]).flatMap(b=>(b.paragraphs||[]).flatMap(p=>p.lines||[])),lang);
    const result=read(data);
    if(result.names.length)return result;
    const target=document.createElement("canvas");target.width=canvas.width;target.height=canvas.height;
    const layer=target.getContext("2d");layer.filter="grayscale(1) contrast(1.45)";layer.drawImage(canvas,0,0);
    await worker.setParameters({tessedit_pageseg_mode:"6"});
    const second=read((await worker.recognize(target)).data);
    return {names:second.names,spec:result.spec||second.spec};
  }finally{try{await worker.terminate()}catch{}}
}
async function runOcr(prefix,file,keepCanvas=false){
  const c=ctx,seq=invalidateReads(prefix),isNew=prefix==="f";
  if(!c||!file)return;
  const id=isNew?++lookupId:lookupId,editId=$("e-id").value;
  const current=()=>ctx===c&&seq===readSeq[prefix]&&(isNew?lookupId===id:$("editDialog").open&&$("e-id").value===editId);
  const msg=$(prefix+"-searchMsg"),box=$(prefix+"-nameResults");
  if(!keepCanvas&&file.size>20*1024*1024){msg.textContent="請選擇 20 MB 以內的照片。";return}
  if(isNew){$("packStatus").textContent="";$("ocrRetry").hidden=true;if(!keepCanvas)lastPack=null}
  msg.textContent="正在讀取品名…";box.replaceChildren();
  msg.scrollIntoView({block:"center"});
  try{
    const canvas=keepCanvas?file:(await packCanvas(file)).canvas;
    if(!current())return;
    if(isNew){lastPack=canvas;$("retryLang").value=$("packLang").value}
    const selected=isNew?$("packLang").value:$("editLang").value;
    const lang=packLanguage(selected,digitsOf($(prefix+"-barcode").value));
    const words=await recognizePack(canvas,lang,current);
    if(current()&&words)showWords(prefix,words);
  }catch{if(current())msg.textContent="未能讀取文字，請檢查網路、換照片或直接填寫品名。"}
  finally{if(current()&&isNew)$("ocrRetry").hidden=!lastPack}
}
$("retryOcr").onclick=()=>{
  if(!lastPack)return;
  $("packLang").value=$("retryLang").value;
  void runOcr("f",lastPack,true);
};
$("editDialog").addEventListener("close",()=>invalidateReads("e"));
$("editForm").addEventListener("input",e=>{if(e.target.type!=="file")invalidateReads("e")});

/* ===== 條碼查商品（Open Food Facts） ===== */
const hasChinese = s => /[\u4e00-\u9fff]/.test(String(s || ""));
async function fetchWithTimeout(url, ms, options){
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 7000);
  try {
    return await fetch(url, { ...(options || {}), signal: ctrl.signal });
  } finally { clearTimeout(timer); }
}
// 英文名自動翻繁中（MyMemory 免費 API，支援 CORS）；失敗/額度用完回傳 null
async function translateToZh(text){
  text = String(text || "").trim();
  if (!text || (hasChinese(text)&&!/[ぁ-ヿ가-힣ก-๛]/.test(text))) return null;
  const lang = /[\u0e00-\u0e7f]/.test(text) ? "th"
    : /[\u3040-\u30ff]/.test(text) ? "ja"
    : /[\uac00-\ud7af]/.test(text) ? "ko"
    : /[A-Za-z]/.test(text) ? "en" : null;
  if (!lang) return null;
  try {
    const res = await fetchWithTimeout("https://api.mymemory.translated.net/get?q=" +
      encodeURIComponent(text) + "&langpair=" + lang + "|zh-TW");
    if (!res.ok) return null;
    const data = await res.json();
    const t = data && data.responseData && data.responseData.translatedText;
    if (!t || badText(t) || /MYMEMORY WARNING/i.test(t) || !hasChinese(t)) return null;
    return t.trim();
  } catch(e) { return null; }
}
const COUNTRY_ZH = { "Taiwan":"台灣", "China":"中國", "Japan":"日本",
  "South Korea":"韓國", "Korea":"韓國", "United States":"美國", "USA":"美國",
  "Thailand":"泰國", "Vietnam":"越南", "Malaysia":"馬來西亞",
  "Indonesia":"印尼", "Philippines":"菲律賓", "Australia":"澳洲",
  "New Zealand":"紐西蘭", "Germany":"德國", "France":"法國",
  "Italy":"義大利", "Netherlands":"荷蘭", "United Kingdom":"英國" };
const countryZh = s => String(s || "").split(",")
  .map(x => COUNTRY_ZH[x.trim()] || x.trim()).filter(Boolean).join("、");
const BRAND_ZH = { "uni-president":"統一陽光", "uni president":"統一陽光",
  "uni-president enterprises":"統一陽光", "i-mei":"義美", "imei":"義美",
  "kuang chuan":"光泉", "wei chuan":"味全", "coca-cola":"可口可樂",
  "pepsi":"百事", "nestle":"雀巢", "nestlé":"雀巢", "bull head":"牛頭牌",
  "hey song":"黑松", "vitalon":"維他露", "king car":"金車" };
const OFF_FIELDS = "countries_tags,product_name_zh-Hant,product_name,product_name_zh,product_name_zh-TW," +
  "product_name_ja,product_name_ko,product_name_th,product_name_en,generic_name,generic_name_zh,generic_name_en," +
  "brands,brands_zh,brands_en,quantity," +
  "image_front_url,image_front_small_url,image_url,categories," +
  "origins,origins_zh,manufacturing_places,manufacturing_places_zh," +
  "countries,countries_zh,manufacturer,manufacturers," +
  "categories_tags,labels_tags,ingredients_text_en,ingredients_text";
function marketLinks(code){
  const box=$("marketLinks");
  if(!box)return;
  box.replaceChildren();
  if(!validCode(code))return;
  const gtin=queryCode(code), upc=gtin.length===13&&gtin.startsWith("0")?gtin.slice(1):gtin;
  const group=document.createElement("details"),title=document.createElement("summary");
  title.textContent="海外通路搜尋 · "+code;group.append(title);
  for(const [name,url] of [
    ["日本樂天","https://search.rakuten.co.jp/search/mall/"+gtin+"/"],
    ["Yahoo 日本","https://shopping.yahoo.co.jp/search?p="+gtin],
    ["韓國 Naver","https://search.shopping.naver.com/search/all?query="+gtin],
    ["美國 UPCitemdb","https://www.upcitemdb.com/upc/"+upc],
    ["泰國搜尋","https://www.google.co.th/search?hl=th&q="+gtin]]){
    const a=document.createElement("a");a.href=url;a.className="linkbtn";a.rel="noopener noreferrer";a.target="_blank";a.textContent=name+" ↗";group.append(a);
  }
  box.append(group);
}
async function upcLookup(input,report){
  const gtin=queryCode(input);
  const code=gtin.length===13&&gtin.startsWith("0")?gtin.slice(1):gtin;
  if(![12,13].includes(code.length))return null;
  try{
    const res=await fetchWithTimeout("https://api.upcitemdb.com/prod/trial/lookup?upc="+code,3000,{credentials:"omit",referrerPolicy:"no-referrer"});
    if(res.status===404)return null;
    if(!res.ok)throw Error();
    const data=await res.json();
    const item=data.items?.find(x=>[x.upc,x.ean,x.gtin].some(n=>n&&codeKey(n)===codeKey(input))&&typeof x.title==="string"&&x.title.trim());
    if(!item||badText(item.title))return null;
    const original=item.title.trim().slice(0,240);
    return {barcode:input,name:original,enName:original,translated:false,brand:String(item.brand||"").slice(0,160),spec:String(item.size||"").slice(0,120),image:normalizeImageUrl(item.images?.[0]),qty:1,exact:true,productUrl:"https://www.upcitemdb.com/upc/"+code};
  }catch{report.errors++;return null}
}
function packLanguage(selected,code){
  if(selected!=="auto")return selected;
  const n=validCode(code)?queryCode(code):"";
  return /^(45|49)/.test(n)?"jpn":/^880/.test(n)?"kor":/^885/.test(n)?"tha":/^69[0-9]/.test(n)?"chi_sim":"chi_tra";
}
function badText(s){
  return !s||typeof s!=="string"||/[\uFFFD\u0000-\u0008\u000b\u000c\u000e-\u001f\u0080-\u009f\uE000-\uF8FF]|(?:Ã.|Â.|â€|ðŸ|ï¿½){2,}|(?:[à-ï][\u00a0-\u00bf]{1,2}){2,}|(?:%[0-9a-f]{2}){3,}|data:image|base64,|&#(?:x[a-f0-9]+|\d+);|[?|�□]{2,}/iu.test(s);
}
function packWords(lines,lang="chi_tra"){
  const results=[];
  let spec="";
  const weight=/\d{1,5}(?:[.,]\d+)?\s*(?:公斤|公克|毫升|公升|ミリリットル|グラム|ml|kg|mg|g|oz|l|克|入|枚|包|片|個)(?![a-z])/i;
  const skip=/營養|营养|製造|制造|保存|原料|成分|有效|地址|電話|蛋白質|熱量|過敏|有限公司|公司|脂肪|鈉含量|碳水|每份|原產地|進口|期限|賞味|栄養|品番|製品名|영양|유통기한|calories|nutrition|ingredients|allergen|serving|best before|made in|net wt|www\.|https?|@|客服|barcode|商品條碼/i;
  for(const line of lines||[]){
    const conf=Number(line.confidence);
    if(!Number.isFinite(conf)||conf<68||badText(line.text))continue;
    const clean=line.text.normalize("NFKC").replace(/[\u200b-\u200f\ufeff]/g,"").replace(/\s+/g," ").trim()
      .replace(/([\p{Script=Han}ぁ-ヿ가-힣]) +(?=[\p{Script=Han}ぁ-ヿ가-힣])/gu,"$1");
    if(skip.test(clean))continue;
    const unit=clean.match(weight);
    if(!spec&&unit&&conf>=78)spec=unit[0];
    const name=clean.replace(/^(?:品名|商品名|產品名稱|产品名称|名稱|商品名稱|제품명|product name)\s*[:：]?\s*/i,"")
      .replace(weight," ").replace(/[\s()\-:·・]+$/g,"").replace(/\s+/g," ").trim();
    if(name.length<2||name.length>44||/([^\s])\1{3}|[|\\<>{}^_=~\[\]@#$?!]|[^\p{L}\p{M}\d\s&%().,'’·・+\/\-]/u.test(name))continue;
    const flat=name.replace(/\s/g,"");
    const letters=flat.match(/\p{L}/gu)||[];
    if(letters.length<2||letters.length/flat.length<0.6||/^\d+[年月日]/.test(flat))continue;
    if(/^(?:ml|mg|kg|oz|kcal|100%|新上市|期間限定|品名|名稱|規格|原味|無添加|商品名|台湾製造|新包裝|容量|內容量|無糖|低糖|淨重|NET|NEW|PRODUCT)$/i.test(flat))continue;
    if(!/^[a-z\d]/i.test(flat)&&!/\p{Script=Han}|[ぁ-ヿ가-힣ก-๛]/u.test(flat))continue;
    if(!/[^\x00-\x7f]/.test(flat)&&(!/[a-z]{3}/i.test(flat)||/^(?:[a-z]\s+){2,}/i.test(name)))continue;
    if((/[가-힣]/.test(name)&&lang!=="kor")||(/[ぁ-ヺ]/.test(name)&&lang!=="jpn")||(/[ก-๛]/.test(name)&&lang!=="tha")||(/\p{Script=Han}/u.test(name)&&lang==="eng"))continue;
    if(line.words?.some(w=>Number(w.confidence)<30&&String(w.text||"").trim().length>1))continue;
    const height=Math.max(0,(line.bbox?.y1-line.bbox?.y0)||0);
    results.push({name,score:conf+Math.min(10,height/10)+(unit?3:0)});
  }
  const seen=new Set(),names=[];
  for(const {name} of results.sort((a,b)=>b.score-a.score)){
    const key=name.toLowerCase().replace(/\s/g,"");
    if(!seen.has(key)){seen.add(key);names.push(name)}
    if(names.length===3)break;
  }
  return {spec,names};
}
function digitsOf(value){
  return String(value??"").normalize("NFKC").replace(/[\s-]/g,"");
}
function validCode(s){
  return /^(?:\d{8}|\d{12,14})$/.test(s)&&!/^0+$/.test(s)&&[...s].reverse().reduce((sum,n,i)=>sum+Number(n)*(i%2?3:1),0)%10===0;
}
function expandUPC(s){
  if(!/^[01]\d{7}$/.test(s))return "";
  const [n,a,b,c,d,e,f,z]=s;
  const full=n+(f<3?a+b+f+"0000"+c+d+e:f==="3"?a+b+c+"00000"+d+e:f==="4"?a+b+c+d+"00000"+e:a+b+c+d+e+"0000"+f)+z;
  return validCode(full)?full:"";
}
function scannedCode(value,format){
  const s=digitsOf(value);
  if(/upc_?e$/i.test(format||"")&&s.length===8)return expandUPC(s);
  return validCode(s)?s:(!format?expandUPC(s):"");
}
function codeKey(value){
  const s=digitsOf(value);
  return validCode(s)?s.padStart(14,"0"):s;
}
function queryCode(s){
  const k=codeKey(s);
  return k.startsWith("000000")?k.slice(6):k.startsWith("0")?k.slice(1):k;
}
async function nativeReader(){
  try{
    const formats=await BarcodeDetector.getSupportedFormats();
    const wanted=["ean_13","ean_8","upc_a","upc_e","itf"].filter(x=>formats.includes(x));
    return wanted.includes("ean_13")?new BarcodeDetector({formats:wanted}):null;
  }catch{return null}
}
function fallbackReader(id){
  const f=window.Html5QrcodeSupportedFormats;
  if(!f)return new Html5Qrcode(id);
  return new Html5Qrcode(id,{formatsToSupport:[f.EAN_13,f.EAN_8,f.UPC_A,f.UPC_E,f.ITF],useBarCodeDetectorIfSupported:false,verbose:false});
}
let lookupId=0;
async function fetchOffProduct(host, barcode,report){
  try{
    const res=await fetchWithTimeout("https://"+host+"/api/v2/product/"+barcode+".json?lc=zh&cc=tw&fields=code,product_name_zh_tw,product_name_zh_Hant,"+OFF_FIELDS,3000);
    if(res.status===404)return null;
    if(!res.ok)throw Error();
    const data=await res.json(),p=data.product;
    if(Number(data.status)===0)return null;
    if(!p||Number(data.status)!==1||((p.code||data.code)&&codeKey(p.code||data.code)!==codeKey(barcode)))throw Error();
    if(!p.code&&!data.code)return null;
    if(data.code&&codeKey(data.code)!==codeKey(barcode))return null;
    return {host,product:{...p,code:p.code||data.code}};
  }catch{report.errors++;return null}
}
// 資料庫沒圖時，用品牌+品名在 Open Food Facts 搜尋同系列商品圖片
async function searchOffImage(queries, brand){
  for (const q of queries) {
    if (!q.trim()) continue;
    try {
      const res = await fetchWithTimeout("https://world.openfoodfacts.org/api/v2/search" +
        "?search_terms=" + encodeURIComponent(q) +
        "&fields=product_name,product_name_zh,product_name_en,brands," +
        "image_front_url,image_url,code&page_size=10&lc=zh");
      if (!res.ok) continue;
      const data = await res.json();
      const products = (data && data.products) || [];
      const brandKey = String(brand || "").toLowerCase().split(/[\s-]/)[0];
      const hit = products.find(x => {
        if (!(x.image_front_url || x.image_url)) return false;
        const brands = String(x.brands || "").toLowerCase();
        const pname = [x.product_name, x.product_name_zh, x.product_name_en]
          .filter(Boolean).join(" ").toLowerCase();
        return !brandKey || brands.includes(brandKey) ||
          hasChinese(x.brands) || pname.includes("soy") ||
          pname.includes("豆漿") || pname.includes(brandKey);
      });
      if (hit) return normalizeImageUrl(hit.image_front_url || hit.image_url);
    } catch(e) { /* 繼續下一個查詢 */ }
  }
  return "";
}
// 再找不到時用 Openverse 圖片搜尋（只採用標題含品牌或品名關鍵字的結果）
async function searchOpenverseImage(query, keywords){
  try {
    const res = await fetchWithTimeout("https://api.openverse.org/v1/images/?q=" +
      encodeURIComponent(query) + "&page_size=10");
    if (!res.ok) return "";
    const data = await res.json();
    const keys = keywords.map(k => String(k || "").toLowerCase())
      .filter(k => k.length >= 3);
    const hit = ((data && data.results) || []).find(x => {
      const title = String(x.title || "").toLowerCase();
      return x.url && keys.some(k => title.includes(k));
    });
    return hit ? normalizeImageUrl(hit.url) : "";
  } catch(e) { return ""; }
}
async function searchWikimediaImage(queries){
  for (const q of queries) {
    if (!q.trim()) continue;
    try {
      const res = await fetchWithTimeout("https://commons.wikimedia.org/w/api.php" +
        "?action=query&generator=search&gsrnamespace=6&gsrlimit=5" +
        "&gsrsearch=" + encodeURIComponent(q) +
        "&prop=imageinfo&iiprop=url&iiurlwidth=600&format=json&origin=*");
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values((data.query && data.query.pages) || {});
      for (const pg of pages) {
        const info = pg.imageinfo && pg.imageinfo[0];
        const url = info && (info.thumburl || info.url);
        if (url && /\.(jpe?g|png|webp)(\?|$)/i.test(url))
          return normalizeImageUrl(url);
      }
    } catch(e) { /* 繼續 */ }
    try {
      const res = await fetchWithTimeout("https://zh.wikipedia.org/w/api.php" +
        "?action=query&generator=search&gsrlimit=5" +
        "&gsrsearch=" + encodeURIComponent(q) +
        "&prop=pageimages&piprop=thumbnail&pithumbsize=600" +
        "&format=json&origin=*");
      if (!res.ok) continue;
      const data = await res.json();
      const pages = Object.values((data.query && data.query.pages) || {});
      for (const pg of pages) {
        const url = pg.thumbnail && pg.thumbnail.source;
        if (url) return normalizeImageUrl(url);
      }
    } catch(e) { /* 繼續 */ }
  }
  return "";
}
// 已查證的台灣商品對照：自動來源查不到名稱/圖片時的保底
const KNOWN_PRODUCTS = {
  "7622202006548": {
    name: "泰國Clorets西瓜風味無糖薄荷錠15.4g", brand: "Clorets"
  },
  "4710088435323": {
    name: "統一陽光低糖高纖豆漿400ml", brand: "統一陽光", market:"TW",
    image: "https://tb-static.uber.com/prod/image-proc/processed_images/" +
      "c22de0230d34af296479a0b2803b33c7/" +
      "b4665c191b34baf3d0e0fa45dfdd3d1d.jpeg",
    productUrl: "https://shop.pxgo.com.tw/hourArrive/goods/" +
      "254020-21320051-4710088435323"
  }
};
// 台灣通路提供線索。只有相符的 GTIN 和同一筆商品資料能作為條碼結果。
const normLabel=v=>String(v??"").normalize("NFKC").toLowerCase().replace(/臺/g,"台")
  .replace(/毫升|毫公升/g,"ml").replace(/公克/g,"g").replace(/公斤/g,"kg").replace(/公升/g,"l")
  .replace(/[\s·・\-_/／【】()]/g,"");
function containsLabel(name,label){
  const a=normLabel(name),b=normLabel(label);
  const tokens=v=>String(v||"").normalize("NFKC").trim().toLowerCase().replace(/[^a-z0-9]+/g," ");
  if(/^[a-z][a-z0-9 -]*$/i.test(label||"")&&(" "+tokens(name)+" ").includes(" "+tokens(label)+" "))return true;
  if(!b)return false;
  let i=-1;
  while((i=a.indexOf(b,i+1))>=0){
    const left=a[i-1]||"",right=a[i+b.length]||"";
    if(/^\d/.test(b)&&/[\d.]/.test(left))continue;
    if(/^[a-z]/.test(b)&&/[a-z]/.test(left))continue;
    if(/[a-z]$/.test(b)&&/[a-z]/.test(right))continue;
    if(/\d$/.test(b)&&/\d/.test(right))continue;
    return true;
  }
  return false;
}
function distinctParts(...parts){
  const result=[];
  for(const value of parts){
    const part=String(value||"").trim();
    if(part&&!result.some(other=>containsLabel(other,part)))result.push(part);
  }
  return result;
}
function cardFacts(i){
  const badge=expiryBadge(i),date=nearestExpiry(i);
  const detail=distinctParts(i.name,i.brand,i.spec,i.location).slice(1);
  if(date&&!badge)detail.push(date+" 到期");
  return '<div class="meta">'+esc(detail.join(" · "))+'</div>'+
    (badge||isLow(i)?'<div class="flags">'+badge+(isLow(i)?'<span class="badge danger">低庫存</span>':"")+'</div>':"");
}
function sizeOf(text){
  const s=normLabel(text);
  const size=s.match(/(\d+(?:\.\d+)?)(kg|ml|mg|g|l|oz)(?![a-wyz])/);
  const count=s.match(/(?:×|x|\*)(\d+)(?![\d.])/i)||s.match(/(\d+)(?:入|瓶裝|罐裝|袋裝|盒裝|包裝)/);
  const qty=size?Number(size[1])*({kg:1000,l:1000,mg:.001}[size[2]]||1):0;
  return {size:qty?qty+(/l/.test(size[2])?"ml":size[2]==="oz"?"oz":"g"):"",units:count?Number(count[1]):null};
}
function conflicts(a,b){
  const x=sizeOf(a),y=sizeOf(b);
  if(x.size&&y.size&&x.size!==y.size)return true;
  return Boolean((x.units&&y.units&&x.units!==y.units)||
    (x.size&&y.size&&(x.units||1)!==(y.units||1)));
}
function twInfo(x){
  const twName=[x["product_name_zh-TW"],x.product_name_zh_tw,x.product_name_zh_Hant,x["product_name_zh-Hant"]]
    .find(v=>!badText(v)&&v.length<=256&&hasChinese(v)&&v.trim());
  const twMarket=[x.countries_tags,x.countries,x.countries_zh].flat()
    .some(v=>String(v||"").split(/[,;、]/).some(c=>/^(?:(?:en|zh):)?(?:台灣|臺灣|台湾|taiwan|tw)$/i.test(c.trim())));
  const name=[twName,x.product_name_zh,x.product_name,x.product_name_ja,x.product_name_ko,x.product_name_th,x.product_name_en]
    .find(v=>!badText(v)&&v.trim()&&v.length<=256);
  return {name:name?.trim(),twMarket,twName:!!twName,
    score:(twName?8:0)+(twMarket?4:0)+(name&&hasChinese(name)?1:0)};
}
function marketProduct(hit,input){
  if(!hit)return null;
  const x=hit.product,info=twInfo(x);
  if(!info.name||!x.code||codeKey(x.code)!==codeKey(input))return null;
  const field=(...list)=>list.find(v=>typeof v==="string"&&!badText(v)&&v.trim()&&v.length<=256)?.trim()||"";
  const spec=field(x.quantity),brand=field(x.brands_zh,x.brands,x.brands_en).split(",")[0].trim();
  if(conflicts(info.name,spec))return null;
  const source=hit.host.includes("foodfacts")?"Open Food Facts":hit.host.includes("beautyfacts")?"Open Beauty Facts":"Open Products Facts";
  const producer=field(x.manufacturer,x.manufacturers);
  return {barcode:input,name:info.name,score:info.score,exact:true,tw:info.twMarket||info.twName,
    source:(info.twMarket?"台灣販售":info.twName?"繁中品名":"全球條碼")+" · "+source,
    spec,brand,manufacturer:producer,origin:countryZh(field(x.manufacturing_places_zh,x.manufacturing_places)),
    category:source==="Open Food Facts"?"食品":source==="Open Beauty Facts"?"美妝":"",
    image:normalizeImageUrl(x.image_front_url||x.image_url||x.image_front_small_url),
    productUrl:"https://"+hit.host+"/product/"+encodeURIComponent(queryCode(input)),qty:1};
}
function chooseProduct(hits,code,ref={}){
  const results=hits.map(hit=>marketProduct(hit,code)).filter(Boolean)
    .filter(i=>!conflicts([ref.name,ref.spec].join(" "),[i.name,i.spec].join(" ")));
  results.sort((a,b)=>b.score-a.score);
  const best=results[0];
  if(!best)return null;
  // A localised name never overrides conflicting pack sizes or an unrelated existing name.
  const clash=results.some(i=>conflicts(best.spec||best.name,i.spec||i.name)||
    (i.tw&&best.tw&&hasChinese(i.name)&&hasChinese(best.name)&&!relatedNames(i.name,best.name)));
  return {...best,review:clash||!best.tw||Boolean(ref.name&&!relatedNames(ref.name,best.name))};
}
function relatedNames(a,b){
  const core=v=>normLabel(v).replace(/\d+(?:\.\d+)?(?:mg|ml|kg|oz|g|l|入)?/g,"");
  const x=core(a),y=core(b);
  if(!x||!y)return false;
  if(x===y)return true;
  if(Math.min(x.length,y.length)>=2&&(x.includes(y)||y.includes(x)))return true;
  return false;
}
function twSuggestions(offers,code,ref={}){
  const seen=new Set(),items=[];
  for(const o of offers||[]){
    const raw=String(o.title||"").trim().normalize("NFKC");
    const numbers=raw.match(/(?<!\d)(?:\d{12,14}|\d{8})(?!\d)/g)||[];
    if(numbers.some(n=>validCode(n)&&codeKey(n)!==codeKey(code)))continue;
    const name=raw.replace(/(?<!\d)(?:\d{12,14}|\d{8})(?!\d)/g,n=>codeKey(n)===codeKey(code)?"":n)
      .replace(/^[\s\-|·]+|[\s\-|·]+$/g,"").trim();
    if(!name||name.length>160||badText(name)||!hasChinese(name)||seen.has(normLabel(name)))continue;
    if(conflicts(name,[ref.name,ref.spec].join(" ")))continue;
    if(ref.name&&hasChinese(ref.name)&&!relatedNames(ref.name,name))continue;
    if(ref.name&&normLabel(name)===normLabel(ref.name))continue;
    seen.add(normLabel(name));items.push(name);
    if(items.length>=3)break;
  }
  return items;
}
async function fetchProductByBarcode(input,report={errors:0},ref={}){
  const code=queryCode(input),known=KNOWN_PRODUCTS[code];
  if(known){
    const tw=known.market==="TW";
    if(!conflicts(known.name,ref.spec)&&!conflicts(known.name,ref.name)){
      return {...known,barcode:input,category:"食品",qty:1,exact:true,tw,
        review:!tw||!!(ref.name&&!relatedNames(ref.name,known.name)),
        source:tw?"台灣通路 · 內建條碼":"國際商品 · 內建條碼"};
    }
    return null;
  }
  const hosts=["world.openfoodfacts.org","world.openproductsfacts.org","world.openbeautyfacts.org"];
  const hits=await Promise.all(hosts.map(host=>fetchOffProduct(host,code,report)));
  const best=chooseProduct(hits,input,ref);
  if(best)return best;
  const upc=await upcLookup(input,report);
  if(!upc||conflicts(upc.name,upc.spec)||conflicts(upc.spec||upc.name,ref.spec||ref.name))return null;
  return {...upc,tw:false,review:true,source:"全球條碼 · UPCitemdb"};
}
const barcodeFields={name:"品名",brand:"品牌",spec:"規格",category:"分類",manufacturer:"製造廠商",origin:"產地",image:"照片",productUrl:"商品網址"};
function addMissing(prefix,product){
  const filled=[];
  for(const [key,label] of Object.entries(barcodeFields)){
    const el=$(prefix+"-"+key);
    if(!el||el.value.trim()||!product[key])continue;
    const value=key==="image"?normalizeImageUrl(product[key]):key==="productUrl"?safeLink(product[key]):String(product[key]).trim();
    if(value){el.value=value;filled.push(label)}
  }
  if(filled.includes("照片"))updateImagePreview(prefix);
  return filled;
}
function existingProduct(code,except=""){
  return code&&state.items.find(i=>i.id!==except&&codeKey(i.barcode)===codeKey(code));
}
function showExisting(prefix,item){
  if(prefix==="e"){$("editSearchMsg").textContent="已有「"+item.name+"」使用此條碼，請編輯原商品。";return}
  $("lookupMsg").textContent="家庭庫存已有這件商品，請直接增加批次。";
  openEditDialog(item);
}
// Run both lookups concurrently. A stalled price service must not block a GTIN match.
async function lookupForForm(prefix,code,current){
  const box=$(prefix+"-matches"),msg=$(prefix+"-source");
  const ref={name:$(prefix+"-name").value.trim(),spec:$(prefix+"-spec").value.trim()};
  const report={errors:0};
  box.replaceChildren();msg.textContent="正在比對台灣通路與商品條碼…";
  const query=queryCode(code);
  const priceTask=KNOWN_PRODUCTS[query]?.market==="TW"||ref.name?null:
    fetchFeebeePrices([...new Set([code,query])],3000).catch(()=>null);
  let found=null;
  try{found=await fetchProductByBarcode(code,report,ref)}catch{report.errors++}
  if(!current())return null;
  const tw=document.createElement("div");
  box.append(tw);
  function button(parent,label,fn){
    const b=document.createElement("button");
    b.type="button";b.className="choice6";b.textContent=label;
    b.onclick=()=>{if(current())fn()};
    parent.append(b);
  }
  if(found&&!found.review){
    const fields=addMissing(prefix,found);
    msg.textContent=found.source+(fields.length?" · 已補上"+fields.join("、"):" · 沒有需補的空欄");
    return found;
  }
  if(found){
    msg.textContent=found.source+" · 請核對品名及包裝";
    const label=distinctParts(found.name,found.spec).join(" · ");
    button(box,"採用條碼資料 · "+label,()=>{
      if(!current())return;
      const changed=addMissing(prefix,found);
      msg.textContent=found.source+(changed.length?" · 已補上"+changed.join("、"):" · 已保留原有欄位");
      box.replaceChildren();
    });
  }else{
    msg.textContent=report.errors?"部分商品庫未回應，已保留條碼。":"沒有符合條碼與包裝的資料，請填寫品名。";
  }
  if(priceTask&&!ref.name){
    priceTask.then(offers=>{
      if(!current()||!offers||$(prefix+"-name").value.trim())return;
      const names=twSuggestions(offers,code,{name:found?.name||"",spec:ref.spec||found?.spec||""});
      if(!names.length)return;
      const hint=document.createElement("p");hint.className="small";
      hint.textContent="台灣飛比 · 條碼未驗證，點選只填品名";
      tw.append(hint);
      for(const name of names)button(tw,name,()=>{
        const input=$(prefix+"-name");
        if(!input.value.trim()){input.value=name;$(prefix+"-nameResults").replaceChildren();$(prefix+"-searchMsg").textContent="";box.replaceChildren();msg.textContent="已選台灣通路品名，請確認後儲存。";input.focus()}
      });
    });
  }
  return null;
}
async function lookupBarcode(value,prefix="f"){
  const c=ctx;if(!c)return;
  const edit=prefix==="e",seq=invalidateReads(prefix),id=edit?lookupId:++lookupId;
  const input=$(prefix+"-barcode"),raw=digitsOf(value),code=scannedCode(raw);
  const msg=edit?$("editSearchMsg"):$("lookupMsg");
  $(prefix+"-matches").replaceChildren();$(prefix+"-source").textContent="";
  msg.textContent="";
  if(!edit){$("packStatus").textContent="";$("lookupLinks").replaceChildren();marketLinks(code)}
  $(prefix+"-searchMsg").textContent="";$(prefix+"-nameResults").replaceChildren();
  const item=existingProduct(code||raw,edit?$("e-id").value:"");
  if(item){showExisting(prefix,item);return}
  if(!code){msg.textContent=raw?"條碼檢查碼或位數不符，請核對包裝。":"請先輸入或掃描條碼。";return}
  if(!edit&&input.value&&codeKey(input.value)!==codeKey(code)&&!confirm("要改用新條碼嗎？已填寫的資料會保留。"))return;
  input.value=code;
  const current=()=>ctx===c&&readSeq[prefix]===seq&&input.value===code&&(edit?$("editDialog").open:lookupId===id);
  if(!edit)$("itemForm").scrollIntoView({block:"start"});
  await lookupForForm(prefix,code,current);
}
$("itemForm").addEventListener("input",e=>{
  if(e.target.id==="retryLang")return;
  lookupId++;invalidateReads("f");$("packStatus").textContent="";$("lookupLinks").replaceChildren();$("lookupMsg").textContent="";
  if(e.target.id==="f-name"||e.target.id==="f-barcode"){
    $("f-nameResults").replaceChildren();$("f-searchMsg").textContent="";
    if(e.target.id==="f-barcode")marketLinks(digitsOf(e.target.value));
  }
});
$("btnEditSearch").addEventListener("click",()=>{
  const code=$("e-barcode").value.trim();
  if(code)lookupBarcode(code,"e");else searchByName("e");
});
$("btnLookup").addEventListener("click",() => lookupBarcode($("f-barcode").value));
$("f-barcode").addEventListener("keydown",e=>{
  if(e.key==="Enter"){e.preventDefault();lookupBarcode(e.target.value)}
});

/* ===== 相機掃碼 =====
   優先 BarcodeDetector API（Chrome/Android 原生支援）；
   不支援時（iOS Safari 等）動態載入 html5-qrcode（jsdelivr CDN）。
   註：html5-qrcode 未加 SRI，因無法確認該版本檔案的正確雜湊值，
   加錯會導致載入失敗；版本已釘選 2.3.8。 */
let scanStream = null, scanRAF = null, html5Qr = null, scanning = false, scanEpoch=0;
function loadHtml5Qrcode(){
  if (window.Html5Qrcode) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/html5-qrcode@2.3.8/html5-qrcode.min.js";
    s.onload = resolve;
    s.onerror = () => reject(new Error("掃碼函式庫載入失敗"));
    document.head.appendChild(s);
  });
}
function onBarcodeFound(code){
  stopScan();
  toast("掃到條碼：" + code);
  lookupBarcode(code);
}
async function startScan(){
  if (scanning||!ctx) return;
  const c=ctx, epoch=++scanEpoch;
  const box = $("scanBox");
  box.style.display = "block";
  $("btnScan").style.display = "none";
  $("btnStopScan").style.display = "";
  scanning = true;
    lookupId++;$("lookupLinks").replaceChildren();$("lookupMsg").textContent="將整排條碼置於畫面中央，左右留白，避免反光。";
  try {
    const detector=await nativeReader();
    if(ctx!==c||scanEpoch!==epoch)return;
    if (detector) {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: {ideal:"environment"},width:{ideal:1600},height:{ideal:900} }, audio: false
      });
      if(ctx!==c||scanEpoch!==epoch){stream.getTracks().forEach(t=>t.stop());return;}scanStream=stream;
      box.innerHTML = '<video id="scanVideo" playsinline muted></video>';
      const video = $("scanVideo");
      video.srcObject = scanStream;
      await video.play();
      const tick = async () => {
        if (!scanning||ctx!==c||scanEpoch!==epoch) return;
        try {
          const codes = await detector.detect(video);
          const code=codes.map(x=>scannedCode(x.rawValue,x.format)).find(Boolean);
          if (ctx===c&&scanEpoch===epoch&&code) { onBarcodeFound(code); return; }
        } catch(e) { /* 單幀辨識失敗，繼續下一幀 */ }
        scanRAF = requestAnimationFrame(tick);
      };
      tick();
    } else {
      await loadHtml5Qrcode();
      if(ctx!==c||scanEpoch!==epoch)return;
      box.innerHTML = '<div id="html5qr"></div>';
      html5Qr = fallbackReader("html5qr");
      const reader=html5Qr;
      await reader.start(
        { facingMode: "environment" },
        { fps: 10 },
        (decoded,result) => {const code=scannedCode(decoded,result?.result?.format?.formatName);if(code&&ctx===c&&scanEpoch===epoch)onBarcodeFound(code);},
        () => {}
      );
      if(epoch!==scanEpoch||ctx!==c)try{await reader.stop()}catch{}
    }
  } catch(e) {
    if(epoch!==scanEpoch||ctx!==c)return;
    stopScan();
    $("lookupMsg").textContent =
      "無法開啟相機（" + (e && e.message ? e.message : e) +
      "）。請確認已允許相機權限、且網址為 https；也可改用上傳照片或手動輸入條碼。";
  }
}
function stopScan(){
  scanEpoch++;scanning = false;
  if (scanRAF) cancelAnimationFrame(scanRAF);
  scanRAF = null;
  if (scanStream) { scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
  if (html5Qr) {
    const q = html5Qr; html5Qr = null;
    Promise.resolve().then(()=>q.stop()).catch(() => {}).finally(() => { try { q.clear(); } catch(e) {} });
  }
  $("scanBox").style.display = "none";
  $("scanBox").innerHTML = "";
  $("btnScan").style.display = "";
  $("btnStopScan").style.display = "none";
}
$("quickScan")?.addEventListener("click",()=>{switchView("add");startScan()});
$("btnScan").addEventListener("click", startScan);
$("btnStopScan").addEventListener("click", stopScan);
async function readPackCode(file,id){
  const reader=await nativeReader();
  if(reader)try{
    const bmp=await createImageBitmap(file);
    try{
      const codes=[...new Set((await reader.detect(bmp)).map(x=>scannedCode(x.rawValue,x.format)).filter(Boolean))];
      if(codes.length)return codes;
    }finally{bmp.close()}
  }catch{}
  const tmp=document.createElement("div");tmp.id="pack-reader-"+id;tmp.hidden=true;
  try{
    await loadHtml5Qrcode();document.body.append(tmp);
    const r=fallbackReader(tmp.id);
    const result=r.scanFileV2?await r.scanFileV2(file,false):{decodedText:await r.scanFile(file,false)};
    return [scannedCode(result.decodedText,result.result?.format?.formatName)].filter(Boolean);
  }catch{return []}finally{tmp.remove()}
}
async function packCanvas(file){
  const img=new Image(),url=URL.createObjectURL(file);
  try{
    img.src=url;await img.decode();
    const canvas=document.createElement("canvas");
    function draw(size){
      const scale=Math.min(1,size/Math.max(img.naturalWidth,img.naturalHeight));
      canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
      canvas.getContext("2d").drawImage(img,0,0,canvas.width,canvas.height);
    }
    let image="";
    for(const size of [620,480,340,240]){
      draw(size);image=canvas.toDataURL("image/jpeg",0.71);
      if(image.length<=75000)break;
    }
    if(!normalizeImageUrl(image))throw Error();
    draw(1600);
    return {image,canvas};
  }finally{URL.revokeObjectURL(url)}
}
function autoAllowed(auto,code,found,fresh){
  return !!(auto&&fresh&&validCode(code)&&found?.exact&&found.name?.trim()&&codeKey(code)===codeKey(found.barcode));
}
async function recordPack(file){
  const c=ctx;
  if(!file||!c)return;
  const status=$("packStatus");
  if(file.size>20*1024*1024){status.textContent="照片超過 20 MB，請縮小再試。";return}
  const existingCode=digitsOf($("f-barcode").value);
  const fresh=!existingCode&&!$("f-id").value&&!FIELDS.some(k=>{const el=$("f-"+k);return el.value&&el.value!==el.defaultValue&&k!=="qty"})&&$("f-qty").value==="1";
  const auto=$("packAuto").checked;
  if($("f-name").value.trim()&&!existingCode&&!confirm("目前表單已有品名，是否保留品名並將照片附到這件商品？"))return;
  if($("f-image").value&&!confirm("將替換表單內的商品照片，繼續嗎？"))return;
  stopScan();
  invalidateReads("f");
  const id=++lookupId,current=()=>ctx===c&&id===lookupId;
  $("lookupLinks").replaceChildren();$("lookupMsg").textContent="";
  status.textContent="讀取條碼與壓縮照片中…";
  let photo,codes;
  try{[photo,codes]=await Promise.all([packCanvas(file),readPackCode(file,id)])}
  catch{if(current())status.textContent="無法讀取照片，請改用 JPG 或 PNG。";return}
  if(!current())return;
  if(codes.length>1){status.textContent="照片中有多個條碼，請只拍一件商品。";return}
  const code=codes[0]||"";
  if(existingCode&&code&&codeKey(existingCode)!==codeKey(code)){status.textContent="照片條碼與表單不同，已保留原資料。請清空表單後重新拍攝。";return}
  const barcode=code||existingCode;
  const item=existingProduct(barcode);
  if(item){status.textContent="已在庫存中，請確認批次，未自動新增或更換圖片。";openEditDialog(item);return}
  $("f-image").value=photo.image;updateImagePreview("f");
  lastPack=null;$("ocrRetry").hidden=true;
  $("f-nameResults").replaceChildren();$("f-searchMsg").textContent="";
  if(code)$("f-barcode").value=code;
  marketLinks(barcode);
  let found=null;
  if(code){
    status.textContent="條碼已讀取，正在比對台灣商品。";
    found=await lookupForForm("f",code,current);
    if(!current())return;
  }
  if(found){
    if(autoAllowed(auto,code,found,fresh)&&$("packAuto").checked&&!pendingConflict&&$("itemForm").checkValidity()){
      const data=collectForm("f");
      if(data.image&&data.qty===1&&data.barcode===code&&!state.items.some(i=>codeKey(i.barcode)===codeKey(code))&&saveItem(data,"")){
        clearForm();switchView("home");toast("已新增 1 件「"+data.name+"」，同步狀態請看上方。");return;
      }
    }
    status.textContent="已附照片，請確認後儲存。";
  }else{
    lastPack=photo.canvas;
    $("retryLang").value=$("packLang").value;
    status.textContent="已附照片，正在讀取品名…";
    const lang=packLanguage($("packLang").value,barcode);
    try{
      const words=await recognizePack(photo.canvas,lang,current);
      if(!current()||!words)return;
      if(!$("f-name").value.trim())showWords("f",words);
    }catch{
      if(!current())return;
      $("f-searchMsg").textContent="已保留照片。文字辨識失敗，請改語言或手動輸入。";
    }
    $("ocrRetry").hidden=false;status.textContent="";
    $("itemForm").scrollIntoView({block:"start"});return;
  }
  $("f-searchMsg").textContent=status.textContent;status.textContent="";
  $("itemForm").scrollIntoView({block:"start"});
}
$("takePack").onclick=()=>$("packCamera").click();
$("quickPhoto").onclick=()=>{switchView("add");$("packCamera").click()};
$("pickPack").onclick=()=>$("packGallery").click();
for(const id of ["packCamera","packGallery"])$(id).onchange=e=>{
  const file=e.target.files[0];e.target.value="";const c=ctx;recordPack(file).catch(()=>{if(c===ctx)$("packStatus").textContent="建檔中斷，請檢查庫存與表單後再試。"});
};
$("translatePack").onclick=async()=>{
  const c=ctx,id=lookupId,el=$("f-name"),name=el.value.trim();
  if(!name)return toast("請先填入品名");
  $("f-searchMsg").textContent="翻譯品名中…";
  const translated=await translateToZh(name);
  if(c!==ctx||id!==lookupId||el.value.trim()!==name)return;
  if(translated)el.value=translated.slice(0,250);
  $("f-searchMsg").textContent=translated?"原名 "+name:"無可用翻譯，已保留原名。";
};

$("photoInput").addEventListener("change", async e => {
  const c=ctx;
  const file = e.target.files[0];
  if (!file||!c) return;
  stopScan();const photoEpoch=++lookupId;
  $("lookupMsg").textContent = "辨識照片中…";
  try {
    let code = null;
    const detector=await nativeReader();
    if(detector)try{
      const bitmap=await createImageBitmap(file);
      try{code=(await detector.detect(bitmap)).map(x=>scannedCode(x.rawValue,x.format)).find(Boolean)}
      finally{bitmap.close()}
    }catch{}
    if (!code) {
      await loadHtml5Qrcode();
      const tmp = document.createElement("div");
      tmp.id = "html5qr-file"; tmp.style.display = "none";
      document.body.appendChild(tmp);
      try {
        const reader=fallbackReader("html5qr-file");
        const result=reader.scanFileV2?await reader.scanFileV2(file,false):{decodedText:await reader.scanFile(file,false)};
        code=scannedCode(result.decodedText,result.result?.format?.formatName);
      } finally { tmp.remove(); }
    }
    if(ctx!==c||photoEpoch!==lookupId)return;
    if (code) onBarcodeFound(code);
    else $("lookupMsg").textContent = "照片裡辨識不到條碼，請換一張更清楚、條碼佔畫面較大的照片，或手動輸入。";
  } catch(err) {
    if(ctx===c&&photoEpoch===lookupId)$("lookupMsg").textContent="未讀到有效商品條碼，請拍清楚整排黑白線與兩側留白，或輸入下方數字。";
  } finally {
    e.target.value = "";
  }
});

/* ===== 匯出 / 匯入 ===== */
$("btnExport").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(state, null, 2)],
    { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "product-tracker-" + todayStr() + ".json";
  a.click();
  URL.revokeObjectURL(a.href);
});
$("importInput").addEventListener("change", async e => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    if (!parsed || !Array.isArray(parsed.items)) throw new Error("格式不符");
    if (!confirm("匯入 " + parsed.items.length + " 筆商品，覆蓋目前資料？")) return;
    const validated = SEC.validate(parsed);
    if(!ctx||pendingConflict)throw Error("請先處理家庭同步衝突");
    state = validated;
    touch(); renderAll();
    toast("匯入完成");
  } catch(err) {
    toast("匯入失敗，原資料未覆寫："+err.message);
  } finally { e.target.value = ""; }
});

/* ===== 分頁切換與啟動 ===== */
function switchView(name){
  document.querySelectorAll(".view").forEach(v =>
    v.classList.toggle("active", v.id === "view-" + name));
  document.querySelectorAll(".fab-stack button").forEach(b =>
    b.classList.toggle("active", b.dataset.view === name));
  if (name !== "add") {stopScan();lookupId++;invalidateReads("f");lastPack=null;$("ocrRetry").hidden=true;$("entryOptions").open=false;$("packAuto").checked=false;$("packStatus").textContent="";$("lookupLinks").replaceChildren();$("lookupMsg").textContent=""}
  window.scrollTo({ top: 0 });
}
document.querySelectorAll(".fab-stack button").forEach(b =>
  b.addEventListener("click", () => switchView(b.dataset.view)));

renderAll();
refreshSyncStatus();
void initAuth();

