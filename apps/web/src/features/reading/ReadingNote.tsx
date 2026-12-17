import { useState } from 'react';
import { useMutation,useQuery,useQueryClient } from '@tanstack/react-query';
import { ApiError,apiRequest } from '@/api/client';
import { useAuthSession } from '@/app/AuthSessionProvider';
import { Button } from '@/ui/Button';

type Note={revision:number;note:string;favorite:boolean};
export function ReadingNote({id}:{id:string}){
 const {authGeneration}=useAuthSession();const cache=useQueryClient();const key=['workspace','annotation',id,authGeneration];
 const [open,setOpen]=useState(false);const [draft,setDraft]=useState<{text:string;revision:number}|null>(null);
 const q=useQuery({queryKey:key,enabled:open,queryFn:async({signal})=>(await apiRequest<{annotation:Note|null}>(`/workspace/annotations/${id}`,{signal,authGeneration})).data.annotation});
 const save=useMutation({mutationFn:async()=>{const note=draft!.text;const favorite=q.data?.favorite??false;const {data}=await apiRequest<{revision:number}>(`/workspace/annotations/${id}`,{method:'PUT',body:{revision:draft!.revision,note,favorite},authGeneration});return {note,favorite,revision:data.revision}},onSuccess:data=>{cache.setQueryData(key,data);void cache.invalidateQueries({queryKey:['workspace','annotations',authGeneration]});setDraft(null)},onError:async error=>{if(error instanceof ApiError&&error.status===409){const fresh=await q.refetch();if(fresh.isSuccess)setDraft(prev=>prev&&({...prev,revision:fresh.data?.revision??0}))}}});
 return <section><Button variant="ghost" size="sm" aria-expanded={open} onClick={()=>setOpen(!open)}>阅读附注</Button>{open&&<div className="space-y-2">{q.isError?'附注读取失败':q.isPending?'正在读取…':<><textarea aria-label="阅读附注" maxLength={2000} disabled={save.isPending} className="min-h-24 w-full rounded-lg bg-[var(--color-inset)] p-3" value={draft?.text??q.data?.note??''} onChange={e=>setDraft({text:e.target.value,revision:draft?.revision??q.data?.revision??0})}/><Button size="sm" disabled={!draft||save.isPending} onClick={()=>save.mutate()}>{save.isPending?'保存中…':'保存附注'}</Button><p role="status" className="text-xs">{save.isError?save.error instanceof ApiError&&save.error.status===409?`其他页面已更新，服务器版本：${q.data?.note||'（空）'}。你的草稿仍在，可编辑后保存。`:'保存失败，草稿已保留。':save.isSuccess&&!draft?'已保存':''}</p></>}</div>}</section>
}
