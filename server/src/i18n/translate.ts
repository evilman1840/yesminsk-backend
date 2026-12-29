import { catalog } from './catalog';
import { cities } from './cities';

// Only match complete UI messages. Slots are copied verbatim, never translated recursively.
type Pattern = { chunks: string[]; result: string };
const patterns = new Map<string, Pattern[]>();
for (const [source, result] of Object.entries(catalog)) {
  if (!source.includes('{1}')) continue;
  const slots = source.match(/\{\d+\}/g) || [];
  if (slots.some((slot, index) => slot !== '{' + (index + 1) + '}')) continue;
  const chunks = source.split(/\{\d+\}/);
  if (chunks.join('').length < 5 || chunks.slice(1, -1).some(chunk => !chunk)) continue;
  const key = chunks[0].slice(0, 1);
  if (!patterns.has(key)) patterns.set(key, []);
  patterns.get(key)!.push({ chunks, result });
}
for (const group of patterns.values()) group.sort((a, b) => b.chunks.join('').length - a.chunks.join('').length);

function interpolate(text: string, { chunks, result }: Pattern) {
  if (!text.startsWith(chunks[0]) || !text.endsWith(chunks[chunks.length - 1])) return;
  let start = chunks[0].length;
  const slots = [''];
  for (let i = 1; i < chunks.length; i++) {
    const end = i === chunks.length - 1 ? text.length - chunks[i].length : text.indexOf(chunks[i], start);
    if (end < start) return;
    slots.push(text.slice(start, end));
    start = end + chunks[i].length;
  }
  return result.replace(/\{(\d+)\}/g, (_, n) => slots[Number(n)] ?? _);
}

export function translate(source: string): string {
  const text = source.trim();
  if (!/[а-яё]/i.test(text)) return source;
  const exact = Object.prototype.hasOwnProperty.call(catalog, text) ? catalog[text] : cities[text];
  const pad = (s: string) => source.slice(0, source.indexOf(text)) + s + source.slice(source.indexOf(text) + text.length);
  if (exact) return pad(exact);
  for (const key of [text[0], '']) {
    for (const pattern of patterns.get(key) || []) {
      const match = interpolate(text, pattern);
      if (match) return pad(match);
    }
  }
  return source;
}
