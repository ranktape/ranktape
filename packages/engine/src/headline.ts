const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

export const NOT_SAID = new Set(['canvas', 'video', 'audio', 'iframe', 'object', 'select']);

export function asMeant(label: string, heard: string, all: string): string {
  const shown = label && bare(all);
  if (shown && label.split(' ').some((w) => bare(w).length > 2 && shown.includes(bare(w)))) return label;
  return heard || all;
}
