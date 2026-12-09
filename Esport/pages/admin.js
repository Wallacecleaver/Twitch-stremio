const ESPORT_TAB=['esport','Esport',['esport']];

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
 const games=[['rl','Rocket League'],['val','Valorant'],['lol','League of Legends'],['fn','Fortnite']];
 const makeChannel=(c={})=>{
  const row=document.createElement('div');
  row.className='es-row';
  row.innerHTML=select('game',games,c.game||'rl')
   +input('login','Pseudo Twitch',c.login,25,'required pattern="[a-zA-Z0-9_]{3,25}"')
   +input('label','Nom affiché',c.label,30)
   +select('lang',[['FR','FR'],['EN','EN']],c.lang||'FR')
   +select('role',[['Officiel','Officiel'],['Co-stream','Co-stream']],c.role||'Co-stream')
   +'<label><input data-key="off" type="checkbox"'+(c.off?' checked':'')+'> Désactivée</label><button class="btn" type="button">Retirer</button>';
  row.querySelector('button').onclick=()=>row.remove();
  return row;
 };
 const channels=$('#es-admin-channels'), comps=$('#es-admin-comps'), selection=$('#es-selection');
 let competitions=[];
 const competitionFields=()=>[...comps.querySelectorAll('[data-id]')];
 const showSelection=()=>{
  const total=comps.querySelectorAll('[data-key="on"]:checked').length;
  selection.textContent=total===1?'1 compétition active':total+' compétitions actives';
 };
 function selectGame(game){
  for(const field of competitionFields())field.querySelector('[data-key="on"]').checked=field.dataset.game===game;
  showSelection();
  status.textContent='Enregistre pour appliquer la sélection.';
 }
 $('#es-only-rl').onclick=()=>selectGame('rl');
 $('#es-no-competitions').onclick=()=>selectGame(null);
 comps.addEventListener('change',e=>{if(e.target.dataset.key==='on')showSelection()});
 function render(r){
  const s=r.settings;
  competitions=r.competitions;
  $('#es-admin-enabled').checked=s.enabled;
  $('#es-admin-year').value=s.startYear;
  form.querySelectorAll('[data-es-feature]').forEach(el=>{el.checked=s.feat[el.dataset.esFeature]});
  for(const key of ['live','team','replays'])$('#es-cat-'+key).value=s.catNames[key]||'';
  comps.innerHTML=games.map(([game,label])=>{
   const rows=competitions.filter(c=>(c.game||'val')===game).map(c=>{
    const m=s.compMeta[c.id]||{};
    return '<div class="es-row" data-id="'+esc(c.id)+'" data-game="'+game+'"><label><input data-key="on" type="checkbox"'+(s.comps.includes(c.id)?' checked':'')+'> '+esc(c.name)+'</label>'
     +input('name','Nom du catalogue',m.name,40)+input('desc','Description',m.desc,200)+input('logo','URL du logo HTTPS',m.logo,300,'type="url"')+'</div>';
   }).join('');
   return rows?'<fieldset class="es-competition-group"><legend>'+label+'</legend><div class="es-list">'+rows+'</div></fieldset>':'';
  }).join('');
  showSelection();
  channels.replaceChildren(...r.channels.map(makeChannel));
  events.render(s.fortnite.events,competitions);
  writeJson('#es-admin-casters',s.teamChannels);
  writeJson('#es-admin-structures',s.fortnite.structures);
  writeJson('#es-admin-suggest',s.fortnite.suggest);
  form.hidden=false;
 }
 const redactKey=r=>{osirion.textContent=r.set?(r.inherited?'Clé fournie par le serveur.':'Clé enregistrée.'):'Aucune clé enregistrée.'};
 $('#es-admin-add-channel').onclick=()=>{
  if(channels.children.length>=40)return toast('40 chaînes maximum.',true);
  const row=makeChannel();channels.append(row);row.querySelector('input').focus();
 };
 $('#es-admin-reset-channels').onclick=()=>{
  channels.replaceChildren();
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
   const rows=competitionFields().map(row=>({id:row.dataset.id,...values(row)}));
   const patch={
    enabled:$('#es-admin-enabled').checked,
    startYear:Number($('#es-admin-year').value),
    feat:Object.fromEntries([...form.querySelectorAll('[data-es-feature]')].map(el=>[el.dataset.esFeature,el.checked])),
    comps:rows.filter(r=>r.on).map(r=>r.id),
    compMeta:Object.fromEntries(rows.map(({id,name,desc,logo})=>[id,{name,desc,logo}])),
    catNames:names,
    channels:[...channels.children].map(values),
    teamChannels:readJson('#es-admin-casters',false),
    fortnite:{events:events.read(),structures:readJson('#es-admin-structures',true),suggest:readJson('#es-admin-suggest',true)},
   };
   render(await candidate('settings',patch));
   status.textContent='Réglages enregistrés.';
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
 api('esport/osirion').then(redactKey).catch(()=>{osirion.textContent='État de la clé indisponible.'});
}
