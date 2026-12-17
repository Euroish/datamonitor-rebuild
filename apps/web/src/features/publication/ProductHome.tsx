import { useEffect, useState } from "react";
import { ArrowRight, Search } from "lucide-react";
import type { ContentListResponse, ContentRecordDto } from "../../api/contracts";
import { DAY, communityName, type Range } from "../reading/community";

const stamp = (iso: string) => iso.slice(0, 16).replace("T", " ");
const dateOf = (item: ContentRecordDto) => item.publishedAt ?? item.firstFetchedAt;

function communityHref(name: string, range: Range) {
  const end = Date.parse(range.to);
  const days = (end - Date.parse(range.from)) / DAY;
  const query = new URLSearchParams({ at: String(end) });
  if (days === 1) query.set("from", range.from);
  else query.set("days", String(days));
  return "/communities/" + encodeURIComponent(name) + "?" + query;
}

function HomeColumn({ posts, range }: { posts: boolean; range: Range }) {
  const [items, setItems] = useState<ContentRecordDto[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
    async function read(params: Record<string, string>) {
      const query = new URLSearchParams({
        platform: posts ? "reddit" : "web", kind: posts ? "post" : "article",
        availableOnly: "true", timeBasis: "published_at_or_first_seen", ...params,
      });
      const response = await fetch("/api/v1/content?" + query, { credentials: "omit", cache: "no-store", signal });
      if (!response.ok) throw Error(response.statusText);
      const data: ContentListResponse = await response.json();
      return data.items;
    }
    read({ ...range, limit: posts ? "12" : "8" })
      .then(rows => rows.length ? rows : read({ to: range.from, limit: "1" }))
      .then(setItems)
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [posts, range, attempt]);

  const recent = items?.filter(i => Date.parse(dateOf(i)) >= Date.parse(range.from)) ?? [];
  // Give the lead to a story with a readable excerpt, ahead of bare release tags.
  const lead = posts ? recent[0] : recent.find(item => (item.text?.trim().length ?? 0) >= 100) ?? recent[0];
  const stories = lead ? [lead, ...recent.filter(item => item !== lead)] : [];
  const latest = items?.[0];
  const counts = new Map<string, number>();
  for (const { platformDetails: p } of recent) {
    if (p.platform === "reddit") {
      const name = p.community.replace(/^r\//i, "");
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  const fetched = recent.map(i => i.lastFetchedAt).sort().at(-1);
  return (
    <section className="edition-column">
      <header>
        <h2>{posts ? "社区讨论" : "公开报道"}</h2>
        {fetched && <small>本组最近收录 {stamp(fetched)} UTC</small>}
      </header>
      {failed ? (
        <button className="underline" onClick={() => { setFailed(false); retry(n => n + 1); }}>读取超时或失败 · 重试</button>
      ) : !items ? <p role="status">正在读取{posts ? "讨论" : "报道"}…</p>
        : !latest ? <p>截至所选时间，暂无公开{posts ? "讨论" : "报道"}。</p>
        : !lead ? (
          <p>这段时间暂无{posts ? "新帖" : "报道"}。最近有内容的日期是 {dateOf(latest).slice(0, 10)}。{" "}
            <a className="underline" href={"/?date=" + dateOf(latest).slice(0, 10)}>回看当天 →</a>
          </p>
        ) : (
          <>
            {posts && <div className="edition-chart">
              <p>最近 {recent.length} 帖的社区分布</p>
              {[...counts].sort((a,b) => b[1] - a[1]).slice(0, 4).map(([name, n]) => (
                <a key={name} href={communityHref(name, range)}>
                  <span>r/{name}</span>
                  <span aria-hidden="true"><i style={{width: (100 * n / recent.length) + "%"}} /></span>
                  <b>{n} 帖</b>
                </a>
              ))}
            </div>}
            {stories.slice(0, 5).map((item, index) => {
              const p = item.platformDetails;
              const source = p.platform === "reddit" ? "r/" + p.community.replace(/^r\//i, "")
                : p.platform === "web" ? p.publisher : null;
              return (
                <article key={item.id} className={!posts && index === 0 ? "edition-lead" : ""}>
                  <small>{source && source + " · "}{stamp(dateOf(item))} {item.publishedAt ? "发布" : "首次收录"}</small>
                  <h3><a href={"/read?item=" + item.id}>{item.title || item.text?.slice(0, 90) || "阅读原文"}</a></h3>
                  {!posts && index === 0 && item.text && <p className="line-clamp-4">{item.textState === "summary" ? "摘要" : "摘录"} · {item.text.slice(0, 300)}</p>}
                </article>
              );
            })}
          </>
        )}
    </section>
  );
}

export function ProductHome() {
  const [range, setRange] = useState<Range>();
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const date = params.get("date");
    const days = Number(params.get("days"));
    const start = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(date) : NaN;
    const now = Date.now();
    const archive = start <= now;
    setRange({
      from: new Date(archive ? start : now - ([30, 90].includes(days) ? days : 7) * DAY).toISOString(),
      to: new Date(archive ? start + DAY : now).toISOString(),
    });
  }, []);
  const days = range && (Date.parse(range.to) - Date.parse(range.from)) / DAY;
  return (
    <main id="main" className="of-wrap edition">
      <div className="edition-tools">
        <h1>{days === 1 ? "历史回看" : "近期发现"}</h1>
        <form role="search" onSubmit={e => {
          e.preventDefault();
          const input = String(new FormData(e.currentTarget).get("q")).trim();
          const name = communityName(input);
          location.assign(name && range ? communityHref(name, range) : "/topics?q=" + encodeURIComponent(input));
        }}>
          <Search size={17} />
          <input required name="q" aria-label="社区名称或链接" placeholder="社区名、r/名称或 Reddit 链接" maxLength={200} />
          <button disabled={!range}>打开 <ArrowRight size={15}/></button>
        </form>
      </div>
      <div className="edition-range">
        <nav aria-label="浏览范围">{[7,30,90].map(n =>
          <a key={n} aria-current={days === n ? "page" : undefined} href={"/?days=" + n}>近 {n} 天</a>)}</nav>
        <small>公开可读 · {range && (days === 1 ? range.from.slice(0,10) : stamp(range.from) + " — " + stamp(range.to))} UTC</small>
      </div>
      <div className="edition-grid">
        {range ? <><HomeColumn posts={false} range={range}/><HomeColumn posts range={range}/></> : <p role="status">正在读取公开内容…</p>}
      </div>
    </main>
  );
}
