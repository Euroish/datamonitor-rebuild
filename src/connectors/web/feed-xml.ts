import sax from 'sax';
import { FeedFormatError } from '../shared/content-provider.interface';

type Attrs = { $: Record<string,string> };
const entryLimit = 2 * 1024 * 1024;
const bodyLimit = 512 * 1024;
const leadLimit = 32 * 1024;
type XmlItem = {
  shortened?: boolean;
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
  const bad=(message:string):never=>{ throw new FeedFormatError(message,false); };
  parser.onerror=()=>bad('Expected a valid RSS or Atom feed');
  parser.onopentag=node=>{
    const name=node.name.toLowerCase().replace(/^atom:/,''), parent=path.at(-1);
    path.push(name);
    if(path.length===1){root=name;if(!['rss','feed','rdf:rdf'].includes(root))bad('Expected a valid RSS or Atom feed');}
    if(path.length>128)bad('Feed XML nesting exceeds limit');
    if(!entryDepth && ((name==='entry' && parent==='feed') || (name==='item' && (parent==='channel'||parent==='rdf:rdf')))){
      entryDepth=path.length;start=parser.startTagPosition;count++;
      if(count<=1000)item={mediaContent:[],mediaThumbnail:[]};
    } else if(item){
      const attrs=node.attributes as Record<string,string>;
      const direct=path.length===entryDepth+1;
      if(field && !direct && ['p','br','div','li','section','h2','h3'].includes(name))value+=' ';
      if(field && name==='img' && (attrs['data-src']||attrs.src))
        item.mediaThumbnail.push({$:{...attrs,url:attrs['data-src']||attrs.src}});
      if(name==='media:thumbnail')item.mediaThumbnail.push({$:attrs});
      if(name==='media:content')item.mediaContent.push({$:attrs});
      if(direct && name==='enclosure')item.enclosure=attrs;
      if(direct && name==='link' && attrs.href && attrs.rel==='enclosure' && attrs.type?.startsWith('image/'))
        item.enclosure={...attrs,url:attrs.href};
      if(direct && name==='link' && attrs.href && (!attrs.rel||attrs.rel==='alternate') && (!attrs.type||attrs.type.includes('html')))item.link=attrs.href;
      if(name==='name' && parent==='author' && field==='author'){value='';return;}
      if((direct && (Object.hasOwn(fields,name)||name==='link')) || (name==='media:description' && !field && !item.summary)){
        field=name==='name'?'author':name;fieldDepth=path.length;value='';
      }
    }
  };
  parser.ontext=parser.oncdata=t=>{
    if (!field || !item) return;
    if (['content','content:encoded','description','summary','media:description'].includes(field) &&
        (item.shortened || value.length + t.length > bodyLimit)) {
      // Preserve the lead and keep parsing metadata and following entries.
      item.shortened = true;
      if (value.length < leadLimit) value += t.slice(0,leadLimit-value.length);
      value = value.slice(0,leadLimit).replace(/[\uD800-\uDBFF]$/, '');
    } else value += t;
  };
  parser.onclosetag=()=>{
    if(item && field==='author' && path.at(-1)==='name' && path.length===fieldDepth+1){
      item.creator=value.trim();field='';fieldDepth=0;value='';
    }
    if(item && path.length===fieldDepth){const v=value.trim();if(v){if(field==='link')item.link=v;else item[fields[field]]=v;}field='';fieldDepth=0;value='';}
    if(entryDepth===path.length){if(parser.position-start>entryLimit)bad('Feed entry exceeds size limit');if(item)items.push(item);item=undefined;entryDepth=0;}
    path.pop();
  };
  return {items,get truncated(){return count>items.length;},get count(){return count;},write(chunk:string){
    for(let i=0;i<chunk.length;i+=8192){parser.write(chunk.slice(i,i+8192));if(entryDepth && parser.position-start>entryLimit)bad('Feed entry exceeds size limit');}
  },end(){parser.close();if(!root)bad('Expected a valid RSS or Atom feed');}};
}
