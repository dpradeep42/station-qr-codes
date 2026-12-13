(function(){
'use strict';
var app=document.getElementById('app'),q=document.getElementById('q');
var DATA=null,ALL=[],PAGE=60,shown=PAGE,view=[],cur=-1;
var QR_CACHE='station-qr-images-v1', REMOVED_CACHE='station-qr-removed-v1';
var savedQuery='', savedNotice='', savedPaint=null, cacheChecked=false, cacheReadable=false, removingQR=false;
var savedSelection=null, savedConfirm=false, bulkRemoving=false;
var savedPress=null, ignoreSavedClick=false;
var cached=new Set(),dlCancel=false,dlBusy=false,deferredPrompt=null,waitingReg=null;
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function el(id){return document.getElementById(id)}
var PIN_KEY='station-qr-pins-v1';
var pins=readPins(),byCode=new Map(),activeStation=null,savingPins=new Set(),pinError='';
function normalize(value){
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'')
    .replace(/[^\p{L}\p{N}]+/gu,' ').trim().replace(/\b(?:junction|jct)\b/g,'jn');
}

function isStandalone(){
  return window.matchMedia('(display-mode: standalone)').matches
    || window.matchMedia('(display-mode: fullscreen)').matches
    || window.matchMedia('(display-mode: minimal-ui)').matches
    || !!window.navigator.standalone;
}
function isIOS(){
  var ua=navigator.userAgent||'';
  return /iphone|ipad|ipod/i.test(ua) || (navigator.platform==='MacIntel' && navigator.maxTouchPoints>1);
}
function qrKey(url){
  try{
    var path=new URL(url,location.href).pathname;
    var i=path.indexOf('/qr/');
    return i>=0?path.slice(i+1):null;
  }catch(e){return null}
}
function isCached(t){return !!(t&&t.qr&&cached.has(t.qr))}
function stateCachedCount(s){return s.stations.filter(isCached).length}

function refreshCached(){
  if(!('caches' in window)){cacheChecked=true;return Promise.resolve(false)}
  return caches.open(QR_CACHE).then(function(cache){
    return cache.keys();
  }).then(function(keys){
    cached=new Set();
    keys.forEach(function(req){
      var k=qrKey(req.url);
      if(k) cached.add(k);
    });
    cacheChecked=cacheReadable=true;
    return true;
  }).catch(function(){cacheChecked=true;cacheReadable=false;return false});
}

function requestPersist(){
  if(navigator.storage&&navigator.storage.persist){
    return navigator.storage.persist().catch(function(){return false});
  }
  return Promise.resolve(false);
}

function setProgress(done,total){
  var pct=total?Math.round(done/total*100):0;
  el('dl-prog').style.width=pct+'%';
  el('dl-progwrap').setAttribute('aria-valuenow',String(pct));
}

async function saveQR(cache,url){
  if(!await cache.match(url)){
    var response=await fetch(url);
    if(!response.ok) throw new Error('QR unavailable');
    await cache.put(url,response);
  }
  await (await caches.open(REMOVED_CACHE)).delete(url);
  cached.add(url);
}

// Keep the original selection for the summary. On retry, fetch only missing QRs.
async function downloadUrls(urls,label){
  if(dlBusy || bulkRemoving || removingQR) return;
  var selection=Array.from(new Set(urls.filter(Boolean)));
  if(!selection.length) return;
  dlBusy=true; dlCancel=false;
  var done=0,failed=0,storageError=false;
  el('dl-bar').hidden=false;
  el('dl-retry').hidden=true;
  el('dl-cancel').textContent='Cancel';
  el('dl-progwrap').hidden=false;
  setProgress(0,selection.length);
  el('dl-meta').textContent='Preparing '+label+'…';
  wireOfflineButtons();
  updateModalActions();
  try{
    await requestPersist();
    var cache=await caches.open(QR_CACHE);
    for(var i=0;i<selection.length && !dlCancel;i+=10){
      await Promise.all(selection.slice(i,i+10).map(async function(url){
        try{await saveQR(cache,url)}catch(e){failed++}
        done++;
        setProgress(done,selection.length);
        el('dl-meta').textContent=label+' · Checked '+done.toLocaleString()+' of '+selection.length.toLocaleString();
      }));
    }
  }catch(e){storageError=true}
  var readable=await refreshCached();
  dlBusy=false;
  var saved=selection.filter(function(url){return cached.has(url)}).length;
  var total=selection.length;
  var message=label+' · '+saved.toLocaleString()+' of '+total.toLocaleString()+' saved offline.';
  if(!readable || storageError) message=label+' · Could not verify offline storage on this device.';
  else if(dlCancel && saved<total) message+=' Download cancelled.';
  else if(failed && saved<total) message+=' Check your connection or available storage.';
  el('dl-meta').textContent=message;
  el('dl-progwrap').hidden=true;
  el('dl-cancel').textContent='Close';
  var retry=el('dl-retry');
  retry.hidden=readable && !storageError && saved===total;
  retry.textContent=dlCancel?'Resume download':'Retry failed downloads';
  retry.onclick=function(){downloadUrls(selection,label)};
  route({keepScroll:true});
  updateModalActions();
}

el('dl-cancel').addEventListener('click',function(){
  if(dlBusy){dlCancel=true;return}
  el('dl-bar').hidden=true;
});

function wireOfflineButtons(){
  var all=el('dl-all');
  if(all){
    all.disabled=dlBusy;
    all.onclick=function(){downloadUrls(ALL.map(function(t){return t.qr}),'All stations')};
  }
  var button=el('dl-state');
  if(button){
    button.disabled=dlBusy;
    button.onclick=function(){
      var state=DATA.states.find(function(s){return s.slug===button.dataset.slug});
      if(state) downloadUrls(state.stations.map(function(t){return t.qr}),state.name);
    };
  }
}

function offlinePanelHTML(){
  var total=ALL.filter(function(t){return t.qr}).length;
  var n=ALL.filter(isCached).length;
  var previous=el('off-panel');
  var open=previous && previous.open?' open':'';
  var h='<details class="offline-panel" id="off-panel"'+open+'><summary>Offline downloads <span>'+n.toLocaleString()+' saved</span></summary>';
  h+='<div class="offline-body"><p class="muted" id="cache-stat">'+n.toLocaleString()+' of '+total.toLocaleString()+' QR codes saved on this device. The full collection is about 11&nbsp;MB.</p>';
  if(n>=total && total) h+='<span class="badge-off">Available offline</span>';
  else h+='<button type="button" class="btn" id="dl-all">'+(n?'Download remaining QRs':'Download all for offline')+'</button>';
  return h+'</div></details>';
}

fetch('data/stations.json').then(function(r){if(!r.ok)throw new Error(r.status);return r.json()}).then(function(d){
  DATA=d;
  d.states.forEach(function(s){
    s.stations.forEach(function(t){
      t._s=s;
      t._name=normalize(t.name);
      t._aliases=(t.aliases||[]).map(normalize);
      t._k=normalize([t.name,t.code,t.city,t.address].concat(t._aliases).filter(Boolean).join(' '));
      byCode.set(t.code,t);
      ALL.push(t);
    });
  });
  route();
  refreshCached().then(function(){route({keepScroll:true});updateModalActions()});
}).catch(function(e){app.innerHTML='<p class="center">Could not load <code>data/stations.json</code> ('+esc(e.message)+'). If you opened this file directly, serve it over HTTP (e.g. <code>python3 -m http.server</code>) or host on GitHub Pages.</p>'});

window.addEventListener('hashchange',function(){stopSavedPress();ignoreSavedClick=false;if(!M.hidden) closeModal();route()});
q.addEventListener('input',function(){
  var v=q.value.trim();
  if(v)location.hash='#/search/'+encodeURIComponent(v); else if(/^#\/search\//.test(location.hash))location.hash='#/';
});

function route(opts){
  if(!DATA)return;
  var h=location.hash||'#/',m;
  savedPaint=null;
  if(!(opts&&opts.keepScroll)){shown=PAGE;window.scrollTo(0,0)}
  if(h==='#/saved'){
    q.value='';
    if(!(opts&&opts.keepScroll)){savedQuery='';savedNotice='';savedSelection=null;savedConfirm=false}
    savedView();
    if(!(opts&&opts.keepScroll) && cacheChecked){
      refreshCached().then(function(){if(location.hash==='#/saved' && savedPaint && M.hidden)savedPaint()});
    }
    return;
  }
  if((m=h.match(/^#\/state\/([^\/]+)(?:\/(.*))?$/)))return stateView(m[1],m[2]?decodeURIComponent(m[2]):null);
  if((m=h.match(/^#\/search\/(.*)$/))){var t=decodeURIComponent(m[1]);if(q.value!==t)q.value=t;return searchView(t)}
  q.value='';home();
}

function home(){
  document.title='Station QR Collection – State-wise Railway Station QR Codes';
  var h='<h1>Railway Station QR Codes</h1><p class="sub">'+ALL.length.toLocaleString()+' stations across '+DATA.states.length+' states and union territories.</p>';
  h+='<p class="saved-entry"><a class="btn" href="#/saved">Saved offline <span id="saved-count">'+ALL.filter(isCached).length.toLocaleString()+'</span></a></p>';
  h+=renderPins()+offlinePanelHTML();
  h+='<h2 class="section-title">Browse by state</h2><div class="grid-states">'+DATA.states.map(function(s){
    var n=stateCachedCount(s),all=s.stations.filter(function(t){return t.qr}).length,badge='';
    if(n===all&&all) badge='<span class="badge-off">Available offline</span>';
    else if(n>0) badge='<span class="badge-off partial">'+n.toLocaleString()+' saved</span>';
    return '<a class="scard" href="#/state/'+s.slug+'"><b>'+esc(s.name)+'</b><span>'+s.stations.length.toLocaleString()+' station'+(s.stations.length===1?'':'s')+'</span>'+badge+'</a>';
  }).join('')+'</div>';
  app.innerHTML=h;
  var list=app.querySelector('.pin-list');
  if(list) list.onclick=function(event){
    var button=event.target.closest('.pin-card');
    if(!button) return;
    view=pinnedStations();
    openModal(view.indexOf(byCode.get(button.dataset.code)));
  };
  wireOfflineButtons();
}

function cards(list,showState,selection){
  view=list.slice(0,shown);
  var h='<div class="grid">'+view.map(function(t,i){
    return '<div class="card" data-i="'+i+'" tabindex="0" role="button" aria-label="'+esc(t.name)+' '+esc(t.code)+' QR"'+
      (selection?' aria-pressed="'+selection.has(t)+'"><span class="saved-check" aria-hidden="true">'+(selection.has(t)?'✓':'')+'</span>':'>')+
      (t.qr?'<img loading="lazy" decoding="async" src="'+esc(t.qr)+'" alt="QR code for '+esc(t.name)+'" width="170" height="170">':'<div class="noqr">No QR</div>')+
      '<div class="nm">'+esc(t.name)+'</div><div><span class="code">'+esc(t.code)+'</span></div>'+
      (showState?'<div class="cd">'+esc(t._s.name)+'</div>':'')+'<span class="badge-off" data-offline="'+esc(t.code)+'"'+(isCached(t)?'>Saved offline':' hidden>')+'</span></div>'}).join('')+'</div>';
  if(list.length>shown)h+='<button class="btn more" id="more">Show more ('+(list.length-shown)+' left)</button>';
  return h;
}
function bind(){
  var more=document.getElementById('more');
  if(more)more.onclick=function(){shown+=PAGE;paint()};
}
var paint=function(){};
function wireGrid(onCard){
  var g=app.querySelector('.grid');if(!g)return;
  var activate=onCard||function(card){openModal(+card.dataset.i)};
  g.onclick=function(e){var c=e.target.closest('.card');if(c)activate(c)};
  g.onkeydown=function(e){if(e.key==='Enter'||e.key===' '){var c=e.target.closest('.card');if(c){e.preventDefault();activate(c)}}};
}

function stateView(slug,zone){
  var s=DATA.states.filter(function(x){return x.slug===slug})[0];
  if(!s){app.innerHTML='<p class="center">State not found. <a href="#/">Back</a></p>';return}
  document.title=s.name+' – Station QR Codes';
  var zones={};s.stations.forEach(function(t){if(t.zone)zones[t.zone]=(zones[t.zone]||0)+1});
  var zl=Object.keys(zones).sort();
  var list=zone?s.stations.filter(function(t){return t.zone===zone}):s.stations;
  paint=function(){
    var h='<p class="crumbs"><a href="#/">&larr; All states</a></p><h1>'+esc(s.name)+'</h1><p class="sub">'+list.length.toLocaleString()+' station'+(list.length===1?'':'s')+(zone?' in zone '+esc(zone):'')+'</p>';
    var n=stateCachedCount(s),all=s.stations.filter(function(t){return t.qr}).length;
    h+='<div class="state-actions">';
    if(n>=all&&all) h+='<span class="badge-off">Available offline</span>';
    else{
      h+='<button type="button" class="btn ghost" id="dl-state" data-slug="'+esc(s.slug)+'">Save this state offline'+(n?(' ('+(all-n)+' left)'):'')+'</button>';
      if(n>0) h+='<span class="muted">'+n.toLocaleString()+' already saved</span>';
    }
    h+='</div>';
    if(zl.length>1)h+='<div class="chips"><a class="chip'+(zone?'':' on')+'" href="#/state/'+slug+'">All ('+s.stations.length+')</a>'+zl.map(function(z){return '<a class="chip'+(z===zone?' on':'')+'" href="#/state/'+slug+'/'+encodeURIComponent(z)+'">'+esc(z)+' ('+zones[z]+')</a>'}).join('')+'</div>';
    h+=cards(list);app.innerHTML=h;bind();wireGrid();wireOfflineButtons();
  };
  paint();
}

function savedView(){
  document.title='Saved offline – Station QR Codes';
  app.innerHTML='<p class="crumbs"><a href="#/">&larr; All states</a></p><h1>Saved offline</h1>'+
    '<p class="sub">Station QR codes saved in this app on this device.</p>'+
    '<div class="saved-filter"><label for="saved-search">Search saved stations</label>'+
    '<input id="saved-search" type="search" placeholder="Name or station code" autocomplete="off"></div>'+
    '<p class="muted saved-hint" id="saved-hint" hidden>Press and hold a QR to select it.</p>'+
    '<div class="saved-tools" id="saved-tools">'+
    '<span id="saved-selected" role="status" hidden></span>'+
    '<button class="btn ghost keyboard-select" id="saved-start" type="button" hidden>Start selection</button>'+
    '<button class="btn ghost" id="saved-select" type="button" hidden>Done</button>'+
    '<button class="btn ghost" id="saved-select-all" type="button" hidden>Select all</button>'+
    '<button class="btn remove-download" id="saved-remove-selected" type="button" hidden>Remove selected</button>'+
    '<div class="saved-confirm" id="saved-confirm" hidden><p id="saved-confirm-text"></p>'+
    '<button class="btn ghost" id="saved-cancel" type="button">Cancel</button> '+
    '<button class="btn remove-download" id="saved-confirm-remove" type="button">Remove downloads</button>'+
    '</div></div><div id="saved-results"></div>';
  var input=el('saved-search'),results=el('saved-results'),matches=[];
  wireSavedLongPress(results);
  input.value=savedQuery;
  savedPaint=paint=function(){
    var words=normalize(savedQuery).split(/\s+/).filter(Boolean);
    var saved=ALL.filter(isCached);
    if(savedSelection&&!bulkRemoving){
      savedSelection.forEach(function(t){if(!isCached(t))savedSelection.delete(t)});
      if(!savedSelection.size){savedSelection=null;savedConfirm=false}
    }
    matches=saved.filter(function(t){return words.every(function(w){return t._k.indexOf(w)>-1})});
    matches.sort(function(a,b){return a.name.localeCompare(b.name)||a.code.localeCompare(b.code)});
    var status=!cacheChecked?'Checking saved QR codes…':!cacheReadable?'Could not check offline storage in this browser.':
      !saved.length?'No saved QR codes yet. Pin a station or save a state while you’re online.':
      !matches.length?'No saved stations match your search.':
      matches.length.toLocaleString()+' of '+saved.length.toLocaleString()+' saved '+(saved.length===1?'station':'stations');
    results.innerHTML='<p class="muted" role="status">'+esc((savedNotice?savedNotice+' ':'')+status)+'</p>'+(matches.length?cards(matches,true,savedSelection):'');
    if(!matches.length)view=[];
    bind();wireGrid(function(card){
      if(bulkRemoving)return;
      if(!savedSelection){openModal(+card.dataset.i);return}
      var t=view[+card.dataset.i];
      if(!isCached(t))return;
      if(savedSelection.has(t))savedSelection.delete(t);else savedSelection.add(t);
      savedConfirm=false;
      if(!savedSelection.size){exitSelection(t);return}
      card.setAttribute('aria-pressed',String(savedSelection.has(t)));
      card.querySelector('.saved-check').textContent=savedSelection.has(t)?'✓':'';
      syncSavedTools(matches);
    });
    syncSavedTools(matches);
  };
  function focusCardOrSearch(t){
    var index=view.indexOf(t);
    var card=index<0?null:results.querySelector('.card[data-i="'+index+'"]');
    (card||input).focus({preventScroll:true});
  }
  function exitSelection(t){
    if(!savedSelection||bulkRemoving)return;
    savedSelection=null;savedConfirm=false;savedPaint();
    focusCardOrSearch(t);
  }
  input.addEventListener('input',function(){savedQuery=input.value;savedNotice='';savedConfirm=false;shown=PAGE;savedPaint()});
  el('saved-start').onclick=function(){
    if(savedSelection||!matches.length||dlBusy||bulkRemoving)return;
    savedSelection=new Set([matches[0]]);savedNotice='';
    savedPaint();focusCardOrSearch(matches[0]);
  };
  el('saved-select').onclick=function(){
    exitSelection(matches.find(function(t){return savedSelection&&savedSelection.has(t)}));
  };
  el('saved-select-all').onclick=function(){
    if(!savedSelection||bulkRemoving||dlBusy||savedConfirm)return;
    matches.forEach(function(t){if(isCached(t))savedSelection.add(t)});
    savedPaint();
    el('saved-remove-selected').focus({preventScroll:true});
  };
  function onEscape(e){
    if(e.key!=='Escape'||!savedSelection||bulkRemoving||!M.hidden)return;
    e.preventDefault();
    if(savedConfirm){el('saved-cancel').click();return}
    var card=e.target.closest('.card');
    exitSelection(card?view[+card.dataset.i]:null);
  }
  input.onkeydown=onEscape;
  results.onkeydown=onEscape;
  el('saved-tools').onkeydown=onEscape;
  el('saved-remove-selected').onclick=function(){
    if(!savedSelection||!savedSelection.size||bulkRemoving||dlBusy)return;
    savedConfirm=true;syncSavedTools(matches);el('saved-cancel').focus();
  };
  el('saved-cancel').onclick=function(){
    savedConfirm=false;syncSavedTools(matches);el('saved-remove-selected').focus();
  };
  el('saved-confirm-remove').onclick=function(){removeSelectedDownloads(matches)};
  savedPaint();
}

function stopSavedPress(){
  if(!savedPress)return;
  clearTimeout(savedPress.timer);
  savedPress=null;
}

function wireSavedLongPress(results){
  results.addEventListener('pointerdown',function(e){
    ignoreSavedClick=false;
    if(!e.isPrimary||e.button!==0||savedSelection||bulkRemoving||dlBusy)return;
    var card=e.target.closest('.card');
    if(!card)return;
    var t=view[+card.dataset.i];
    if(!isCached(t))return;
    stopSavedPress();
    var press={id:e.pointerId,x:e.clientX,y:e.clientY,fired:false};
    savedPress=press;
    press.timer=setTimeout(function(){
      if(savedPress!==press||savedSelection||bulkRemoving||dlBusy||
        location.hash!=='#/saved'||!results.contains(card)||!isCached(t))return;
      press.fired=true;
      ignoreSavedClick=true;
      savedSelection=new Set([t]);
      savedConfirm=false;
      savedNotice='';
      savedPaint();
    },500);
  });
  results.addEventListener('click',function(e){
    if(!ignoreSavedClick||e.detail===0)return;
    ignoreSavedClick=false;
    e.preventDefault();
    e.stopImmediatePropagation();
  },true);
  results.addEventListener('contextmenu',function(e){
    if(e.target.closest('.card') && (e.pointerType==='touch'||e.pointerType==='pen'||
      ignoreSavedClick||window.matchMedia('(pointer: coarse)').matches))e.preventDefault();
  });
}
window.addEventListener('pointermove',function(e){
  var p=savedPress;
  if(p && !p.fired && e.pointerId===p.id && Math.hypot(e.clientX-p.x,e.clientY-p.y)>12)stopSavedPress();
});
['pointerup','pointercancel'].forEach(function(type){
  window.addEventListener(type,function(e){if(savedPress&&e.pointerId===savedPress.id)stopSavedPress()});
});
window.addEventListener('scroll',function(){if(savedPress&&!savedPress.fired)stopSavedPress()},{passive:true});
window.addEventListener('blur',stopSavedPress);

function syncSavedTools(matches){
  var select=el('saved-select'), all=el('saved-select-all'), active=!!savedSelection;
  var n=active?savedSelection.size:0, matchesSelected=0;
  if(active)matches.forEach(function(t){if(savedSelection.has(t))matchesSelected++});
  var outside=n-matchesSelected, filtered=!!normalize(savedQuery);
  var hint=el('saved-hint');
  hint.hidden=!matches.length;
  hint.classList.toggle('is-selecting',active);
  el('saved-tools').classList.toggle('is-selecting',active);
  el('saved-results').classList.toggle('is-selecting',active);
  el('saved-start').hidden=active||!matches.length;
  el('saved-start').disabled=bulkRemoving||dlBusy;
  select.hidden=!active;
  select.disabled=bulkRemoving;
  all.hidden=!active||!matches.length;
  all.disabled=bulkRemoving||dlBusy||savedConfirm||matchesSelected===matches.length;
  all.textContent=(filtered?'Select all results':'Select all')+' ('+matches.length.toLocaleString()+')';
  el('saved-search').disabled=bulkRemoving;
  el('saved-selected').hidden=!active;
  el('saved-selected').textContent=n.toLocaleString()+' selected'+(outside?' ('+outside.toLocaleString()+' outside search)':'');
  var remove=el('saved-remove-selected'), confirm=el('saved-confirm-remove');
  remove.hidden=!active;
  remove.disabled=!n||bulkRemoving||dlBusy||savedConfirm;
  el('saved-confirm').hidden=!savedConfirm;
  el('saved-confirm-text').textContent='Remove '+n.toLocaleString()+' offline '+(n===1?'download':'downloads')+' from this device? Station pins will stay.';
  el('saved-cancel').disabled=bulkRemoving;
  confirm.disabled=!n||bulkRemoving||dlBusy;
  confirm.textContent=bulkRemoving?'Removing…':'Remove downloads';
}

async function removeSelectedDownloads(matches){
  var selection=savedSelection;
  if(!savedConfirm||!selection||!selection.size||bulkRemoving||dlBusy||removingQR)return;
  var targets=Array.from(selection),removedCount=0,failed=0;
  bulkRemoving=true;syncSavedTools(matches);
  try{
    for(var t of targets){
      try{await removeOfflineQR(t);selection.delete(t);removedCount++}
      catch(e){failed++}
    }
  }finally{
    bulkRemoving=false;
    if(location.hash==='#/saved' && savedPaint && savedSelection===selection){
      savedConfirm=false;
      if(!selection.size)savedSelection=null;
      savedNotice=removedCount.toLocaleString()+' '+(removedCount===1?'download':'downloads')+' removed.'+
        (failed?' '+failed.toLocaleString()+' could not be removed. Try again.':'');
      savedPaint();
      var focus=selection.size?el('saved-remove-selected'):el('saved-search');
      focus.focus({preventScroll:true});
    }else if(location.hash==='#/saved' && savedPaint && M.hidden)savedPaint();
    else if(DATA && (!location.hash||location.hash==='#/') && M.hidden)home();
  }
}

function searchView(t){
  var k=normalize(t),words=k.split(/\s+/).filter(Boolean);
  var res=ALL.filter(function(x){return words.length && words.every(function(w){return x._k.indexOf(w)>-1})});
  res.sort(function(a,b){
    function sc(x){var c=x.code.toLowerCase(),n=x._name;return c===t.trim().toLowerCase()?0:n===k||x._aliases.includes(k)?1:c.indexOf(k)===0?2:n.indexOf(k)===0?3:4}
    return sc(a)-sc(b)||a.name.localeCompare(b.name)});
  document.title='Search: '+t+' – Station QR Codes';
  paint=function(){
    var h='<p class="crumbs"><a href="#/">&larr; All states</a></p><h1>Search results</h1><p class="sub">'+res.length.toLocaleString()+' station'+(res.length===1?'':'s')+' matching “'+esc(t)+'”</p>';
    h+=res.length?cards(res,true):'<p class="muted">No stations found.</p>';app.innerHTML=h;bind();wireGrid();
  };
  paint();
}

/* modal */
var M=document.getElementById('modal');
function readPins(){
  try{
    var stored=JSON.parse(localStorage.getItem(PIN_KEY)||'[]');
    return new Set(Array.isArray(stored)?stored.filter(function(code){return typeof code==='string'}):[]);
  }catch(e){return new Set()}
}

function pinnedStations(){
  return Array.from(pins).map(function(code){return byCode.get(code)}).filter(Boolean);
}

function renderPins(){
  var stations=pinnedStations();
  if(!stations.length) return '';
  return '<section class="my-stations"><h2>My stations</h2><div class="pin-list">'+stations.map(function(t){
    return '<button type="button" class="pin-card" data-code="'+esc(t.code)+'"><strong>'+esc(t.name)+'</strong><span>'+
      esc(t.code)+'</span><span class="muted" data-offline="'+esc(t.code)+'">'+(isCached(t)?'Saved offline':'')+'</span></button>';
  }).join('')+'</div></section>';
}

function updateBadges(){
  app.querySelectorAll('[data-offline]').forEach(function(badge){
    var saved=isCached(byCode.get(badge.dataset.offline));
    badge.textContent=saved?'Saved offline':'';
    badge.hidden=!saved;
  });
  var count=el('saved-count');
  if(count) count.textContent=ALL.filter(isCached).length.toLocaleString();
  if(savedPaint && M.hidden)savedPaint();
  updateModalActions();
}

function updateModalActions(){
  if(!activeStation || M.hidden) return;
  var t=activeStation, pinned=pins.has(t.code), saved=isCached(t);
  el('m-pin').textContent=pinned?'Unpin station':'Pin station';
  el('m-pin').setAttribute('aria-pressed',String(pinned));
  el('m-offline').textContent=pinError || (saved?'Saved offline':savingPins.has(t.code)?'Saving QR…':pinned && t.qr?'QR not saved offline':'');
  el('m-save').hidden=!pinned || !t.qr || saved || savingPins.has(t.code);
  var remove=el('m-remove');
  remove.hidden=location.hash!=='#/saved' || !saved;
  remove.disabled=removingQR || dlBusy;
  remove.textContent=removingQR?'Removing…':'Remove download';
}

async function savePinned(t){
  if(!t.qr || savingPins.has(t.code)) return;
  savingPins.add(t.code);
  updateModalActions();
  try{
    await requestPersist();
    await saveQR(await caches.open(QR_CACHE),t.qr);
    var image=el('m-img');
    if(activeStation===t && image.complete && !image.naturalWidth) image.src=t.qr;
  }catch(e){
    if(activeStation===t) pinError='Could not save this QR offline. Try again.';
  }finally{
    savingPins.delete(t.code);
    updateBadges();
  }
}

el('m-pin').onclick=function(){
  var t=activeStation;
  if(!t) return;
  var next=readPins(), adding=!next.has(t.code);
  if(adding) next.add(t.code); else next.delete(t.code);
  try{
    localStorage.setItem(PIN_KEY,JSON.stringify(Array.from(next)));
  }catch(e){
    pinError='This browser could not save your pinned stations.';
    updateModalActions();
    return;
  }
  pins=next; pinError='';
  updateModalActions();
  if(adding) savePinned(t);
  if(!location.hash || location.hash==='#/') home();
};

el('m-save').onclick=function(){
  if(activeStation){pinError='';savePinned(activeStation)}
};
async function removeOfflineQR(t){
  var removed=await caches.open(REMOVED_CACHE);
  await removed.put(t.qr,new Response('removed'));
  try{
    await (await caches.open(QR_CACHE)).delete(t.qr);
  }catch(e){
    await removed.delete(t.qr);
    throw e;
  }
  cached.delete(t.qr);
}

el('m-remove').onclick=async function(){
  var t=activeStation;
  if(!t||!isCached(t)||location.hash!=='#/saved'||removingQR||dlBusy)return;
  removingQR=true;pinError='';updateModalActions();
  try{
    await removeOfflineQR(t);
    if(location.hash==='#/saved' && savedPaint){
      if(activeStation===t)closeModal();
      savedNotice='Download removed for '+t.name+'.';
      if(M.hidden){savedPaint();el('saved-search').focus({preventScroll:true})}
    }
    updateBadges();
  }catch(e){
    if(activeStation===t) pinError='Could not remove this download. Try again.';
  }finally{
    removingQR=false;updateModalActions();
  }
};

window.addEventListener('storage',function(event){
  if(event.key!==PIN_KEY && event.key!==null) return;
  pins=readPins();
  if(DATA && (!location.hash || location.hash==='#/')) home();
  updateModalActions();
});

function openModal(i){
  var t=view[i];if(!t)return;cur=i;activeStation=t;pinError='';
  document.getElementById('m-title').textContent=t.name+' ('+t.code+')';
  document.getElementById('m-sub').textContent=[t._s&&t._s.name,t.zone&&('Zone '+t.zone),t.address].filter(Boolean).join(' · ');
  var img=document.getElementById('m-img'),dl=document.getElementById('m-dl');
  if(t.qr){img.hidden=false;img.src=t.qr;img.alt='QR code for '+t.name;dl.hidden=false;dl.href=t.qr;dl.setAttribute('download',t.code.toLowerCase()+'_station_qr.png')}
  else{img.hidden=true;dl.hidden=true}
  var opening=M.hidden;
  M.hidden=false;document.body.style.overflow='hidden';
  updateModalActions();
  el('m-prev').disabled=i===0;
  el('m-next').disabled=i>=view.length-1;
  if(opening) el('m-close').focus();
}
function closeModal(){
  M.hidden=true;document.body.style.overflow='';
  var button=activeStation && app.querySelector('.pin-card[data-code="'+CSS.escape(activeStation.code)+'"]');
  (button || app.querySelector('.card[data-i="'+cur+'"]') || q).focus({preventScroll:true});
  activeStation=null;pinError='';
}
function step(d){var n=cur+d;if(n>=0&&n<view.length)openModal(n)}
document.getElementById('m-close').onclick=closeModal;
M.addEventListener('click',function(e){if(e.target===M)closeModal()});
document.getElementById('m-prev').onclick=function(){step(-1)};
document.getElementById('m-next').onclick=function(){step(1)};
document.addEventListener('keydown',function(e){if(M.hidden)return;if(e.key==='Escape')closeModal();if(e.key==='ArrowLeft')step(-1);if(e.key==='ArrowRight')step(1)});

/* install + offline + updates */
(function setupNetwork(){
  var pill=document.getElementById('net-pill');
  function setOffline(off){pill.hidden=!off}
  function probe(){
    fetch('index.html?online-check='+Date.now(),{cache:'no-store'}).then(function(r){
      setOffline(!r.ok);
    }).catch(function(){setOffline(true)});
  }
  function sync(){
    if(!navigator.onLine){setOffline(true);return}
    setOffline(false);
    probe();
  }
  window.addEventListener('online',sync);
  window.addEventListener('offline',function(){setOffline(true)});
  window.addEventListener('pageshow',sync);
  sync();
})();

(function setupInstall(){
  var btn=document.getElementById('btn-install');
  var hint=document.getElementById('ios-hint');
  if(isStandalone()){
    btn.hidden=true;
    hint.hidden=true;
    return;
  }
  window.addEventListener('beforeinstallprompt',function(e){
    e.preventDefault();
    deferredPrompt=e;
    btn.hidden=false;
  });
  btn.addEventListener('click',function(){
    if(!deferredPrompt)return;
    deferredPrompt.prompt();
    deferredPrompt.userChoice.finally(function(){
      deferredPrompt=null;
      btn.hidden=true;
    });
  });
  window.addEventListener('appinstalled',function(){
    deferredPrompt=null;
    btn.hidden=true;
    hint.hidden=true;
  });
  if(isIOS() && !localStorage.getItem('station-qr-ios-hint')){
    hint.hidden=false;
  }
  document.getElementById('ios-hint-dismiss').addEventListener('click',function(){
    hint.hidden=true;
    try{localStorage.setItem('station-qr-ios-hint','1')}catch(e){}
  });
})();

(function setupSW(){
  if(!('serviceWorker' in navigator)) return;
  var badgeFrame=0;
  navigator.serviceWorker.addEventListener('message',function(event){
    if(!event.data || event.data.type!=='QR_SAVED') return;
    var key=qrKey(event.data.url);
    if(!key) return;
    cached.add(key);
    if(!badgeFrame) badgeFrame=requestAnimationFrame(function(){badgeFrame=0;updateBadges()});
  });
  var banner=document.getElementById('upd-banner');
  var reloadBtn=document.getElementById('upd-reload');
  function showUpdate(reg){
    waitingReg=reg;
    banner.hidden=false;
  }
  reloadBtn.addEventListener('click',function(){
    if(waitingReg && waitingReg.waiting){
      waitingReg.waiting.postMessage({type:'SKIP_WAITING'});
    }else{
      location.reload();
    }
  });
  var refreshing=false;
  // Reload only when an updated worker takes control, not on the first clients.claim().
  if(navigator.serviceWorker.controller){
    navigator.serviceWorker.addEventListener('controllerchange',function(){
      if(refreshing)return;
      refreshing=true;
      location.reload();
    });
  }
  navigator.serviceWorker.register('sw.js',{scope:'./'}).then(function(reg){
    if(reg.waiting && navigator.serviceWorker.controller) showUpdate(reg);
    reg.addEventListener('updatefound',function(){
      var w=reg.installing;
      if(!w)return;
      w.addEventListener('statechange',function(){
        if(w.state==='installed' && navigator.serviceWorker.controller) showUpdate(reg);
      });
    });
  }).catch(function(){});
})();
})();
