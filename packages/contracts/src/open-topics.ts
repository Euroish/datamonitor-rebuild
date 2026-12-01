import { Type, type Static } from "@sinclair/typebox";
import { DateTime, Id, NullableText, Platform } from "./common";

export const OpenTopicSlug = Type.String({ pattern: "^[a-z0-9]+(-[a-z0-9]+)*$", maxLength: 64 });
export const OpenTopicParams = Type.Object({ slug: OpenTopicSlug }, { additionalProperties: false });
export const OpenTopicListQuery = Type.Object({
  after: Type.Optional(OpenTopicSlug),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 30 })),
}, { additionalProperties: false });
export const OpenTopicSavedQuery = Type.Object({
  slug: OpenTopicSlug, from: DateTime, to: DateTime,
  community: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200, pattern: "^[^\\u0000-\\u001f]*$" })),
}, { additionalProperties: false });
export const OpenTopicQuery = Type.Object({
  from: Type.Optional(DateTime),
  to: Type.Optional(DateTime),
  community: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  query: Type.Optional(Type.String({ minLength: 1, maxLength: 200, pattern: "^[^\\u0000-\\u001f]*$" })),
  cursor: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
}, { additionalProperties: false });

const Window = Type.Object({
  from: DateTime, to: DateTime, bucket: Type.Literal("utc_day"),
  timeBasis: Type.Literal("published_at_or_first_seen"),
});
const Coverage = Type.Object({
  model: Type.Literal("stored_sample"), completeness: Type.Literal("unknown"),
  authorizedSources: Type.Integer({ minimum: 0 }), activeSources: Type.Integer({ minimum: 0 }),
  blockedSources: Type.Integer({ minimum: 0 }), monitorPaused: Type.Boolean(),
  lastSuccessAt: Type.Union([DateTime, Type.Null()]), lastEvidenceAt: Type.Union([DateTime, Type.Null()]), asOf: DateTime,
});
const Summary = Type.Object({
  slug: OpenTopicSlug, question: Type.String(), sampleSize: Type.Integer({ minimum: 0 }),
  window: Window, coverage: Coverage,
});
const Evidence = Type.Object({
  id: Id, title: NullableText, excerpt: NullableText, url: NullableText,
  platform: Platform, community: NullableText, eventAt: DateTime,
});
export const OpenTopicListResponse = Type.Object({
  topics: Type.Array(Summary), nextAfter: Type.Union([OpenTopicSlug, Type.Null()]),
});
export const OpenTopicResponse = Type.Object({
  topic: Summary,
  filters: Type.Object({ query: NullableText, community: NullableText }),
  buckets: Type.Array(Type.Object({ day: Type.String({ format: "date" }), count: Type.Integer({ minimum: 1 }) })),
  communities: Type.Array(Type.Object({ community: NullableText, count: Type.Integer({ minimum: 1 }) })),
  communitiesTruncated: Type.Boolean(),
  evidence: Type.Array(Evidence), nextCursor: Type.Union([Type.String(), Type.Null()]),
});

export type OpenTopicQueryValue = Static<typeof OpenTopicQuery>;
export type OpenTopicSavedQueryValue = Static<typeof OpenTopicSavedQuery>;
