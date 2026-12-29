/* ============================================================
   CALIPOKE — reserve.js · what is RESERVED in the warehouse
   Loaded by every page that shows the warehouse stock (CALIPOKE STATION, Inventory, Warehouse Plan,
   Analyzer, Fuggler Inventory, WH Surprise Set) and by the DollDrop Surprise Set room of CPH INVENTORY.

   Two kinds of reserve, both read-only here:
     games   units held for the games of the DollDrop Surprise Set and Goody Gallery rooms
             packstation/whSurprise/dd/hold/{gameId} and …/gg/hold/{gameId} = {name, date:'YYYY-MM-DD', market:'us'|'cn', at,
                                                        items:{key:{n:product, v:variation, q:units}}}
     pack    units of orders that are not packed yet (Left to pack): orders still Pending in Pick & Pack,
             or packed but not taken off the count — shifts opened in the last 72 hours
             (the same rule as Inventory → Compare and WH Surprise Set)

   The hold of a game ends by itself when a shift dated at least one day after the stream is loaded
   with a DollDrop platform (DollDrop, DollDrop2, DollDrop 3 …): from then on the sold units are
   counted as Left to pack. Whoever opens any of these pages first applies it (ddRelease).

   API   CPReserve.init({db, root, me, onChange})   start (safe to call again)
         CPReserve.of(name, variation)              {games, pack, total, list:[{id,name,date,market,q}]}
         CPReserve.chip(name, variation, cls)       small HTML chip "🔒 6 reserved" ('' when nothing), opens the breakdown on click
         CPReserve.show(name, variation)            the breakdown in a small window
         CPReserve.refresh()                        read Left to pack again now
   ============================================================ */
(function(){
  if(window.CPReserve) return;
  const BUILD='2026-12-29a', HOURS=72, EVERY=4*60*1000;
  /* the rooms of CPH INVENTORY that hold warehouse units for their games, and the platform that ends the hold */
  const ROOMS={dd:{label:'DollDrop',re:/^\s*doll\s*-?\s*drop/i}, gg:{label:'Goody Gallery',re:/^\s*goody\s*-?\s*gallery/i}};
  const norm=v=>String(v==null?'':v).trim().toLowerCase().replace(/\s+/g,' ');
  const clean=v=>String(v==null?'':v).toLowerCase().replace(/[^a-z0-9]/g,'');
  const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const arr=x=>Array.isArray(x)?x:(x&&typeof x==='object'?Object.keys(x).map(k=>x[k]):[]);
  const isVar=v=>!!v&&norm(v)!=='default';
  const pad=n=>String(n).padStart(2,'0');
  const isoDay=ts=>{ const d=new Date(ts); return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); };
  const usDay=d=>{ const p=String(d||'').split('-'); return p.length===3?p[1]+'/'+p[2]+'/'+p[0]:String(d||''); };
  let db=null, root='packstation', me='', subs=[], started=false, timer=null, busy=false;
  let HOLD={}, RAW={dd:{},gg:{}}, PACK={p:{},v:{},orders:0,shifts:0,at:0}, SHIFTS=[];
  const emit=()=>subs.forEach(f=>{ try{ f(); }catch(e){} });
  /* the day a shift is for: the date in its name (mm/dd/yyyy), else the day it was created */
  function shiftDay(name,createdAt){ const m=/(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})/.exec(String(name||'')); if(m){ let y=+m[3]; if(y<100) y+=2000; return y+'-'+pad(+m[1])+'-'+pad(+m[2]); } return createdAt?isoDay(createdAt):''; }
  async function loadPack(){ if(!db||busy) return; busy=true;
    try{ const [si,pq]=await Promise.all([db.ref(root+'/shiftIndex').once('value'), db.ref(root+'/stockCount/pending').once('value').catch(()=>null)]);
      const idx=si.val()||{}, since=Date.now()-HOURS*3600e3, ids=Object.keys(idx).filter(id=>idx[id]&&(idx[id].createdAt||0)>=since);
      const snaps=await Promise.all(ids.map(id=>db.ref(root+'/shifts/'+id+'/orders').once('value').catch(()=>null)));
      const p={}, v={}; let orders=0, shifts=0; const sh=[];
      snaps.forEach((sn,i)=>{ if(!sn) return; shifts++; const O=sn.val()||{}, id=ids[i], plats={};
        Object.keys(O).forEach(ok=>{ const o=O[ok]; if(!o) return; if(o.platform) plats[String(o.platform)]=1; if(o.deducted) return; const st=o.status||'pending'; if(st!=='pending'&&st!=='packed'&&st!=='partial') return; let any=false;
          arr(o.items).forEach(it=>{ if(!it) return; if(st!=='pending'&&(it.packed===false||(it.status&&it.status!=='ok'))) return; const q=Math.max(0,+it.qty||1); if(!q||!it.name) return;
            const ck=clean(it.name); p[ck]=(p[ck]||0)+q; if(isVar(it.variation)){ const kv=ck+'|'+clean(it.variation); v[kv]=(v[kv]||0)+q; } any=true; });
          if(any) orders++; });
        sh.push({id,name:idx[id].name||'',day:shiftDay(idx[id].name,idx[id].createdAt),platforms:Object.keys(plats)}); });
      const P=(pq&&pq.val())||{}; Object.keys(P).forEach(pk=>{ const x=P[pk]; if(!x||x.type!=='pack') return; let any=false;      /* packed while the count was frozen */
        arr(x.lines).forEach(l=>{ const q=+((l||{}).qty)||0; if(l&&l.k&&q){ const ck=clean(l.k); p[ck]=(p[ck]||0)+q; any=true; } }); if(any) orders++; });
      PACK={p,v,orders,shifts,at:Date.now()}; SHIFTS=sh;
    }catch(e){ try{ console.warn('reserve: left to pack',e); }catch(_){} }
    busy=false; await ddRelease(); emit(); }
  /* a shift dated after the stream, with a DollDrop platform → the hold of that game ends */
  function merge(){ const H={}; Object.keys(ROOMS).forEach(rm=>{ const x=RAW[rm]||{}; Object.keys(x).forEach(gid=>{ if(x[gid]) H[gid]=Object.assign({},x[gid],{room:rm}); }); }); HOLD=H; }
  async function ddRelease(){ if(!db) return; const up={}; let n=0;
    Object.keys(HOLD).forEach(gid=>{ const h=HOLD[gid]; if(!h||!h.date) return; const R=ROOMS[h.room]||ROOMS.dd; const s=SHIFTS.filter(x=>x.day&&x.day>h.date&&x.platforms.some(pl=>R.re.test(pl))).sort((a,b)=>a.day<b.day?-1:1)[0]; if(!s) return;
      up[h.room+'/hold/'+gid]=null; up[h.room+'/games/'+gid+'/hold']={off:true,at:Date.now(),by:me||'system',why:'shift “'+s.name+'” loaded with '+s.platforms.filter(pl=>R.re.test(pl)).join(', ')}; n++; });
    if(n){ try{ await db.ref(root+'/whSurprise').update(up); }catch(e){ try{ console.warn('reserve: hold not released',e); }catch(_){} } } return n; }
  function of(name,variation){ const ck=clean(name), cv=isVar(variation)?clean(variation):''; const list=[]; let games=0;
    if(ck) Object.keys(HOLD).forEach(gid=>{ const h=HOLD[gid]; if(!h||!h.items) return; let q=0; Object.keys(h.items).forEach(k=>{ const it=h.items[k]; if(!it||clean(it.n)!==ck) return; if(cv&&clean(isVar(it.v)?it.v:'')!==cv) return; q+=+it.q||0; });
      if(q>0){ games+=q; list.push({id:gid,name:h.name||'game',date:h.date||'',market:h.market||'',room:h.room||'dd',q}); } });
    const pack=ck?(cv?(PACK.v[ck+'|'+cv]||0):(PACK.p[ck]||0)):0; list.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
    return {games,pack,total:games+pack,list}; }
  function css(){ if(document.getElementById('cprsCss')) return; const s=document.createElement('style'); s.id='cprsCss';
    s.textContent='.cprs{display:inline-flex;align-items:center;gap:4px;padding:2px 7px;border-radius:7px;border:1px solid #4a3d1c;background:#2b2412;color:#F2B14C;font:700 11.5px/1.3 system-ui,sans-serif;white-space:nowrap;cursor:pointer;vertical-align:middle}.cprs:hover{border-color:#F2B14C}'+
      '.cprsbg{position:fixed;inset:0;z-index:99990;background:rgba(0,0,0,.6);display:grid;place-items:center;padding:16px}.cprsbox{background:#161A21;color:#E6EAF0;border:1px solid #2C3543;border-radius:14px;padding:18px 20px;max-width:460px;width:100%;font:14px/1.45 system-ui,sans-serif;max-height:86vh;overflow:auto}'+
      '.cprsbox h3{margin:0 0 4px;font-size:17px}.cprsbox .m{color:#8A94A3;font-size:12.5px}.cprsbox .r{display:flex;gap:10px;justify-content:space-between;padding:7px 0;border-top:1px solid #262D38}.cprsbox .r b{font-family:ui-monospace,Menlo,monospace}.cprsbox button{margin-top:14px;padding:8px 16px;border-radius:9px;border:1px solid #2C3543;background:#222936;color:inherit;font-weight:600;cursor:pointer}';
    document.head.appendChild(s); }
  function chip(name,variation,cls){ const r=of(name,variation); if(!r.total) return ''; css();
    const tip=[r.games?r.games+' held for DollDrop / Goody Gallery games':'',r.pack?r.pack+' left to pack':''].filter(Boolean).join(' · ');
    return '<span class="cprs'+(cls?' '+cls:'')+'" data-cprs-n="'+esc(name)+'" data-cprs-v="'+esc(isVar(variation)?variation:'')+'" title="Reserved: '+esc(tip)+' — click for details">🔒 '+r.total+' reserved</span>'; }
  function show(name,variation){ css(); const r=of(name,variation); const old=document.querySelector('.cprsbg'); if(old) old.remove(); const bg=document.createElement('div'); bg.className='cprsbg';
    bg.innerHTML='<div class="cprsbox"><h3>🔒 Reserved · '+esc(name)+(isVar(variation)?' · '+esc(variation):'')+'</h3><div class="m">Units that are in the warehouse but already promised. They are part of the counted number.</div>'+
      '<div class="r"><span>📦 Left to pack<div class="m">orders not packed yet · shifts of the last '+HOURS+' h</div></span><b>'+r.pack+'</b></div>'+
      '<div class="r"><span>🧸 Held for DollDrop / Goody Gallery games<div class="m">until the shift after the stream is loaded with that platform</div></span><b>'+r.games+'</b></div>'+
      r.list.map(g=>'<div class="r" style="padding-left:16px"><span>'+esc(g.name)+'<div class="m">'+esc(usDay(g.date))+' · '+(g.room==='gg'?'🛍️ Goody Gallery':(g.market==='cn'?'🐼 DollDrop CHINA':'🧸 DollDrop US'))+'</div></span><b>'+g.q+'</b></div>').join('')+
      '<div class="r"><span><b style="font-family:inherit">Reserved in total</b></span><b>'+r.total+'</b></div><button type="button">Close</button></div>';
    bg.addEventListener('click',e=>{ if(e.target===bg||e.target.tagName==='BUTTON') bg.remove(); }); document.body.appendChild(bg); }
  function init(o){ o=o||{}; if(o.onChange&&subs.indexOf(o.onChange)<0) subs.push(o.onChange); if(o.me) me=o.me; if(started) return; if(!o.db) return; db=o.db; root=o.root||'packstation'; started=true;
    Object.keys(ROOMS).forEach(rm=>{ try{ db.ref(root+'/whSurprise/'+rm+'/hold').on('value',s=>{ RAW[rm]=s.val()||{}; merge(); ddRelease().then(emit); },e=>{ try{ console.warn('reserve: holds '+rm,e); }catch(_){} }); }catch(e){} });
    loadPack(); timer=setInterval(()=>{ if(!document.hidden) loadPack(); },EVERY);
    document.addEventListener('click',e=>{ const c=e.target&&e.target.closest&&e.target.closest('.cprs'); if(!c) return; e.preventDefault(); e.stopPropagation(); show(c.getAttribute('data-cprs-n'),c.getAttribute('data-cprs-v')); },true); }
  window.CPReserve={BUILD,init,of,chip,show,refresh:loadPack,release:ddRelease,get pack(){ return PACK; },get holds(){ return HOLD; },get shifts(){ return SHIFTS; },shiftDay,HOURS};
})();
