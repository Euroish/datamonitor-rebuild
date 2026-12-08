import sax from 'sax';
import { ContentProviderError } from '../shared/content-provider.interface';

type Attrs = { $: Record<string,string> };
type XmlItem = {
  title?:string; link?:string; guid?:string; creator?:string; content?:string; contentEncoded?:string;
  summary?:string; published?:string; updated?:string; pubDate?:string; dcDate?:string;
  mediaThumbnail:Attrs[]; mediaContent:Attrs[]; enclosure?:Record<string,string>;
};
const fields:Record<string,keyof Pick<XmlItem,'title'|'guid'|'creator'|'content'|'contentEncoded'|'summary'|'published'|'updated'|'pubDate'|'dcDate'>> = {
  title:'title',guid:'guid',id:'guid',author:'creator','dc:creator':'creator',content:'content','content:encoded':'contentEncoded',summary:'summary',description:'summary','media:description':'summary',published:'published',updated:'updated',pubdate:'pubDate','dc:date':'dcDate',
};

/** Consume decoded chunks. Retain only entry fields, never a document tree. */
export function feedXml() {
  const parser=sax.parser(true);
  const items:XmlItem[]=[];
  const path:string[]=[];
  let entryDepth=0, start=0, count=0, root='', value='', field='', fieldDepth=0;
  let item:XmlItem | undefined;
  const bad=(message:string):never=>{ throw new ContentProviderError(message,false); };
  parser.onerror=()=>bad('Expected a valid RSS or Atom feed');
  parser.onopentag=node=>{
    const name=node.name.toLowerCase(), parent=path.at(-1);
    path.push(name);
    if(path.length===1){root=name;if(!['rss','feed','rdf:rdf'].includes(root))bad('Expected a valid RSS or Atom feed');}
    if(path.length>128)bad('Feed XML nesting exceeds limit');
    if(!entryDepth && ((name==='entry' && parent==='feed') || (name==='item' && (parent==='channel'||parent==='rdf:rdf')))){
      entryDepth=path.length;start=parser.startTagPosition;count++;
      if(count<=1000)item={mediaContent:[],mediaThumbnail:[]};
    } else if(item){
      const attrs=node.attributes as Record<string,string>;
      const direct=path.length===entryDepth+1;
      if(name==='media:thumbnail')item.mediaThumbnail.push({$:attrs});
      if(name==='media:content')item.mediaContent.push({$:attrs});
      if(direct && name==='enclosure')item.enclosure=attrs;
      if(direct && name==='link' && attrs.href && (!attrs.rel||attrs.rel==='alternate'))item.link=attrs.href;
      if((direct && (Object.hasOwn(fields,name)||name==='link')) || (name==='name' && parent==='author') || name==='media:description'){
        field=name==='name'?'author':name;fieldDepth=path.length;value='';
      }
    }
  };
  parser.ontext=parser.oncdata=t=>{if(field)value+=t;};
  parser.onclosetag=()=>{
    if(item && path.length===fieldDepth){const v=value.trim();if(v){if(field==='link')item.link=v;else item[fields[field]]=v;}field='';fieldDepth=0;value='';}
    if(entryDepth===path.length){if(parser.position-start>1024*1024)bad('Feed entry exceeds size limit');if(item)items.push(item);item=undefined;entryDepth=0;}
    path.pop();
  };
  return {items,get truncated(){return count>items.length;},get count(){return count;},write(chunk:string){
    for(let i=0;i<chunk.length;i+=8192){parser.write(chunk.slice(i,i+8192));if(entryDepth && parser.position-start>1024*1024)bad('Feed entry exceeds size limit');}
  },end(){parser.close();if(!root)bad('Expected a valid RSS or Atom feed');}};
}
