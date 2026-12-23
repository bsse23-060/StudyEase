import {add,toggle,remove,restore,select,summary} from './model.mjs';
const $=id=>document.getElementById(id),KEY='studyease-tasks-v1';
function dateNow(){const d=new Date();return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;}
let tasks=[],storageOk=true;
function readLatest(){
 if(!storageOk)return;
 try{tasks=restore(localStorage.getItem(KEY))}
 catch{storageOk=false;$('status').textContent='Saved data could not be read. This session will not overwrite it.';}
}
readLatest();
function persist(){
 if(!storageOk){$('status').textContent='Updated in this session only. Storage is unavailable.';return;}
 try{localStorage.setItem(KEY,JSON.stringify(tasks));$('status').textContent='Saved on this device.';}
 catch{storageOk=false;$('status').textContent='Updated in this session only. Storage is unavailable.';}
}
function change(fn){
 try{readLatest();tasks=fn(tasks);persist();render();return true;}
 catch(e){$('status').textContent=e.message;render();return false;}
}
function btn(label,task,action,fn){
 const b=document.createElement('button');b.type='button';b.className='sub';
 b.textContent=label;b.dataset.taskId=task.id;b.dataset.action=action;
 b.setAttribute('aria-label',label+' '+task.title);b.addEventListener('click',fn);return b;
}
function render(){
 const focused=document.activeElement,taskId=focused?.dataset.taskId,action=focused?.dataset.action;
 const today=dateNow(),s=summary(tasks,today);for(const k of ['pending','overdue','done'])$(k).textContent=s[k];
 $('minutes').textContent=`${s.minutes} min`;$('tasks').replaceChildren();
 const visible=select(tasks,today,$('filter').value);
 for(const t of visible){
  const li=document.createElement('li'),name=document.createElement('strong'),meta=document.createElement('p');
  name.textContent=t.title;meta.textContent=`${t.date} · ${t.minutes} min · ${t.done?'Done':t.date<today?'Overdue':'Pending'}`;
  li.append(name,meta,btn(t.done?'Reopen':'Complete',t,'toggle',()=>change(list=>toggle(list,t.id))),btn('Remove',t,'remove',()=>change(list=>remove(list,t.id))));
  $('tasks').append(li);
 }
 if(!visible.length)$('tasks').append(Object.assign(document.createElement('li'),{textContent:'No tasks in this view.'}));
 if(taskId){const replacement=[...$('tasks').querySelectorAll('button')].find(b=>b.dataset.taskId===taskId&&b.dataset.action===action);(replacement||$('filter')).focus();}
}
$('taskForm').addEventListener('submit',e=>{
 e.preventDefault();
 const id=crypto.randomUUID();
 if(change(list=>add(list,{title:$('title').value,date:$('date').value,minutes:$('minutesIn').valueAsNumber},id))){$('title').value='';$('title').focus();}
});
$('filter').addEventListener('change',render);
window.addEventListener('storage',e=>{
 if(storageOk&&(e.key===KEY||e.key===null)&&e.storageArea===localStorage){readLatest();render();if(storageOk)$('status').textContent='Tasks refreshed from another tab.';}
});
window.addEventListener('focus',()=>{if(storageOk){readLatest();render();}});
$('date').value=dateNow();render();
