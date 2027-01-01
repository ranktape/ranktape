const HOUR = 3_600_000;
const HOURS = 24;
const MAX_TOOLS = 300;

interface Hour {
  at: number;
  calls: number;
  refused: number;
  broke: number;
}
const byTool = new Map<string, Hour[]>();

function bucket(name: string, now: number): Hour | null {
  let list = byTool.get(name);
  if (!list) {
    if (byTool.size >= MAX_TOOLS) return null;
    list = [];
    byTool.set(name, list);
  }
  const at = now - (now % HOUR);
  let h = list[list.length - 1];
  if (!h || h.at !== at) {
    h = { at, calls: 0, refused: 0, broke: 0 };
    list.push(h);
    while (list.length && list[0]!.at <= now - HOURS * HOUR) list.shift();
  }
  return h;
}

export function noteToolCall(name: string, now = Date.now()): void {
  const h = bucket(name, now);
  if (h) h.calls++;
}

export function noteToolFailed(name: string, ours: boolean, now = Date.now()): void {
  const h = bucket(name, now);
  if (!h) return;
  if (ours) h.broke++;
  else h.refused++;
}
