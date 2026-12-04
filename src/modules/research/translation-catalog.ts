import type { TranslationFragmentDto } from "../../../packages/contracts/src/content";
import { stemEnglishToken } from "../../shared/text/analysis";
import { sha256, translationSegments, SEGMENT_VERSION } from "../../shared/text/translation-segments";

/** Only evidence text and lexical terms are eligible; labels, identifiers and statistics stay untouched. */
export function researchTranslationCatalog(value: unknown, sourceVersion: string, fallbackId?: string): TranslationFragmentDto[] {
  const leaves: Array<{ path: string; key: string; text: string; contentId: string; owner: Record<string, unknown> }> = [];
  const visit = (node: unknown, path: string, contentId = fallbackId) => {
    if (Array.isArray(node)) { node.forEach((v, i) => visit(v, `${path}/${i}`, contentId)); return; }
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    const id = typeof obj.contentId === "string" ? obj.contentId : contentId;
    for (const [key, child] of Object.entries(obj)) {
      if (typeof child === "string" && id && ["title", "excerpt", "text", "body", "term", "phrase"].includes(key) && child.trim()) {
        leaves.push({ path: `${path}/${key}`, key, text: child, contentId: id, owner: obj });
      } else if (typeof child === "object" && !["objectMatch", "attributeMatch"].includes(key)) visit(child, `${path}/${key}`, id);
    }
  };
  visit(value, "");
  const sources = leaves.filter(l => l.key !== "term" && l.key !== "phrase").map(l => ({
    words: l.text.match(/[A-Za-z][A-Za-z'-]*/g) ?? [], contentId: l.contentId,
  }));
  const words = sources.flatMap(l => l.words.map(word => ({ word, contentId: l.contentId })));
  return leaves.flatMap(leaf => {
    let text = leaf.text;
    let contentId = leaf.contentId;
    let preserve = false;
    if (leaf.key === "term" || leaf.key === "phrase") {
      const tokens = text.toLowerCase().split(/\s+/);
      let form = leaf.key === "term" ? words.find(({ word }) => word.toLowerCase() === text.toLowerCase()) ??
        words.find(({ word }) => stemEnglishToken(word.toLowerCase()) === text.toLowerCase()) : undefined;
      if (leaf.key === "phrase") for (const source of sources) {
        const index = source.words.findIndex((_word, i) => tokens.every((token, j) => {
          const word = source.words[i + j]?.toLowerCase();
          return word !== undefined && (word === token || stemEnglishToken(word) === token);
        }));
        if (index >= 0) { form = { word: source.words.slice(index, index + tokens.length).join(" "), contentId: source.contentId }; break; }
      }
      if (form) { text = form.word; contentId = form.contentId; }
      // No original surface form: keep the query token visible, never translate a stem as a word.
      preserve = !form || /[A-Z]/.test(text);
    }
    const fragments = translationSegments({ contentId, field: leaf.path, text, sourceVersion, preserve });
    return fragments.map(f => {
      f.path = leaf.path;
      if (leaf.key === "term" || leaf.key === "phrase") f.queryTerm = leaf.text;
      const originStart = leaf.key === "excerpt" ? leaf.owner.excerptStart : leaf.owner.start;
      if (typeof leaf.owner.projectionSha256 === "string" && typeof originStart === "number") {
        f.field = String(leaf.owner.field);
        f.projectionSha256 = leaf.owner.projectionSha256;
        f.start += originStart;
        f.end += originStart;
        f.id = sha256(JSON.stringify([f.contentId, f.field, f.projectionSha256, f.start, f.end, SEGMENT_VERSION]));
      }
      return f;
    });
  });
}
