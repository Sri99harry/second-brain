'use strict'
function createFormatsPage(accent){
 const page=document.querySelector('#formatsPage'),editor=document.querySelector('#formatEditor')
 page.style.setProperty('--category-color',accent)
 editor.style.setProperty('--category-color',accent)
 const key='absolute-cinema.formats-demo.v1'
 let catalog,temporary=false,current=null
 try{
  const data=localStorage.getItem(key)
  catalog=new FormatCatalog(data?JSON.parse(data):undefined)
 }catch{temporary=true;catalog=new FormatCatalog()}
 function persist(){
  if(!temporary)try{localStorage.setItem(key,JSON.stringify(catalog.data))}catch{temporary=true}
 }
 const paths={
  Film:'M3 3h18v18H3zM7 3v18M17 3v18M3 9h4m10 0h4M3 15h4m10 0h4M7 12h10',
  Screen:'M3 4h18v13H3zM8 21h8m-4-4v4M10 8l4 2.5-4 2.5z',
  Comedy:'M3 4q9 4 18 0v7q0 7-9 10-9-3-9-10zM7 10h2m6 0h2M8 14q4 5 8 0',
  Layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  Globe:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
  Camera:'M3 6h12v12H3zM15 10l6-4v12l-6-4z',
  Clapper:'M3 9h18v11H3zM3 9L2 5l18-3 1 4zM7 5l3 3m3-4 3 3',
  Play:'M6 3l15 9-15 9z',
  Star:'M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z',
  Music:'M9 17V6l11-3v12M9 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0m11-2a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  Book:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  Ticket:'M2 5h20v5a2 2 0 0 0 0 4v5H2v-5a2 2 0 0 0 0-4zM15 5v3m0 3v2m0 3v3',
  Edit:'M4 16L17 3l4 4L8 20l-5 1zM14 6l4 4',
  Back:'M20 12H4m7-7-7 7 7 7',Next:'M4 12h16m-7-7 7 7-7 7',Add:'M12 4v16M4 12h16'
 }
 const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
 const escape=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
 const count=n=>n+' title'+(n===1?'':'s')
 const kind=f=>f.episodic?'Episodic':'Standalone'
 const formatHash='#category/formats'
 function card(f){
  return `<article>
   <a class="libraryLink" href="${formatHash}/${escape(f.id)}">
    <span class="symbol">${icon(f.icon)}</span><h2>${escape(f.name)}</h2>
    <p class="meta">${count(catalog.library(f.id).length)} · ${kind(f)}</p><span class="open">${icon('Next')}</span>
   </a>
   <button class="edit" data-edit="${escape(f.id)}" aria-label="Edit ${escape(f.name)}" title="Edit format and order">${icon('Edit')}</button>
  </article>`
 }
 function render(){
  const f=catalog.find(current),list=catalog.data.formats
  const items=f?catalog.library(f.id):[]
  const heading=f?f.name:current?'Format unavailable':'Formats'
  document.title=heading+' · Absolute Cinema'
  const body=!current?`<div class="collection">${list.map(card).join('')}</div>`:
   !f?'<div class="empty">This format is no longer available.</div>':
   items.length?`<ul class="titleList">${items.map(t=>`<li><span class="symbol">${icon(f.icon)}</span><strong>${escape(t.name)}</strong></li>`).join('')}</ul>`:
    '<div class="empty"><h2>No titles yet</h2><p>This library is empty.</p></div>'
  page.innerHTML=`<main>
    <a class="return" href="${current?formatHash:'#'}">${icon('Back')} Back to ${current?'Formats':'Cinema'}</a>
    <div class="heading"><div><h1 id="formatsTitle" tabindex="-1">${escape(heading)}</h1>
    <p>${f?kind(f)+' · '+count(items.length):current?'':list.length+' formats · '+count(catalog.data.titles.length)}</p></div>
    ${f?`<button data-edit="${escape(f.id)}">${icon('Edit')} Edit format</button>`:current?'':`<button class="primary" data-add>${icon('Add')} Add Format</button>`}</div>
    ${body}<p class="note">Prototype · Sample titles · ${temporary?'Changes last until reload':'Changes saved in this browser'}</p>
  </main>`
 }
 function complete(id,deleted=false){
  persist();editor.close()
  if(deleted&&current){location.replace(formatHash);return}
  const y=page.scrollTop
  render()
  page.scrollTop=y
  const target=Array.from(page.querySelectorAll('[data-edit]')).find(b=>b.dataset.edit===id)
  ;(target||page.querySelector('[data-add]')).focus()
 }
 function edit(id){
  const f=catalog.find(id),locked=f&&catalog.library(id).length
  const list=catalog.data.formats
  let chosen=f?.icon||'Clapper'
  editor.innerHTML=`<form>
   <h2 id="editorTitle">${f?'Edit format':'Add Format'}</h2>
   <fieldset><label for="formatName">Format name</label><input id="formatName" name="formatName" maxlength="48" autocomplete="off" required placeholder="Short Films" value="${escape(f?.name||'')}" autofocus></fieldset>
   <div class="fields"><fieldset><label for="kind">Content type</label><select id="kind" ${locked?'disabled':''}><option value="single">Standalone</option><option value="episodes" ${f?.episodic?'selected':''}>Episodic</option></select></fieldset>
   <fieldset><label for="position">Position</label><select id="position">${Array.from({length:list.length+(f?0:1)},(_,i)=>`<option value="${i}" ${i===(f?list.indexOf(f):list.length)?'selected':''}>${i+1}</option>`).join('')}</select></fieldset></div>
   <fieldset><legend>Icon</legend><div class="icons">${FormatCatalog.icons.map(k=>`<button type="button" data-icon="${k}" aria-label="${k}" title="${k}" aria-pressed="${chosen===k}">${icon(k)}</button>`).join('')}</div></fieldset>
   ${locked?`<p class="rule">This format contains ${count(locked)}. Deletion and content type changes are disabled to protect the library.</p>`:''}
   <p role="alert" class="error"></p>
   <div class="actions">${f&&!locked?'<button type="button" class="danger">Delete</button>':''}<button type="button" class="cancel">Cancel</button><button class="primary">${f?'Save changes':'Create format'}</button></div></form>`
  const form=editor.querySelector('form'),alert=editor.querySelector('.error')
  form.querySelector('.cancel').onclick=()=>editor.close()
  form.querySelector('.icons').onclick=e=>{
   const b=e.target.closest('button')
   if(!b)return
   chosen=b.dataset.icon
   for(const option of b.parentElement.children)option.setAttribute('aria-pressed',option===b)
  }
  form.onsubmit=e=>{
   e.preventDefault()
   try{
    const result=catalog.save(id,{name:form.elements.formatName.value,icon:chosen,episodic:form.elements.kind.value==='episodes'},+form.elements.position.value)
    complete(result)
   }catch(err){alert.textContent=err.message;form.elements.formatName.focus()}
  }
  const del=form.querySelector('.danger')
  if(del)del.onclick=()=>{
   editor.innerHTML=`<h2 id="editorTitle">Delete ${escape(f.name)}?</h2><p>This format is empty. Deleting it cannot be undone.</p><p class="error" role="alert"></p><div class="actions"><button class="cancel">Cancel</button><button class="danger">Delete format</button></div>`
   const cancel=editor.querySelector('.cancel')
   cancel.onclick=()=>editor.close()
   cancel.focus()
   editor.querySelector('.danger').onclick=()=>{
    try{catalog.remove(id);complete(id,true)}catch(err){editor.querySelector('.error').textContent=err.message}
   }
  }
  editor.showModal()
 }
 page.onclick=e=>{
  const b=e.target.closest('button')
  if(b)edit(b.dataset.edit)
 }
 page.oncancel=e=>{e.preventDefault();location.hash=current?formatHash:''}
 return {
  get open(){return page.open},
  show(id){
   if(editor.open)editor.close()
   current=id;render()
   if(!page.open)page.showModal()
   page.scrollTop=0
   page.querySelector('h1').focus({preventScroll:true})
  },
  close(){editor.close();page.close()}
 }
}
