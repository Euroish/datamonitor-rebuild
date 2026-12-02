import type { OpenTopicListResponseDto, OpenTopicResponseDto } from "@/api/contracts";

/**
 * Strictly typed demo fixtures conforming 100% to `OpenTopicResponseDto` (packages/contracts/src/open-topics.ts).
 * Only rendered with an explicit `演示数据` badge when `/api/v1/open/topics` is unavailable or has no published topics yet.
 */
export const DEMO_OPEN_TOPICS: Record<string, OpenTopicResponseDto> = {
  "local-llm-inference": {
    topic: {
      slug: "local-llm-inference",
      question: "最近 7 天，本地大模型推理引擎都在聊什么？",
      sampleSize: 318,
      window: {
        from: "2026-11-25T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
        bucket: "utc_day",
        timeBasis: "published_at_or_first_seen",
      },
      coverage: {
        model: "stored_sample",
        completeness: "unknown",
        authorizedSources: 4,
        activeSources: 4,
        blockedSources: 0,
        monitorPaused: false,
        lastSuccessAt: "2026-12-02T02:18:00.000Z",
        lastEvidenceAt: "2026-12-02T02:05:00.000Z",
        asOf: "2026-12-02T02:20:00.000Z",
      },
    },
    filters: { query: null, community: null },
    buckets: [
      { day: "2026-11-25", count: 31 },
      { day: "2026-11-26", count: 39 },
      { day: "2026-11-27", count: 44 },
      { day: "2026-11-28", count: 36 },
      { day: "2026-11-29", count: 52 },
      { day: "2026-11-30", count: 68 },
      { day: "2026-12-01", count: 48 },
    ],
    communities: [
      { community: "LocalLLaMA", count: 146 },
      { community: "MachineLearning", count: 74 },
      { community: "vllm", count: 58 },
      { community: "ollama", count: 40 },
    ],
    communitiesTruncated: false,
    evidence: [
      {
        id: "31000000-0000-4000-8000-000000000001",
        title: "vLLM 0.7 与 SGLang 在 32k 长上下文下的首字延迟实测对比",
        excerpt:
          "在单张 H100 上跑 32k 上下文批量请求，SGLang 开启 RadixAttention 后缓存命中率更高，首字延迟平均降低约 24%。",
        url: "https://www.reddit.com/r/LocalLLaMA/",
        platform: "reddit",
        community: "LocalLLaMA",
        eventAt: "2026-11-30T15:40:00.000Z",
      },
      {
        id: "31000000-0000-4000-8000-000000000002",
        title: "生产环境用 FP8 KV Cache 省了近一半显存，但需要注意什么坑？",
        excerpt:
          "多位一线运维分享了 FP8 KV Cache 在代码补全和 JSON 结构化输出里的精度表现，建议先跑回归集再切全量。",
        url: "https://www.reddit.com/r/LocalLLaMA/",
        platform: "reddit",
        community: "LocalLLaMA",
        eventAt: "2026-11-30T11:12:00.000Z",
      },
      {
        id: "31000000-0000-4000-8000-000000000003",
        title: "TensorRT-LLM 编译镜像体积与冷启动耗时优化笔记",
        excerpt:
          "相比直接起 vLLM 容器，TensorRT-LLM 峰值吞吐仍有优势，但每次换模型都要重新编译引擎，团队更在意运维成本。",
        url: "https://www.reddit.com/r/MachineLearning/",
        platform: "reddit",
        community: "MachineLearning",
        eventAt: "2026-11-29T18:25:00.000Z",
      },
      {
        id: "31000000-0000-4000-8000-000000000004",
        title: "vLLM 多机多卡 Prefill / Decode 分离部署的真实收益",
        excerpt:
          "把长输入预填充和短生成拆到不同节点后，高峰期排队抖动明显变小，但小规模流量下反而增加网络开销。",
        url: "https://www.reddit.com/r/vllm/",
        platform: "reddit",
        community: "vllm",
        eventAt: "2026-12-01T09:18:00.000Z",
      },
      {
        id: "31000000-0000-4000-8000-000000000005",
        title: "Mac Studio 128GB 跑本地 70B 量化模型：llama.cpp vs Ollama 体验",
        excerpt:
          "Ollama 上手最省事，不过想细调上下文窗口和显存分配时，很多人最后还是切回了 llama-server 命令行。",
        url: "https://www.reddit.com/r/ollama/",
        platform: "reddit",
        community: "ollama",
        eventAt: "2026-11-27T14:05:00.000Z",
      },
      {
        id: "31000000-0000-4000-8000-000000000006",
        title: "为什么中小团队开始用 14B 蒸馏模型替代云端 API 做内部检索？",
        excerpt:
          "帖子讨论了固定月成本、内网合规以及响应稳定度，评论区普遍认为 14B 加好用的重排器已经够日常业务。",
        url: "https://www.reddit.com/r/LocalLLaMA/",
        platform: "reddit",
        community: "LocalLLaMA",
        eventAt: "2026-11-26T20:42:00.000Z",
      },
    ],
    nextCursor: null,
  },
  "ai-coding-agents": {
    topic: {
      slug: "ai-coding-agents",
      question: "最近 7 天，开发者对 AI 编程助手最关心哪些问题？",
      sampleSize: 244,
      window: {
        from: "2026-11-25T00:00:00.000Z",
        to: "2026-12-02T00:00:00.000Z",
        bucket: "utc_day",
        timeBasis: "published_at_or_first_seen",
      },
      coverage: {
        model: "stored_sample",
        completeness: "unknown",
        authorizedSources: 3,
        activeSources: 3,
        blockedSources: 0,
        monitorPaused: false,
        lastSuccessAt: "2026-12-02T01:50:00.000Z",
        lastEvidenceAt: "2026-12-02T01:32:00.000Z",
        asOf: "2026-12-02T02:20:00.000Z",
      },
    },
    filters: { query: null, community: null },
    buckets: [
      { day: "2026-11-25", count: 24 },
      { day: "2026-11-26", count: 29 },
      { day: "2026-11-27", count: 38 },
      { day: "2026-11-28", count: 33 },
      { day: "2026-11-29", count: 41 },
      { day: "2026-11-30", count: 45 },
      { day: "2026-12-01", count: 34 },
    ],
    communities: [
      { community: "ExperiencedDevs", count: 96 },
      { community: "Programming", count: 84 },
      { community: "cursor", count: 64 },
    ],
    communitiesTruncated: false,
    evidence: [
      {
        id: "32000000-0000-4000-8000-000000000001",
        title: "团队引入 AI 写单测后，代码评审的时间反而变长了吗？",
        excerpt:
          "不少资深工程师反馈生成代码很快，但读懂冗长的边界测试更费精力，大家开始要求先写清接口契约再生成。",
        url: "https://www.reddit.com/r/ExperiencedDevs/",
        platform: "reddit",
        community: "ExperiencedDevs",
        eventAt: "2026-11-30T16:15:00.000Z",
      },
      {
        id: "32000000-0000-4000-8000-000000000002",
        title: "把上下文精简到只给相关文件和报错，Agent 成功率提高了一倍",
        excerpt:
          "实测把整个仓库塞进上下文反而容易改歪，配合代码大纲和聚焦 diff 后，修 Bug 的一次通过率更稳。",
        url: "https://www.reddit.com/r/cursor/",
        platform: "reddit",
        community: "cursor",
        eventAt: "2026-11-29T10:08:00.000Z",
      },
      {
        id: "32000000-0000-4000-8000-000000000003",
        title: "大型旧项目重构时，怎么防止 AI 顺手删掉隐藏的业务兼容逻辑？",
        excerpt:
          "讨论集中在集成测试护栏、拆分小步提交和显式写清「禁止改动清单」三条实用做法。",
        url: "https://www.reddit.com/r/Programming/",
        platform: "reddit",
        community: "Programming",
        eventAt: "2026-12-01T13:50:00.000Z",
      },
    ],
    nextCursor: null,
  },
};

export const DEMO_OPEN_TOPIC_LIST: OpenTopicListResponseDto = {
  topics: Object.values(DEMO_OPEN_TOPICS).map((item) => item.topic),
  nextAfter: null,
};

export function filterDemoOpenTopic(
  base: OpenTopicResponseDto,
  filters: { day: string | null; community: string | null; query: string },
): OpenTopicResponseDto {
  const q = filters.query.trim().toLowerCase();
  const filteredEvidence = base.evidence.filter((post) => {
    if (filters.day && !post.eventAt.startsWith(filters.day)) return false;
    if (filters.community && post.community !== filters.community) return false;
    if (q && !(post.title ?? "").toLowerCase().includes(q)) return false;
    return true;
  });

  return {
    ...base,
    filters: {
      query: filters.query.trim() || null,
      community: filters.community,
    },
    evidence: filteredEvidence,
  };
}
