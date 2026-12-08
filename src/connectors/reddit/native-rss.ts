import { createHash } from 'node:crypto';
import { stableUuidFromString } from '../../shared/ids/stable-id';
import { fail } from '../../shared/errors';
import { feedXml } from '../web/feed-xml';
import { read, type ReadPage } from '../web/http';
import { type CollectedContent, type ContentProvider, ContentProviderError } from '../shared/content-provider.interface';

// A separate discovery source. Never routes through an Actor or requests comments.
export function redditNativeRss(enabled:boolean,readFeed:ReadPage=read):ContentProvider {
  return {
    capability:{provider:'reddit_rss',platform:'reddit',enabled,contentKinds:['post'],targetTypes:['community'],keywordSearch:'none',metrics:[],observationModel:'snapshot',automaticRequestReplay:true,requestResourceUpperBound:100,limitations:['Native top/day listing, partial coverage. Engagement unavailable.']},
    executionMeta:{executionFamily:'feed',credentialVendor:null,capacityGroup:null,supportsRunReconcile:false,deferDatasetRead:false,budgetedSocial:false,timeWindowFilterMode:'post_filter'},
    normalizeTarget(target,kind){
      if(kind!=='post'||target.type!=='community'||!/^[a-z0-9_]{2,21}$/i.test(target.community)||Object.keys(target).some(k=>k!=='type'&&k!=='community'))fail(422,'Reddit RSS requires a plain community post target');
      return {type:'community',community:target.community.toLowerCase()};
    },
    async collectPage(req){
      if(!enabled)fail(422,'Reddit RSS network access is disabled');
      const target=this.normalizeTarget(req.source.target,req.source.contentKind);
      if(target.type!=='community'||req.includeComments)fail(422,'Reddit RSS reads post listings only');
      const limit=Math.min(100,req.limit),url=new URL(`https://www.reddit.com/r/${target.community}/top/.rss`);
      url.search=new URLSearchParams({t:'day',limit:String(limit)}).toString();
      const xml=feedXml(),reply=await readFeed(url,req.signal,{},10000,{onText:xml.write,maxBytes:1024*1024,allowRedirect:next=>next.origin===url.origin});
      if(reply.body)xml.write(reply.body);xml.end();
      const fetchedAt=new Date().toISOString(),items:CollectedContent[]=[],seen=new Set<string>();
      let valid=0,outside=0;
      for(const entry of xml.items){
        const link=entry.link&&URL.parse(entry.link),match=link&&/^\/r\/([a-z0-9_]+)\/comments\/([a-z0-9]+)(?:\/|$)/i.exec(link.pathname);
        if(!link||link.origin!==url.origin||!match||match[1].toLowerCase()!==target.community||!entry.title)continue;
        const externalId='t3_'+match[2].toLowerCase(),time=Date.parse(entry.published??entry.pubDate??'');
        if(!Number.isFinite(time)||(entry.guid?.startsWith('t3_')&&entry.guid!==externalId))continue;
        valid++;
        if(time<Date.parse(req.from)||time>=Date.parse(req.to)){outside++;continue;}
        if(items.length>=limit||seen.has(externalId))continue;seen.add(externalId);
        const publishedAt=new Date(time).toISOString(),permalink=link.origin+link.pathname;
        items.push({id:stableUuidFromString(`reddit:content:${externalId}`),platform:'reddit',kind:'post',externalId,title:entry.title,text:null,url:permalink,language:null,publishedAt,fetchedAt,availability:'available',author:null,references:[],media:[],platformDetails:{platform:'reddit',community:target.community,flair:null,nsfw:null},observation:{provider:'reddit_rss',sourceId:req.source.id,sourceObservedAt:null,fetchedAt,timeBasis:'provider_snapshot',maturity:'unknown',metrics:{},evidenceKey:createHash('sha256').update(JSON.stringify([externalId,entry.title,publishedAt,permalink])).digest('hex')}});
      }
      if(xml.count&&!valid)throw new ContentProviderError('Native Reddit listing has no valid post identity and publication time',false);
      return {items,nextCheckpoint:null,exhausted:xml.count<limit,coverage:'partial',warning:xml.count>=limit?'Native top/day listing limit reached':null,diagnostics:{rawScanned:xml.count,parsedValid:valid,inWindowMatched:valid-outside,filteredOutOfWindow:outside,timeWindowMode:'post_filter'}};
    },
  };
}
