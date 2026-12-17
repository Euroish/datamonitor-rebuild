import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ApiError, apiRequest, getAuthGeneration } from "@/api/client";
import { useAuthSession } from "@/app/AuthSessionProvider";

interface Annotation { favorite: boolean; note: string; revision: number }
interface SavedAnnotation extends Annotation {
  content_id: string; title: string | null; body_text: string | null; external_id: string;
}

export function savedAnnotationsOptions(authGeneration: number, enabled: boolean) {
  return {
    queryKey: ["workspace", "annotations", authGeneration], enabled,
    queryFn: async ({ signal }: { signal: AbortSignal }) =>
      (await apiRequest<{ annotations: SavedAnnotation[] }>("/workspace/annotations", { signal, authGeneration })).data.annotations,
    retry: false,
  };
}

/** Workspace owns favorites. Read the current revision and preserve notes on every write. */
export function useFavorite(contentId: string | null, initialFavorite = false) {
  const { authGeneration, isAuthenticated, openAuthPrompt } = useAuthSession();
  const client = useQueryClient();
  const key = ["workspace", "annotation", contentId, authGeneration];
  const mutationKey = ["workspace", "favorite", contentId, authGeneration];
  const read = async (signal?: AbortSignal) =>
    (await apiRequest<{ annotation: Annotation | null }>(`/workspace/annotations/${contentId}`, { signal, authGeneration })).data.annotation;
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => read(signal),
    enabled: Boolean(contentId) && isAuthenticated, retry: false });
  const mutation = useMutation({
    mutationKey,
    mutationFn: async (target?: boolean) => {
      const current = await read() ?? { favorite: false, note: "", revision: 0 };
      const favorite = target ?? !current.favorite;
      const response = await apiRequest<{ revision: number }>(`/workspace/annotations/${contentId}`, {
        method: "PUT", body: { ...current, favorite }, authGeneration,
      });
      return { ...current, favorite, revision: response.data.revision };
    },
    onSuccess: annotation => {
      if (getAuthGeneration() !== authGeneration) return;
      client.setQueryData(key, annotation);
      void client.invalidateQueries({ queryKey: ["workspace", "annotations"] });
      void client.invalidateQueries({ queryKey: ["feed"] });
      toast.success(annotation.favorite ? "已加入稍后读" : "已取消稍后读", {
        action: { label: "撤销", onClick: () => write(!annotation.favorite) },
      });
    },
    onError: error => {
      if (getAuthGeneration() !== authGeneration) return;
      void query.refetch();
      toast.error(error instanceof ApiError && error.status === 409
        ? "收藏或笔记已在其他页面修改，请确认后重试。" : "收藏保存失败，请重试。");
    },
  });
  const pending = useIsMutating({ mutationKey }) > 0;
  function write(target?: boolean) {
    if (getAuthGeneration() !== authGeneration) return;
    if (!isAuthenticated) { openAuthPrompt("登录后可保存稍后读"); return; }
    if (!contentId || client.isMutating({ mutationKey })) return;
    mutation.mutate(target);
  }
  return { favorite: isAuthenticated && (query.data?.favorite ?? initialFavorite), pending, toggle: () => write() };
}
