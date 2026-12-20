import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, Platform } from "./common";

export const QueryExpression = Type.Recursive(Self => Type.Union([
  Type.Object({ op: Type.Union([Type.Literal("term"), Type.Literal("phrase")]), value: Type.String({ minLength: 1, maxLength: 200 }), fields: Type.Optional(Type.Array(Type.Union([Type.Literal("title"), Type.Literal("body")]), { minItems: 1, maxItems: 2 })) }),
  Type.Object({ op: Type.Union([Type.Literal("and"), Type.Literal("or")]), args: Type.Array(Self, { minItems: 1, maxItems: 64 }) }),
  Type.Object({ op: Type.Literal("not"), arg: Self }),
]), { $id: "AnalyticsQueryExpression" });
export type QueryExpression = Static<typeof QueryExpression>;
const Strings = Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 100 });
const Ids = Type.Array(Id, { maxItems: 200 });
export const ResearchId = Type.String({ pattern: "^[a-f0-9]{64}$" });
export const Scope = Type.Object({
  universe: Type.Union([Type.Literal("authorized"), Type.Literal("baseline30")]),
  monitorIds: Type.Optional(Ids), projectId: Type.Optional(Id), sourceIds: Type.Optional(Ids), batchIds: Type.Optional(Ids),
  researchId: Type.Optional(ResearchId),
  communities: Type.Optional(Strings), platforms: Type.Optional(Type.Array(Platform, { maxItems: 4 })),
  query: Type.Optional(QueryExpression),
  authors: Type.Optional(Type.Array(Type.Object({ platform: Platform, id: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })), handle: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })) }), { maxItems: 100 })),
  window: Type.Union([
    Type.Object({ preset: Type.Union([Type.Literal("7d"), Type.Literal("30d"), Type.Literal("90d")]) }),
    Type.Object({ from: DateTime, to: DateTime }),
  ]),
  timeBasis: Type.Union([Type.Literal("published"), Type.Literal("collected"), Type.Literal("published_at_or_first_seen")]),
  filters: Type.Optional(Type.Object({
    kinds: Type.Optional(Type.Array(Type.Union([Type.Literal("post"), Type.Literal("comment"), Type.Literal("article")]), { maxItems: 3 })),
    languages: Type.Optional(Strings), domains: Type.Optional(Strings),
    minScore: Type.Optional(Type.Number()), minLikes: Type.Optional(Type.Number({ minimum: 0 })), minNativeComments: Type.Optional(Type.Number({ minimum: 0 })),
    metricMissing: Type.Optional(Type.Union([Type.Literal("exclude"), Type.Literal("include")])),
    sentiment: Type.Optional(Strings), intents: Type.Optional(Strings), classificationVersion: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })),
    excludeContentIds: Type.Optional(Ids),
    excludeThreadRoots: Type.Optional(Strings),
    excludeAuthors: Type.Optional(Strings),
    propagationMode: Type.Optional(Type.Union([
      Type.Literal("all"),
      Type.Literal("original_and_quotes"),
      Type.Literal("independent_only"),
    ])),
  })),
});
export type Scope = Static<typeof Scope>;
export const AnalyticsQuery = Type.Object({
  scope: Scope,
  dimensions: Type.Optional(Type.Array(Type.Union([Type.Literal("platform"), Type.Literal("community"), Type.Literal("kind"), Type.Literal("language"), Type.Literal("author"), Type.Literal("domain")]), { maxItems: 6, uniqueItems: true })),
  metrics: Type.Optional(Type.Array(Type.Literal("count"), { maxItems: 1 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  execution: Type.Optional(Type.Union([Type.Literal("auto"), Type.Literal("instant"), Type.Literal("async")])),
  includeTimeline: Type.Optional(Type.Boolean()),
  includeUniverseDenominator: Type.Optional(Type.Boolean()),
});
