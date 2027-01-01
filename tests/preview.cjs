// Offline interface review. Only the three local assets below are served.
const http=require("node:http"),fs=require("node:fs"),path=require("node:path");
const get=f=>fs.readFileSync(path.join(__dirname,"..",f),"utf8");
const html=get("index.html").replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/,'<meta http-equiv="Content-Security-Policy" content="default-src \'self\';connect-src \'none\';style-src \'self\' \'unsafe-inline\';img-src \'self\' data: blob:;object-src \'none\';form-action \'none\'">')
  .replace(/<script defer src="(?:config\.js|https:[^"]+)"><\/script>/g,"")
  .replace("<body>",'<body><div style="background:#214b68;color:white;text-align:center;padding:8px;font-size:14px">V6.1 離線示範 · 點「新增」試查條碼</div>');
const demo = [
'ctx={name:"示範家庭",role:"owner"};authUser={};',
'saveLocal=()=>true;scheduleSync=()=>{};syncNow=async()=>{};setSyncStatus("僅供預覽");',
'state.items=[{id:"d1",name:"統一陽光低糖高纖豆漿 400ml",spec:"400 mL",brand:"統一陽光",unit:"瓶",location:"冰箱",barcode:"4710088435323",batches:[{id:"a",date:todayStr(),qty:1,expiry:todayStr()},{id:"b",date:todayStr(),qty:2,expiry:"2035-10-12"}],shelfLife:"14 天",priceHistory:[]},{id:"d2",name:"米餅",brand:"範例品牌",spec:"100g",unit:"包",batches:[{id:"c",date:todayStr(),qty:1,expiry:"2034-01-01"}],priceHistory:[]}];state.items.forEach(syncDerived);updateUi();$("authPanel").hidden=true;',
'fetchOffProduct=async(host,code)=>{if(code==="8001250219169")return {host,product:host.includes("productsfacts")?{code,product_name_zh_tw:"示範義大利麵",countries_tags:["en:taiwan"],quantity:"500 g",manufacturing_places:"Italy"}:{code,product_name:"Demo Pasta",quantity:"500 g"}};if(code==="0051000025494")return {host,product:{code,product_name:"Demo Soup",quantity:"300 g"}};return null};',
'upcLookup=async()=>null;fetchFeebeePrices=async q=>q.includes("051000025494")?[{title:"示範進口湯 300g",source:"飛比",price:50}]:[];',
'$("packCamera").disabled=true;$("packGallery").disabled=true;["quickPhoto","pickPack","takePack","btnScan","quickScan","btnGoogleLogin","btnSignOut"].forEach(id=>$(id).disabled=true);',
'$("f-barcode").placeholder="輸入範例條碼";',
'const help=document.createElement("div");help.className="card";$("view-add").prepend(help);help.innerHTML="<strong>點選測試條碼</strong><div class=row style=margin-top:8px>"+["4710088435323","8001250219169","051000025494"].map(n=>"<button type=button class=sample>"+n+"</button>").join("")+"</div>";',
].join("\n")+
'\nhelp.querySelectorAll("button").forEach(b=>b.onclick=()=>{clearForm();lookupBarcode(b.textContent)});';
const app=get("app.js").replace("void initAuth();",()=>demo+
  '\n$("view-add").querySelector(".inputTop").hidden=true;document.addEventListener("click",e=>{if(e.target.closest("a"))e.preventDefault()});'+
  '\n$("quickPhoto").hidden=true;$("quickScan").hidden=true;');
const routes={"/":html,"/security.js":get("security.js"),"/app.js":app};
if(process.argv.includes("--export")){
  const self=html.replace(/<script defer src="[^"]+"><\/script>/g,"")
    .replace("default-src 'self';connect-src", "default-src 'none';script-src 'unsafe-inline';connect-src")
    .replace("</body>",()=>"<script>"+routes["/security.js"]+"\n</script><script>"+app+"\n</script></body>");
  fs.writeFileSync("product-tracker-v6.1-demo.html",self);
  process.exit(0);
}
const port=Number(process.env.PORT||4187);
http.createServer((req,res)=>{
  const url=req.url.split("?")[0];
  if(!Object.hasOwn(routes,url)){res.writeHead(404);res.end();return}
  res.writeHead(200,{"Content-Type":(url==="/"?"text/html":"application/javascript")+";charset=utf-8","Cache-Control":"no-store"});
  res.end(routes[url]);
}).listen(port,"127.0.0.1",()=>console.log("http://127.0.0.1:"+port+"/"));
