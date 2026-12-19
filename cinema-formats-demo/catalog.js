'use strict'
// Pure format operations. Array order is the display order. Titles reference immutable IDs.
class FormatCatalog {
  static icons = ['Film','Screen','Comedy','Layers','Globe','Camera','Clapper','Play','Star','Music','Book','Ticket']
  static sample() {
    const formats = [
      ['movies','Movies','Film',false,['The Last Ferry','A Quiet Meridian','Night Train South']],
      ['web-series','Web Series','Screen',true,['Signal House','The Narrow Road']],
      ['sitcoms','Sitcoms','Comedy',true,['Upstairs at Seven']],
      ['miniseries','Miniseries','Layers',true,['Three Days in June']],
      ['documentaries','Documentaries','Globe',false,['Beyond the Mangroves','The Salt Harvest']],
      ['documentary-series','Documentary Series','Camera',true,['Living Coastlines']]
    ]
    return {
      formats:formats.map(([id,name,icon,episodic])=>({id,name,icon,episodic})),
      titles:formats.flatMap(([formatId,,,,names])=>names.map((name,i)=>({id:formatId+'-'+i,formatId,name})))
    }
  }
  constructor(data=FormatCatalog.sample()) {
    this.data=structuredClone(data)
  }
  find(id){return this.data.formats.find(f=>f.id===id)}
  library(id){return this.data.titles.filter(t=>t.formatId===id)}
  save(id,{name,icon,episodic},position){
    const list=this.data.formats
    const previous=this.find(id)
    if(id!=null&&!previous)throw Error('Format unavailable.')
    name=name.trim().replace(/\s+/gu,' ')
    const key=s=>s.normalize('NFKC').toLowerCase()
    if(!name||name.length>48)throw Error('Enter a name of 1 to 48 characters.')
    if(list.some(f=>f.id!==id&&key(f.name)===key(name)))throw Error('That format already exists. Choose another name.')
    if(!FormatCatalog.icons.includes(icon)||typeof episodic!=='boolean')throw Error('Choose an icon and content type.')
    if(previous&&previous.episodic!==episodic&&this.library(id).length)throw Error('Content type is locked while this format contains titles.')
    const index=position??(previous?list.indexOf(previous):list.length)
    if(!Number.isInteger(index)||index<0||index>list.length-(previous?1:0))throw Error('Invalid display position.')
    const format={id:previous?.id??crypto.randomUUID(),name,icon,episodic}
    if(previous)list.splice(list.indexOf(previous),1)
    list.splice(index,0,format)
    return format.id
  }
  remove(id){
    if(!this.find(id))throw Error('Format unavailable.')
    if(this.library(id).length)throw Error('This format contains titles and cannot be deleted.')
    this.data.formats=this.data.formats.filter(f=>f.id!==id)
  }
}
