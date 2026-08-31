export type TaskMarker = " " | "/" | "x" | "-";
export type TaskSnapshot = Record<string, TaskMarker>;

export interface TaskTransition {
  key: string;
  from: TaskMarker;
  to: TaskMarker;
}

const TASK_LINE = /^\s*-\s*\[([ /xX-])\]\s+(.+?)\s*$/;

export function snapshotTaskMarkers(text: string): TaskSnapshot {
  const snapshot: TaskSnapshot = {};
  const occurrences = new Map<string, number>();
  for (const line of text.split(/\r?\n/)) {
    const match = TASK_LINE.exec(line);
    if (!match) {
      continue;
    }
    const label = match[2].replace(/\s+/g, " ").trim();
    const occurrence = occurrences.get(label) ?? 0;
    occurrences.set(label, occurrence + 1);
    const key = occurrence === 0 ? label : `${label}\u0000${occurrence}`;
    snapshot[key] = match[1].toLowerCase() as TaskMarker;
  }
  return snapshot;
}

export function diffTaskMarkers(previous: TaskSnapshot, next: TaskSnapshot): TaskTransition[] {
  const transitions: TaskTransition[] = [];
  for (const key of Object.keys(next)) {
    if (!(key in previous) || previous[key] === next[key]) {
      continue;
    }
    transitions.push({ key, from: previous[key], to: next[key] });
  }
  return transitions;
}
