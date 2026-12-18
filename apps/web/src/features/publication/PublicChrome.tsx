import { ArrowRight } from 'lucide-react';
import { Button } from '../../ui/Button';
import { OpenfieldMark } from '../../ui/OpenfieldMark';

function Brand(){return <a href="/" className="inline-flex items-center gap-2 text-[19px] font-semibold tracking-[-.05em]" aria-label="Openfield 首页"><OpenfieldMark/>Openfield</a>}
export function PublicHeader({account='账户'}:{account?:string}){return <header className="of-header"><div className="of-wrap"><Brand/><nav aria-label="导航"><a href="/read">发现</a><a href="/topics">社区</a><a href="/explore">研究</a><a href="/guides/community-research">研究指南</a><Button variant="outline" size="sm" render={<a href="/account"/>}>{account}</Button></nav></div></header>}
export function PublicFooter(){return <footer className="of-footer of-wrap"><Brand/><nav aria-label="更多"><a href="/guides/community-research">研究指南</a><a href="/methodology">研究方法</a><a href="/docs">产品文档</a><a href="/read?mode=foryou">进入阅读 <ArrowRight size={14}/></a></nav></footer>}
