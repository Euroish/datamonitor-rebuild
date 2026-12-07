import type { Pool, PoolClient } from 'pg';
import type { Static } from '@sinclair/typebox';
import type { Actor } from '../../../packages/contracts/src/access';
import type { ContentTranslationVariantValue, TranslationFragmentDto, SubmitContentTranslations } from '../../../packages/contracts/src/content';
import { fail } from '../../shared/errors';
import { extractKeySummary } from '../../shared/text/summary-extract';
import { sha256, translationSegments } from '../../shared/text/translation-segments';
import { compileContentFilter, contentSelect, type ContentVisibilityResolver } from './search';
export interface TranslatableContentInput {id:string;title:string|null;text:string|null;language?:string|null}
type Selection=Static<typeof SubmitContentTranslations>['items'];
export function contentTranslationFragments(item: TranslatableContentInput, variant: ContentTranslationVariantValue): {
  sourceVersion: string; fragments: TranslationFragmentDto[];
} {
  const sourceVersion = sha256(JSON.stringify([item.title, item.text, item.language ?? null]));
  const segment = (field: string, text: string) => translationSegments({ contentId: item.id, field, text, sourceVersion, language: item.language });
  if (variant === "body") return { sourceVersion, fragments: segment("body_text", item.text ?? "") };
  const summary = extractKeySummary({ title: item.title, text: item.text, declaredLanguage: item.language, variant });
  return { sourceVersion, fragments: [
    ...segment("title", summary.title ?? ""),
    ...summary.sentences.flatMap((text, index) => segment(`${variant}.${index}`, text)),
  ] };
}

export async function loadVisibleTranslatableItems(
  db: Pool | PoolClient, actor: Actor, ids: readonly string[], resolveVisibility?: ContentVisibilityResolver,
): Promise<TranslatableContentInput[]> {
  if (!ids.length) return [];
  const compiled = compileContentFilter(actor, {}, undefined, {}, false, resolveVisibility?.(actor));
  compiled.values.push(ids);
  const { rows } = await db.query(`${contentSelect(compiled.discovery, "", compiled.needsSearchDocument)}
    WHERE ${compiled.text} AND c.availability <> 'deleted' AND c.id=ANY($${compiled.values.length}::uuid[])`, compiled.values);
  const byId = new Map(rows.map(r => [r.id, { id: r.id, title: r.title, text: r.body_text ?? r.clean_excerpt, language: r.language }]));
  return ids.flatMap(id => byId.has(id) ? [byId.get(id)!] : []);
}

export async function loadTranslationSelection(
  db: Pool | PoolClient, actor: Actor, selections: Selection, resolveVisibility?: ContentVisibilityResolver,
): Promise<TranslationFragmentDto[]> {
  const ids=[...new Set(selections.map(s=>s.contentId))];
  const items=await loadVisibleTranslatableItems(db,actor,ids,resolveVisibility);
  if(items.length!==ids.length)fail(404,'Content not found');
  const fragments:TranslationFragmentDto[]=[];
  for(const selection of selections){
    const prepared=contentTranslationFragments(items.find(i=>i.id===selection.contentId)!,selection.variant);
    if(prepared.sourceVersion!==selection.sourceVersion)fail(409,'Content version changed');
    for(const id of selection.fragmentIds){const fragment=prepared.fragments.find(f=>f.id===id);
      if(!fragment)fail(409,'Translation fragment changed');fragments.push(fragment);}
  }
  return fragments;
}

