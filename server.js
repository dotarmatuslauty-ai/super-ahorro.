// SUPER AHORRO - API pública de consulta + ingreso protegido de fuentes.
// Requiere Node.js 18+. No descarga ni inventa precios de supermercados.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const WEB = path.join(ROOT, 'super_ahorro_v1');
const DATA_FILE = path.join(ROOT, 'data', 'prices.json');
const SOURCES = JSON.parse(fs.readFileSync(path.join(ROOT, 'sources.json'), 'utf8'));
const PORT = Number(process.env.PORT || 3000);
const INGEST_TOKEN = process.env.INGEST_TOKEN || '';
const STORES = new Set(SOURCES.map(s => s.store));
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webmanifest':'application/manifest+json'};

function readPrices(){ try { return JSON.parse(fs.readFileSync(DATA_FILE,'utf8')); } catch { return []; } }
function writePrices(rows){ fs.writeFileSync(DATA_FILE, JSON.stringify(rows,null,2)+'\n'); }
function send(res, code, obj){ const body=JSON.stringify(obj);res.writeHead(code,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','access-control-allow-origin':'*'});res.end(body); }
function clean(v,max=180){ return String(v??'').trim().slice(0,max); }
function normalize(v){ return String(v||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase(); }
function safeRecord(x){
 const price=Number(x.price), checkedAt=new Date(x.checkedAt||Date.now());
 if(!STORES.has(x.store)) throw new Error('Supermercado no reconocido: '+x.store);
 if(!clean(x.product)||!Number.isFinite(price)||price<=0) throw new Error('Producto y precio válido son obligatorios.');
 if(Number.isNaN(checkedAt.getTime())) throw new Error('Fecha de actualización inválida.');
 const sourceUrl=clean(x.sourceUrl,500);
 if(!/^https:\/\/(www\.)?/.test(sourceUrl)) throw new Error('La fuente debe ser una URL HTTPS.');
 return {
  id:crypto.randomUUID(),store:x.store,product:clean(x.product),unit:clean(x.unit,80),
  price:Math.round(price*100)/100,branch:clean(x.branch,160)||'Sucursal no informada',
  locality:clean(x.locality,100)||'Neuquén capital',checkedAt:checkedAt.toISOString(),
  validUntil:x.validUntil?new Date(x.validUntil).toISOString():null,
  sourceUrl,sourceLabel:clean(x.sourceLabel,100)||'Fuente oficial declarada',
  availability:['available','limited','unknown','unavailable'].includes(x.availability)?x.availability:'unknown',
  kind:x.kind==='offer'?'offer':'regular'
 };
}
function route(req,res){
 const url=new URL(req.url,'http://localhost');
 if(req.method==='OPTIONS'){res.writeHead(204,{'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,OPTIONS','access-control-allow-headers':'content-type,authorization'});return res.end();}
 if(req.method==='GET'&&url.pathname==='/api/health') return send(res,200,{ok:true,service:'super-ahorro-api',now:new Date().toISOString()});
 if(req.method==='GET'&&url.pathname==='/api/integrations'){
  const rows=readPrices(),last=rows.map(x=>x.checkedAt).sort().at(-1)||null;
  const sources=SOURCES.map(s=>{const n=rows.filter(x=>x.store===s.store).length;return {...s,status:n?'feed_active':s.status,label:n?`Feed recibido · ${n} precios`:s.label,priceRecords:n};});
  return send(res,200,{ok:true,priceRecords:rows.length,lastUpdated:last,sources});
 }
 if(req.method==='GET'&&url.pathname==='/api/search'){
  const q=normalize(url.searchParams.get('q')||''),store=url.searchParams.get('store')||'Todos';
  if(q.length<2)return send(res,200,{ok:true,results:[]});
  const now=Date.now(),rows=readPrices().filter(x=>(store==='Todos'||x.store===store)&&normalize(x.product+' '+x.unit).includes(q)&&(!x.validUntil||new Date(x.validUntil).getTime()>=now)&&x.availability!=='unavailable');
  rows.sort((a,b)=>a.price-b.price);
  return send(res,200,{ok:true,results:rows.slice(0,100)});
 }
 if(req.method==='POST'&&url.pathname==='/api/ingest'){
  if(!INGEST_TOKEN)return send(res,503,{ok:false,error:'INGEST_TOKEN no está configurado en el servidor.'});
  if(req.headers.authorization!=='Bearer '+INGEST_TOKEN)return send(res,401,{ok:false,error:'No autorizado.'});
  let body='';req.on('data',c=>{body+=c;if(body.length>2_000_000)req.destroy();});
  req.on('end',()=>{
   try{
    const payload=JSON.parse(body),items=Array.isArray(payload)?payload:payload.items;
    if(!Array.isArray(items)||!items.length||items.length>5000)throw new Error('Enviá items: una lista de 1 a 5000 precios.');
    const rows=readPrices(),incoming=items.map(safeRecord);
    // Upsert by store + product + branch, retaining a history of price changes.
    for(const item of incoming){const i=rows.findIndex(r=>r.store===item.store&&normalize(r.product)===normalize(item.product)&&r.branch===item.branch);if(i>=0)rows[i]=item;else rows.push(item);}
    writePrices(rows);send(res,200,{ok:true,received:incoming.length,total:rows.length,updatedAt:new Date().toISOString()});
   }catch(e){send(res,400,{ok:false,error:e.message||'JSON inválido.'});}
  });return;
 }
 if(req.method==='GET'){
  const rel=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname).replace(/^\/+/,'');
  const file=path.resolve(WEB,rel);
  if(!file.startsWith(path.resolve(WEB)+path.sep)&&file!==path.resolve(WEB,'index.html'))return send(res,403,{error:'Forbidden'});
  fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found');}res.writeHead(200,{'content-type':MIME[path.extname(file)]||'application/octet-stream','cache-control':path.extname(file)==='.html'?'no-cache':'public, max-age=3600'});res.end(data);});return;
 }
 send(res,404,{error:'Not found'});
}
http.createServer(route).listen(PORT,()=>console.log(`SUPER AHORRO online en http://localhost:${PORT}`));
