const ESPORT_TAB=['esport','Esport',['esport','es-rl','es-val','es-lol','es-fn','es-cal']];
const ESPORT_SUB={esport:'Vue d\u2019ensemble','es-rl':'Rocket League','es-val':'Valorant','es-lol':'League of Legends','es-fn':'Fortnite','es-cal':'Calendriers'};
const ESPORT_GAMES=[
 ['rl','Rocket League','#2f8cff','M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1.2 4.2-1.6 4.3h3.2l-3.6 7.3.9-5.2H8.9z','RLCS, Majors, championnat du monde et Esports World Cup'],
 ['val','Valorant','#ff4655','M2.5 5.5h5l5 9.2V20L2.5 5.5zm19 0h-5l-4 7.3V20l9-14.5z','VCT EMEA, Masters et Champions, Game Changers, Esports World Cup'],
 ['lol','League of Legends','#c8aa6e','M12 2 20.5 7v10L12 22l-8.5-5V7zm0 4.2L7.3 9v6L12 17.8 16.7 15V9z','Worlds, MSI, LEC, LFL et Esports World Cup'],
 ['fn','Fortnite','#8b5cf6','M5 3h13v4.5h-8V10h6.5v4.5H10V21H5z','FNCS, championnat du monde et Esports World Cup'],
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
 const tile=(g,src,size)=>'<span class="es-logo '+(size||'')+'" style="--g:'+gameOf[g][2]+'">'+glyph(g)+(/^https:\/\//.test(src||'')?'<img src="'+esc(src)+'" alt="" loading="lazy" referrerpolicy="no-referrer">':'')+'</span>';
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
  const box=card.querySelector('.es-logo'), old=box.querySelector('img'), src=logoSrc(card);
  if(old)old.remove();
  if(src){const img=document.createElement('img');img.alt='';img.loading='lazy';img.referrerPolicy='no-referrer';img.src=src;box.append(img)}
 };
 const refresh=()=>{
  for(const card of compCards())card.classList.toggle('on',card.querySelector('[data-key="on"]').checked);
  for(const [g,label] of GAMES){
   const cards=compCards().filter(c=>c.dataset.game===g), on=cards.filter(c=>c.classList.contains('on'));
   const head=$('#es-head-'+g), note=head&&head.querySelector('.count');
   if(note)note.textContent=on.length+' / '+cards.length+(on.length>1?' compétitions actives':' compétition active');
   const gc=$('#es-g-'+g);
   if(gc){
    gc.querySelector('small').textContent=on.length+' / '+cards.length+' compétitions · '+chans(g).children.length+' chaîne'+(chans(g).children.length>1?'s':'');
    gc.querySelector('.es-minis').innerHTML=cards.map(c=>tile(g,logoSrc(c),'sm').replace('es-logo ','es-logo '+(c.classList.contains('on')?'on ':''))).join('');
   }
  }
 };
 // les logos qui ne chargent pas retombent sur l'icône du jeu
 form.addEventListener('error',e=>{if(e.target.tagName==='IMG')e.target.remove()},true);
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
  $('#es-games').innerHTML=GAMES.map(([g,label,color,,desc])=>'<button type="button" class="es-gcard" id="es-g-'+g+'" data-go="es-'+g+'" style="--g:'+color+'"><span class="top">'+tile(g,'','xl')+'<span><b>'+esc(label)+'</b><small></small></span></span><span class="es-minis"></span></button>').join('');
  for(const [g,label,color,,desc] of GAMES){
   const list=competitions.filter(c=>(c.game||'val')===g);
   $('#es-head-'+g).style.setProperty('--g',color);
   $('#es-head-'+g).innerHTML=tile(g,'','xl')+'<div class="txt"><h1>'+esc(label)+'</h1><p>'+esc(desc)+' · <span class="count"></span></p></div>'
    +'<div class="acts"><button class="btn" type="button" data-act="all" data-game="'+g+'">Tout activer</button><button class="btn" type="button" data-act="none" data-game="'+g+'">Tout décocher</button></div>';
   $('#es-comps-'+g).innerHTML=list.map(c=>{
    const m=compMeta[c.id]||{};
    return '<article class="es-comp" data-id="'+esc(c.id)+'" data-game="'+g+'" style="--g:'+color+'"><div class="top">'+tile(g,m.logo||autoLogos[c.id],'')
     +'<div class="ttl"><b>'+esc(c.name)+'</b><span>'+esc(c.desc||'')+'</span></div>'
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
