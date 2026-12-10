const ESPORT_TAB=['esport','Esport',['esport','es-rl','es-val','es-lol','es-fn','es-cal']];
const ESPORT_SUB={esport:'Vue d\u2019ensemble','es-rl':'Rocket League','es-val':'Valorant','es-lol':'League of Legends','es-fn':'Fortnite','es-cal':'Calendriers'};
const ESPORT_GAMES=[
 ['rl','Rocket League','#2f8cff','M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm0 2.2a7.8 7.8 0 1 1 0 15.6 7.8 7.8 0 0 1 0-15.6zM13.1 6.6 8.6 13h3l-.9 4.4 4.7-6.5h-3.1z','RLCS, Majors, championnat du monde et Esports World Cup'],
 ['val','Valorant','#ff4655','M23.792 2.152a.252.252 0 0 0-.098.083c-3.384 4.23-6.769 8.46-10.15 12.69-.107.093-.025.288.119.265 2.439.003 4.877 0 7.316.001a.66.66 0 0 0 .552-.25c.774-.967 1.55-1.934 2.324-2.903a.72.72 0 0 0 .144-.49c-.002-3.077 0-6.153-.003-9.23.016-.11-.1-.206-.204-.167zM.077 2.166c-.077.038-.074.132-.076.205.002 3.074.001 6.15.001 9.225a.679.679 0 0 0 .158.463l7.64 9.55c.12.152.308.25.505.247 2.455 0 4.91.003 7.365 0 .142.02.222-.174.116-.265C10.661 15.176 5.526 8.766.4 2.35c-.08-.094-.174-.272-.322-.184z','VCT EMEA, Masters et Champions, Game Changers, Esports World Cup'],
 ['lol','League of Legends','#c8aa6e','m1.912 0 1.212 2.474v19.053L1.912 24h14.73l1.337-4.682H8.33V0ZM12 1.516c-.913 0-1.798.112-2.648.312v1.74a9.738 9.738 0 0 1 2.648-.368c5.267 0 9.536 4.184 9.536 9.348a9.203 9.203 0 0 1-2.3 6.086l-.273.954-.602 2.112c2.952-1.993 4.89-5.335 4.89-9.122C23.25 6.468 18.213 1.516 12 1.516Zm0 2.673c-.924 0-1.814.148-2.648.414v13.713h8.817a8.246 8.246 0 0 0 2.36-5.768c0-4.617-3.818-8.359-8.529-8.359zM2.104 7.312A10.858 10.858 0 0 0 .75 12.576c0 1.906.492 3.7 1.355 5.266z','Worlds, MSI, LEC, LFL et Esports World Cup'],
 ['fn','Fortnite','#8b5cf6','m15.767 14.171.097-5.05H12.4V5.197h3.99L16.872 0H7.128v24l5.271-.985V14.17z','FNCS, championnat du monde et Esports World Cup'],
];

function loadEsport({$,api,esc,toast}){
 const form=$('#es-admin-settings');
 if(form.dataset.loading || !form.hidden)return;
 form.dataset.loading='1';
 const status=$('#es-admin-status'), osirion=$('#es-osirion-status');
 const events=esportEventEditor({root:$('#es-admin-events'),add:$('#es-add-event'),esc,toast});
 form.addEventListener('invalid',e=>{
  for(let wrapper=e.target.closest('details');wrapper;wrapper=wrapper.parentElement.closest('details'))wrapper.open=true;
 },true);
 const post=(path,input)=>api('esport/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)});
 const candidate=(path,input)=>post(path,input).then(r=>{if(r.error)throw new Error(r.error);return r});
 const writeJson=(id,value)=>$(id).value=JSON.stringify(value,null,2);
 const readJson=(id,array)=>{
  const field=$(id);
  try{
   const value=JSON.parse(field.value);
   if(value && typeof value==='object' && Array.isArray(value)===array)return value;
  }catch{ /* erreur affichée sous le formulaire */ }
  throw new Error(field.parentElement.firstChild.textContent.trim()+' contient un JSON invalide.');
 };
 const select=(key,choices,value)=>'<select data-key="'+key+'" aria-label="'+esc(key)+'">'+choices.map(([id,label])=>'<option value="'+esc(id)+'"'+(id===value?' selected':'')+'>'+esc(label)+'</option>').join('')+'</select>';
 const input=(key,title,val,max,extra='')=>'<input data-key="'+key+'" aria-label="'+title+'" placeholder="'+title+'" maxlength="'+max+'" value="'+esc(val||'')+'" '+extra+'>';
 const GAMES=ESPORT_GAMES, gameOf=Object.fromEntries(GAMES.map(g=>[g[0],g]));
 let autoLogos={};
 const glyph=g=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+gameOf[g][3]+'"/></svg>';
 const wmark=g=>realLogo(g)?'':glyph(g);
 const realLogo=g=>(typeof ESPORT_LOGOS==='object'&&ESPORT_LOGOS[g])||'';
 const isImg=u=>/^(https:\/\/|data:image\/png;base64,)/.test(u||'');
 const tile=(g,src,size)=>{
  const url=isImg(src)?src:realLogo(g), real=url.startsWith('data:');
  return '<span class="es-logo '+(size||'')+(real?' real':'')+'" style="--g:'+gameOf[g][2]+'">'+(url?'':glyph(g))+(url?'<img src="'+esc(url)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'')+'</span>';
 };
 const makeChannel=(c={})=>{
  const g=gameOf[c.game]?c.game:'rl', row=document.createElement('div');
  row.className='es-chan';row.dataset.game=g;row.style.setProperty('--g',gameOf[g][2]);
  row.innerHTML='<span class="av">'+esc((c.login||'+')[0].toUpperCase())+'</span><input data-key="game" type="hidden" value="'+g+'">'
   +input('login','Pseudo Twitch',c.login,25,'required pattern="[a-zA-Z0-9_]{3,25}"')
   +input('label','Nom affiché',c.label,30)
   +select('lang',[['FR','FR'],['EN','EN']],c.lang||'FR')
   +select('role',[['Officiel','Officiel'],['Co-stream','Co-stream']],c.role||'Co-stream')
   +'<label><input data-key="off" type="checkbox"'+(c.off?' checked':'')+'> Désactivée</label><button class="btn" type="button">Retirer</button>';
  row.querySelector('button').onclick=()=>{row.remove();dirty()};
  return row;
 };
 const chans=g=>$('#es-ch-'+g), allChannels=()=>GAMES.flatMap(([g])=>[...chans(g).children]);
 const comps=form, savebar=$('#es-savebar'), dirtyNote=$('#es-dirty');
 let competitions=[], compMeta={};
 const compCards=()=>[...form.querySelectorAll('.es-comp')];
 const dirty=()=>{savebar.classList.add('dirty');dirtyNote.textContent='Modifications non enregistrées'};
 const clean=()=>{savebar.classList.remove('dirty');dirtyNote.textContent=''};
 const logoSrc=card=>{
  const own=card.querySelector('[data-key="logo"]').value.trim();
  return /^https:\/\//.test(own)?own:(autoLogos[card.dataset.id]||'');
 };
 const paintLogo=card=>{
  const box=card.querySelector('.es-logo'), old=box.querySelector('img'), src=logoSrc(card)||realLogo(card.dataset.game);
  if(old)old.remove();
  box.classList.toggle('real',src.startsWith('data:'));
  if(src){const img=document.createElement('img');img.alt='';img.loading='lazy';img.referrerPolicy='no-referrer';img.src=src;box.append(img)}
 };
 const refresh=()=>{
  for(const card of compCards()){
   const on=card.querySelector('[data-key="on"]').checked;
   card.classList.toggle('on',on);
   const st=card.querySelector('.st');st.textContent=on?'Actif':'Inactif';st.classList.toggle('on',on);
  }
  for(const [g] of GAMES){
   const cards=compCards().filter(c=>c.dataset.game===g), on=cards.filter(c=>c.classList.contains('on')).length, n=chans(g).children.length;
   const s1=on+' / '+cards.length+' compétition'+(cards.length>1?'s':''), s2=n+' chaîne'+(n>1?'s':'');
   for(const root of [$('#es-head-'+g),$('#es-g-'+g)]){
    if(!root)continue;
    root.querySelector('.s-comps').textContent=s1;root.querySelector('.s-chan').textContent=s2;
    root.classList.toggle('live',on>0);
   }
   const gc=$('#es-g-'+g);
   if(gc)gc.querySelector('.es-minis').innerHTML=cards.map(c=>tile(g,logoSrc(c),'sm').replace('es-logo ','es-logo '+(c.classList.contains('on')?'on ':''))).join('');
  }
 };
 // les logos qui ne chargent pas retombent sur l'icône du jeu
 form.addEventListener('error',e=>{
  const img=e.target;if(img.tagName!=='IMG')return;
  const box=img.closest('.es-logo'), g=(img.closest('[data-game]')||{dataset:{}}).dataset.game||'', fallback=realLogo(g);
  if(box&&fallback&&img.src!==fallback){img.src=fallback;box.classList.add('real')}
  else{img.remove();if(box&&g&&!box.querySelector('svg'))box.insertAdjacentHTML('afterbegin',glyph(g))}
 },true);
 form.addEventListener('input',e=>{
  dirty();
  if(e.target.dataset.key==='logo'){const card=e.target.closest('.es-comp');paintLogo(card);refresh()}
 });
 form.addEventListener('change',e=>{
  dirty();
  if(e.target.dataset.key==='on')refresh();
 });
 form.addEventListener('click',e=>{
  const act=e.target.closest('[data-act]'), add=e.target.closest('[data-add]'), jump=e.target.closest('[data-go]');
  if(jump)return go(jump.dataset.go);
  if(add){
   if(allChannels().length>=40)return toast('40 chaînes maximum.',true);
   const row=makeChannel({game:add.dataset.add});chans(add.dataset.add).append(row);row.querySelector('input[data-key="login"]').focus();refresh();dirty();
  }
  if(act){
   const g=act.dataset.game, on=act.dataset.act==='all';
   for(const card of compCards().filter(c=>c.dataset.game===g))card.querySelector('[data-key="on"]').checked=on;
   refresh();dirty();
  }
 });
 function render(r){
  const s=r.settings;
  competitions=r.competitions;compMeta=s.compMeta||{};
  $('#es-admin-enabled').checked=s.enabled;
  $('#es-admin-year').value=s.startYear;
  form.querySelectorAll('[data-es-feature]').forEach(el=>{el.checked=s.feat[el.dataset.esFeature]});
  for(const key of ['live','team','replays'])$('#es-cat-'+key).value=s.catNames[key]||'';
  $('#es-games').innerHTML=GAMES.map(([g,label,color,,desc])=>'<button type="button" class="es-gcard" id="es-g-'+g+'" data-game="'+g+'" data-go="es-'+g+'" style="--g:'+color+'"><span class="wm">'+wmark(g)+'</span>'
   +'<span class="top">'+tile(g,'','xl')+'<span class="nm"><b>'+esc(label)+'</b><small>'+esc(desc)+'</small></span></span>'
   +'<span class="chips"><span class="chip s-comps"></span><span class="chip s-chan"></span></span><span class="es-minis"></span><span class="go">Gérer →</span></button>').join('');
  for(const [g,label,color,,desc] of GAMES){
   const list=competitions.filter(c=>(c.game||'val')===g);
   $('#es-head-'+g).style.setProperty('--g',color);
   $('#es-head-'+g).innerHTML='<span class="wm">'+wmark(g)+'</span>'+tile(g,'','xl')+'<div class="txt"><h1>'+esc(label)+'</h1><p>'+esc(desc)+'</p><div class="chips"><span class="chip s-comps"></span><span class="chip s-chan"></span></div></div>'
    +'<div class="acts"><button class="btn" type="button" data-act="all" data-game="'+g+'">Tout activer</button><button class="btn" type="button" data-act="none" data-game="'+g+'">Tout décocher</button></div>';
   $('#es-comps-'+g).innerHTML=list.map(c=>{
    const m=compMeta[c.id]||{};
    return '<article class="es-comp" data-id="'+esc(c.id)+'" data-game="'+g+'" style="--g:'+color+'"><div class="top">'+tile(g,m.logo||autoLogos[c.id],'')
     +'<div class="ttl"><em class="st">Inactif</em><b>'+esc(c.name)+'</b><span>'+esc(c.desc||'')+'</span></div>'
     +'<span class="es-switch"><input data-key="on" type="checkbox" aria-label="Activer '+esc(c.name)+'"'+(s.comps.includes(c.id)?' checked':'')+'><i></i></span></div>'
     +'<details><summary>Personnaliser le catalogue</summary><div class="es-fields">'
     +'<label>Nom du catalogue '+input('name','Nom du catalogue',m.name,40)+'</label>'
     +'<label>Description '+input('desc','Description',m.desc,200)+'</label>'
     +'<label>Logo (lien HTTPS) '+input('logo','https://…',m.logo,300,'type="url"')+'</label>'
     +'</div></details></article>';
   }).join('');
   $('#es-comps-'+g).parentElement.style.setProperty('--g',color);
   chans(g).replaceChildren(...r.channels.filter(c=>c.game===g).map(makeChannel));
  }
  for(const g of ['rl','val','lol','fn'])chans(g).parentElement.parentElement.style.setProperty('--g',gameOf[g][2]);
  events.render(s.fortnite.events,competitions);
  writeJson('#es-admin-casters',s.teamChannels);
  writeJson('#es-admin-structures',s.fortnite.structures);
  writeJson('#es-admin-suggest',s.fortnite.suggest);
  form.hidden=false;
  if(!savebar.contains(status))savebar.prepend(status);
  refresh();clean();
 }
 const redactKey=r=>{osirion.textContent=r.set?(r.inherited?'Clé fournie par le serveur.':'Clé enregistrée.'):'Aucune clé enregistrée.'};
 $('#es-admin-reset-channels').onclick=()=>{
  for(const [g] of GAMES)chans(g).replaceChildren();
  refresh();dirty();
  status.textContent='Enregistre pour rétablir les chaînes par défaut.';
 };
 const values=row=>Object.fromEntries([...row.querySelectorAll('[data-key]')].map(e=>[e.dataset.key,e.type==='checkbox'?e.checked:e.value.trim()]));
 form.onsubmit=async event=>{
  event.preventDefault();
  const button=event.submitter||form.querySelector('button[type=submit]');
  if(button?.disabled)return;
  if(button)button.disabled=true;
  try{
   const names=Object.fromEntries(['live','team','replays'].map(k=>[k,$('#es-cat-'+k).value]));
   const rows=compCards().map(row=>({id:row.dataset.id,...values(row)}));
   const patch={
    enabled:$('#es-admin-enabled').checked,
    startYear:Number($('#es-admin-year').value),
    feat:Object.fromEntries([...form.querySelectorAll('[data-es-feature]')].map(el=>[el.dataset.esFeature,el.checked])),
    comps:rows.filter(r=>r.on).map(r=>r.id),
    compMeta:Object.fromEntries(rows.map(({id,name,desc,logo})=>[id,{name,desc,logo}])),
    catNames:names,
    channels:allChannels().map(values),
    teamChannels:readJson('#es-admin-casters',false),
    fortnite:{events:events.read(),structures:readJson('#es-admin-structures',true),suggest:readJson('#es-admin-suggest',true)},
   };
   render(await candidate('settings',patch));
   clean();status.textContent='Réglages enregistrés.';
  }catch(e){status.textContent=e.message}
  finally{if(button)button.disabled=false}
 };
 $('#es-admin-check').onclick=async event=>{
  const button=event.currentTarget, output=$('#es-admin-calendar'), list=$('#es-calendar-sources');
  button.disabled=true;output.textContent='Lecture des sources…';list.replaceChildren();
  try{
   const r=await candidate('calendar',{});
   output.textContent=r.sources.length?'Vérification terminée.':'Aucune compétition activée.';
   const f=new Intl.DateTimeFormat('fr-FR',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Paris'});
   for(const source of r.sources){
    const li=document.createElement('li'), name=document.createElement('strong'), detail=document.createElement('span');
    name.textContent=source.game+' · '+(source.errors.length?(source.stale?'Données en cache':source.total?'Lecture partielle':'Indisponible'):'Connecté');
    detail.className='dim';
    detail.textContent=source.total+' matchs · '+source.live+' en direct · '+source.upcoming+' à venir'
     +(source.lastSuccessAt?' · dernière lecture complète le '+f.format(source.lastSuccessAt):'');
    li.append(name,detail);
    for(const error of source.errors){
     const note=document.createElement('span');
     note.className='dim';note.textContent=error;li.append(note);
    }
    list.append(li);
   }
   const off=r.official;
   if(off){ // calendrier officiel rocketleague.com/competitive/schedule
    const li=document.createElement('li'), name=document.createElement('strong'), detail=document.createElement('span');
    name.textContent='Rocket League · calendrier officiel · '+(off.error&&!off.total?'Indisponible':'Connecté');
    detail.className='dim';
    detail.textContent=off.total+' événements lus'+(off.checkedAt?' · lu le '+f.format(off.checkedAt):'');
    li.append(name,detail);
    const d=new Intl.DateTimeFormat('fr-FR',{day:'numeric',month:'short',timeZone:'Europe/Paris'});
    for(const e of off.upcoming||[]){
     const note=document.createElement('span');
     note.className='dim';
     note.textContent='• '+e.name+' · '+d.format(e.start)+(e.end&&d.format(e.end)!==d.format(e.start)?' → '+d.format(e.end):'')+[e.location,e.teams?e.teams+' équipes':'',e.prize].filter(Boolean).map(x=>' · '+x).join('');
     li.append(note);
    }
    if(off.error){const note=document.createElement('span');note.className='dim';note.textContent=off.error;li.append(note)}
    list.append(li);
   }
  }catch(e){output.textContent=e.message}
  finally{button.disabled=false}
 };
 const keyForm=$('#es-admin-osirion');
 keyForm.onsubmit=async event=>{
  event.preventDefault();
  const action=event.submitter?.value||'save', key=$('#es-osirion-key');
  if(action==='save'&&!key.value.trim()){key.focus();return}
  const buttons=[...keyForm.querySelectorAll('button')];buttons.forEach(b=>{b.disabled=true});
  try{
   if(action==='test'){
    osirion.textContent='Vérification en cours…';
    const r=await candidate('osirion',{action:'test'});
    osirion.textContent=['Tournois trouvés · '+r.n,...r.errors].join(' · ');
   }else{
    redactKey(await candidate('osirion',{action:'save',key:action==='clear'?'':key.value}));
    key.value='';
   }
  }catch(e){osirion.textContent=e.message}
  finally{buttons.forEach(b=>{b.disabled=false})}
 };
 api('esport/settings').then(r=>{
  if(r.error)throw new Error(r.error);
  render(r);
  status.textContent='';
 }).catch(()=>{status.textContent='Impossible de charger Esport. Rouvre cet onglet pour réessayer.'})
  .finally(()=>{delete form.dataset.loading});
 api('esport/logos').then(r=>{autoLogos=r&&r.logos||{};compCards().forEach(paintLogo);refresh()}).catch(()=>{});
 api('esport/osirion').then(redactKey).catch(()=>{osirion.textContent='État de la clé indisponible.'});
}
