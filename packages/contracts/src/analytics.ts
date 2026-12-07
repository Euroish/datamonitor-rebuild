import { Type, type Static } from "@sinclair/typebox";
import { Scope } from "./analytics-scope";
import { Id } from "./common";
const Bucket = Type.Union([Type.Literal("6h"), Type.Literal("1d")]);
const Names = Type.Array(Type.String({ minLength: 1, maxLength: 120 }), { maxItems: 20 });
const Metrics = Type.Optional(Type.Array(Type.Literal("count"), { maxItems: 1 }));
const Dimension = Type.Union([Type.Literal("platform"), Type.Literal("community"), Type.Literal("kind"), Type.Literal("language"), Type.Literal("author"), Type.Literal("domain"), Type.Literal("intent")]);
const Method = (value: string) => Type.Optional(Type.Literal(value));
export const AnalyticsModule = Type.Union([
  Type.Object({ id: Type.Literal("trends"), parameters: Type.Object({ bucket: Type.Optional(Bucket), metrics: Metrics,
    baseline: Type.Optional(Type.Union([Type.Literal("previous_window"), Type.Literal("none")])), anomalySensitivity: Type.Optional(Type.Number({ minimum: 1, maximum: 10 })) }) }),
  Type.Object({ id: Type.Literal("facets"), parameters: Type.Object({ dimensions: Type.Array(Dimension, { minItems: 1, maxItems: 7, uniqueItems: true }), metrics: Metrics,
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })), after: Type.Optional(Type.String({ maxLength: 2000 })) }) }),
  Type.Object({ id: Type.Literal("topics"), parameters: Type.Object({ numTopics: Type.Optional(Type.Integer({ minimum: 2, maximum: 12 })),
    maxVocab: Type.Optional(Type.Integer({ minimum: 50, maximum: 1500 })), phraseLength: Type.Optional(Type.Integer({ minimum: 1, maximum: 3 })), method: Method("sparse_nmf") }) }),
  Type.Object({ id: Type.Literal("sentiment"), parameters: Type.Object({ bucket: Type.Optional(Bucket), languages: Type.Optional(Names), stanceTargets: Type.Optional(Names), method: Method("lexicon_rules") }) }),
  Type.Object({ id: Type.Literal("pain_points"), parameters: Type.Object({ intents: Type.Optional(Names), minClusterSize: Type.Optional(Type.Integer({ minimum: 1, maximum: 1000 })), groupByCommunity: Type.Optional(Type.Boolean()), method: Method("statistical") }) }),
  Type.Object({ id: Type.Literal("comparison"), parameters: Type.Object({ groups: Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 100 }), label: Type.String({ minLength: 1, maxLength: 120 }),
    communities: Type.Optional(Names), aliases: Type.Optional(Names) }), { minItems: 2, maxItems: 20 }),
    attributes: Type.Optional(Type.Array(Type.Object({ id: Type.String({ minLength: 1, maxLength: 100 }), aliases: Names }), { maxItems: 20 })),
    unit: Type.Optional(Type.Union([Type.Literal("document"), Type.Literal("sentence")])), metrics: Metrics }) }),
  Type.Object({ id: Type.Literal("evidence"), parameters: Type.Object({ ref: Type.Optional(Type.String({ maxLength: 2000 })),
    sort: Type.Optional(Type.Union([Type.Literal("relevance"), Type.Literal("score"), Type.Literal("time")])),
    kinds: Type.Optional(Type.Array(Type.Union([Type.Literal("post"), Type.Literal("comment"), Type.Literal("article")]), { maxItems: 3 })),
    after: Type.Optional(Type.String({ maxLength: 2000 })), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })) }) }),
]);
export type AnalyticsModule = Static<typeof AnalyticsModule>;
export type ModuleId = AnalyticsModule["id"];
export const CreateAnalyticsRun = Type.Object({ scope: Scope, modules: Type.Array(AnalyticsModule, { minItems: 1, maxItems: 7 }),
  sampling: Type.Optional(Type.Object({ mode: Type.Optional(Type.Literal("stratified")), sampleLimit: Type.Optional(Type.Integer({ minimum: 20, maximum: 20000 })), seed: Type.Optional(Type.String({ minLength: 1, maxLength: 100 })) })),
  supplementBatchId: Type.Optional(Id), coverage: Type.Optional(Type.Union([Type.Literal("sampled"), Type.Literal("all")])), inputSnapshotId: Type.Optional(Id) });
export type CreateAnalyticsRun = Static<typeof CreateAnalyticsRun>;
export const RetryAnalyticsRun = Type.Object({ modules: Type.Optional(Type.Array(Type.String(), { minItems: 1, maxItems: 7, uniqueItems: true })) });
export const AnalyticsRunParams = Type.Object({ id: Id });
