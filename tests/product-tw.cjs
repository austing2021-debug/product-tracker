// Run with node tests/product-tw.cjs. All network and camera outputs are fixtures.
"use strict";
const fs=require("node:fs"), path=require("node:path"), vm=require("node:vm");
const assert=require("node:assert/strict");
const root=path.join(__dirname,"..");
const html=fs.readFileSync(path.join(root,"index.html"),"utf8");
const code=fs.readFileSync(path.join(root,"app.js"),"utf8");
const sec=require("../security.js");
const TW="4710088435323",IT="8001250219169",US="051000025494";
const nodes={};
function node(tag){
  return {tag,id:"",style:{},dataset:{},children:[],value:"",textContent:"",open:false,
    setAttribute(k,v){this[k]=v},listeners:{},addEventListener(k,f){this.listeners[k]=f},querySelector(){return null},scrollIntoView(){},focus(){},
    close(){this.open=false},showModal(){this.open=true},reset(){},checkValidity(){return true},
    classList:{toggle(){}},replaceChildren(){this.children=[]},append(...a){this.children.push(...a)}};
}
for(const [,id] of html.matchAll(/\bid="([^"]+)"/g)){
  assert(!nodes[id],"duplicate DOM id "+id); nodes[id]=node(id);nodes[id].id=id;
}
const $=id=>{assert(nodes[id],"missing "+id);return nodes[id]};
const lots={f:[{qty:1}],e:[]};
function fakeRow(b){return {dataset:{batchId:b.id||"b"},querySelector(sel){let key=sel.match(/data-batch="(\w+)"/)[1];return {value:String(b[key]??"")}}}}
const document={getElementById:$,querySelectorAll:sel=>sel.includes(".batch-row")?lots[sel.includes("newBatchEditor")?"f":"e"].map(fakeRow):[],createElement:node,addEventListener(){}};
const noop=()=>{};
const sandbox={crypto:require('node:crypto').webcrypto,document,window:{TrackerSecurity:sec,addEventListener:noop,scrollTo:noop},navigator:{onLine:false},setInterval:noop,setTimeout:noop,clearTimeout:noop,confirm:()=>true};
vm.createContext(sandbox);
const run=js=>vm.runInContext(js,sandbox);
assert(code.includes("void initAuth();"));
run(code.replace("void initAuth();",""));
run("ctx={name:'測試家庭',role:'owner'};authUser={};updateUi();");
const x=sandbox;
let n=0;
function ok(v,label){assert(v,label);console.log("✓ "+label);n++}
const hit=(p,host="world.openfoodfacts.org")=>({host,product:{code:IT,...p}});
const globalHit=hit({product_name:"Test Pasta",countries_tags:["en:italy"],quantity:"500 g",brands:"Demo"});
const localHit=hit({product_name_zh_tw:"測試義大利麵",countries_tags:["en:taiwan"],quantity:"500 g",brands:"測試品牌",manufacturing_places:"Italy"},"world.openproductsfacts.org");
const offers=[{title:"測試義大利麵 500g",source:"飛比",url:"https://example.invalid/"+IT,price:99}];
const deep=o=>JSON.stringify(o);
const flatten=b=>[b,...b.children.flatMap(flatten)];
function reset(){
  for(const el of Object.values(nodes)){el.value="";el.textContent="";el.children=[]}
  $("e-id").value="edit";$("editDialog").open=true;$("f-qty").value="1";$("packLang").value="auto";
  run("state=SEC.EMPTY();lookupId++;invalidateReads('f');invalidateReads('e')");
  x.fetchOffProduct=async()=>null;x.upcLookup=async()=>null;x.fetchFeebeePrices=async()=>[];
}
async function main(){
  reset();
  for(const k of [TW,IT,US])ok(x.validCode(k),"GTIN "+k);
  ok(x.codeKey(US)===x.codeKey("0"+US),"保留 UPC 前導零，對應 EAN-13");
  ok(x.codeKey("1"+IT)!==x.codeKey(IT),"不同包裝前綴不合併");
  const a=await x.fetchProductByBarcode(TW);
  ok(a.tw&&a.exact&&a.name.includes("豆漿")&&!a.origin&&!a.manufacturer,"內建台灣條碼不虛構產地及廠商");
  for(const order of [[globalHit,localHit],[localHit,globalHit]]){
    const p=x.chooseProduct(order,IT);
    ok(p.tw&&p.name==="測試義大利麵"&&p.origin==="義大利"&&!p.manufacturer&&!p.review,"台灣資料優先，來源順序不影響結果");
  }
  ok(x.chooseProduct([hit({code:TW,product_name:"牛奶"})],IT)===null,"異碼拒絕");
  ok(x.chooseProduct([hit({product_name_zh_tw:"測試 250g",quantity:"500g"})],IT)===null,"品名與規格自相矛盾");
  ok(x.chooseProduct([localHit],IT,{spec:"250g"})===null,"拒絕表單不同規格");
  ok(x.chooseProduct([localHit],IT,{name:"番茄湯"}).review,"已有不同商品名稱需確認");
  ok(x.chooseProduct([hit({product_name:"包裝",countries:"Taiwan",brands:"AA"})],IT).origin==="","銷售國不作產地");
  ok(x.chooseProduct([hit({product_name:"鮮乳",countries:"Japan",code:TW})],TW).review,"471 或中文不代表台灣市場");
  ok(!x.conflicts("500 ml","0.5 L")&&x.conflicts("500 ml","500 ml × 6"),"等值單位與多入包裝");
  const names=x.twSuggestions([...offers,...offers,{title:"測試義大利麵 1kg"},{title:"測試義大利麵 500g × 3"},{title:"番茄湯 500g"},{title:"測試義大利麵 "+TW}],IT,{name:"測試義大利麵",spec:"500g"});
  ok(names.length===1&&names[0]===offers[0].title,"排除錯誤品名、異碼、多入裝、異規格及重複結果");
  x.fetchOffProduct=async host=>host===globalHit.host?globalHit:host===localHit.host?localHit:null;
  x.fetchFeebeePrices=async()=>offers;
  for(const prefix of ["f","e"]){
    $(prefix+"-barcode").value=IT;$(prefix+"-image").value="data:image/jpeg;base64,AAAA";
    await x.lookupBarcode(IT,prefix);
    ok($(prefix+"-name").value==="測試義大利麵"&&$(prefix+"-origin").value==="義大利"&&$(prefix+"-source").textContent.includes("台灣"),"新增與編輯一致 "+prefix);
    ok($(prefix+"-image").value==="data:image/jpeg;base64,AAAA"&&!$(prefix+"-manufacturer").value,"照片保留且未複製品牌 "+prefix);
  }
  $("e-brand").value="手填品牌";$("e-origin").value="我的產地";$("e-manufacturer").value="自填";
  await x.lookupBarcode(IT,"e");
  ok($("e-brand").value==="手填品牌"&&$("e-origin").value==="我的產地"&&$("e-manufacturer").value==="自填","不覆寫手填資料");
  reset();x.fetchOffProduct=async()=>globalHit;x.fetchFeebeePrices=()=>new Promise(()=>{});
  await Promise.race([x.lookupBarcode(IT),new Promise((_,reject)=>setTimeout(()=>reject(Error("slow Feebee")),100))]);
  ok(!$("f-name").value&&$("f-source").textContent.includes("全球條碼"),"台灣超時，全球精確候選立即顯示並標明來源");
  flatten($("f-matches")).find(b=>b.tag==="button").onclick();
  ok($("f-name").value==="Test Pasta","國際候選手動採用");
  reset();x.fetchFeebeePrices=async()=>offers;await x.lookupBarcode(IT);
  ok(!$("f-name").value&&$("f-barcode").value===IT&&run("state.items.length")===0,"飛比網址含條碼也不可自填或入庫");
  flatten($("f-matches")).find(b=>b.tag==="button").onclick();
  ok($("f-name").value===offers[0].title&&!$("f-price").value,"點選通路只填入名稱");
  reset();await x.lookupBarcode(US);ok(!$("f-name").value&&$("f-source").textContent.includes("沒有符合"),"兩邊皆無，保留手填");
  reset();x.fetchOffProduct=async()=>hit({code:"0"+US,product_name:"US soup"});
  await x.lookupBarcode(US);ok($("f-source").textContent.includes("全球")&&$("f-barcode").value===US,"UPC 正規化匹配保留原條碼");
  reset();let calls=0;x.fetchOffProduct=async()=>{calls++;return null};x.fetchFeebeePrices=async()=>{calls++;return []};
  run('state.items=[{id:"saved",name:"家庭商品",barcode:"0051000025494",batches:[]}]');
  x.openEditDialog=i=>{x.picked=i};await x.lookupBarcode(US);
  ok(x.picked?.id==="saved"&&!calls,"家庭資料精確命中優先，零外查");
  reset();let finish;x.fetchFeebeePrices=()=>new Promise(r=>finish=r);
  await x.lookupBarcode(IT);await x.lookupBarcode(TW);finish(offers);await Promise.resolve();
  ok(!flatten($("f-matches")).some(b=>b.tag==="button"),"後到的飛比結果不得覆蓋新掃描");
  reset();const batch=[{id:"lot1",date:"2026-07-02",expiry:"2021-04-01",qty:1},{id:"lot2",date:"2026-07-04",expiry:"2039-08-01",qty:2}];
  const item={id:"X",name:"統一陽光豆漿 400ml",brand:"統一陽光",spec:"400 mL",unit:"瓶",location:"冰箱",shelfLife:"12個月",batches:batch};
  const before=deep(item),card=x.cardFacts(item);
  ok(!card.includes("統一陽光")&&!card.includes("400")&&card.includes("冰箱"),"卡片不重複品牌和規格");
  ok(!x.containsLabel("麵粉 1500g","500g")&&x.containsLabel("奶茶 400毫升","400ml"),"完整規格邊界");
  ok(card.includes("已過期")&&!card.includes("2021-04-01"),"到期文字只顯示一次");
  x.renderBatchEditor(item);
  ok($("batchEditor").innerHTML.includes("2021-04-01")&&$("batchEditor").innerHTML.includes("2039-08-01")&&deep(item)===before&&sec.totalQty(item)===3,"批次、有效日期、保存期限和數量不變");
  ok(!html.includes('id="barcodeInput"')&&html.includes('id="f-barcode"'),"新增只有一個條碼欄");
  reset();
  x.stopScan=noop;x.packCanvas=async()=>({image:"data:image/jpeg;base64,AAAA",canvas:{}});
  x.readPackCode=async()=>[IT];x.fetchOffProduct=async()=>localHit;x.fetchFeebeePrices=async()=>offers;
  let saves=0;x.saveItem=()=>{saves++;return true};
  await x.recordPack({size:100});
  ok($("f-name").value==="測試義大利麵"&&$("f-image").value.endsWith("AAAA")&&!saves,"拍照使用相同台灣優先資料，保留照片");
  reset();$("packAuto").checked=true;x.fetchOffProduct=async()=>globalHit;x.fetchFeebeePrices=async()=>offers;
  x.recognizePack=async()=>({names:[],spec:""});
  await x.recordPack({size:100});
  ok(!saves&&!$("f-name").value&&$("f-source").textContent.includes("全球"),"拍照全球結果不得自動入庫");
  reset();$("packAuto").checked=true;x.fetchFeebeePrices=async()=>offers;
  await x.recordPack({size:100});
  ok(!saves&&!$("f-name").value,"拍照未驗證通路不得入庫");
  reset();$("packAuto").checked=true;x.fetchOffProduct=async()=>localHit;
  await x.recordPack({size:100});
  ok(saves===1,"明確勾選且台灣條碼吻合才自動新增");
  ok(x.containsLabel("Demo Brand Soup","Demo Brand")&&!x.containsLabel("Oatmeal Original","Oat"),"英文品牌完整詞界");
  ok(x.chooseProduct([localHit,hit({product_name_zh_tw:"巧克力",quantity:"500g"})],IT).review,"同碼兩份台灣品名衝突需人工核對");
  reset();let complete;x.fetchOffProduct=async host=>host===localHit.host?new Promise(r=>complete=r):null;
  const pending=x.lookupBarcode(IT);run("ctx={name:'另一家庭'}");complete(localHit);await pending;
  ok(!$("f-name").value&&!$("f-origin").value,"切換家庭後舊查詢不得寫入");
  ok(!/id="[ef]-(?:mfgDate|unit|expiry)"/.test(html),"移除三個商品層級欄位");
  for(const p of ["f","e"]){
    const box=$(p==="e"?"batchEditor":"newBatchEditor"),out=$(p+"-qty");
    ok(html.includes('<output id="'+p+'-qty"'),p+" 總量僅供讀取");
    lots[p]=[{qty:2,expiry:"2030-02-02"},{qty:5,expiry:"2032-03-03"}];
    box.listeners.input();ok(out.value==="7",p+" 兩批加總");
    lots[p][0].qty=4;box.listeners.change();ok(out.value==="9",p+" 修改數量");
    box.insertAdjacentHTML=()=>lots[p].push({qty:1});
    $(p==="e"?"btnAddBatch":"addNewLot").listeners.click();ok(out.value==="10",p+" 新增一批");
    const remove=()=>box.listeners.click({target:{closest:()=>({closest:()=>({remove:()=>lots[p].shift()})})}});
    remove();ok(out.value==="6",p+" 刪除一批");
    out.value="99";const d=x.collectForm(p);
    ok(d.qty===6&&d.expiry==="2032-03-03"&&!("unit" in d)&&!("mfgDate" in d),p+" 儲存重新加總且保留批次效期");
    remove();remove();ok(out.value==="0"&&x.collectForm(p).qty===0,p+" 無批次歸零");
  }
  console.log("Passed: "+n);
}
main().catch(e=>{console.error(e);process.exitCode=1});
