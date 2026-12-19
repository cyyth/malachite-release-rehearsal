import { useEffect, useRef, useState } from "react";

type History = { hub: string | null; visits: string[]; index: number };
export function recordVisit(history: History, hub: string | null, path: string | null, target?: number): History {
  const h = history.hub === hub ? history : { hub, visits: [], index: -1 };
  if (!path || h.visits[h.index] === path) return h;
  if (target !== undefined && h.visits[target] === path) return { ...h, index: target };
  const visits = [...h.visits.slice(0, h.index + 1), path].slice(-100);
  return { hub, visits, index: visits.length - 1 };
}

export function useNoteHistory(
  hub: string | null,
  path: string | null,
  paths: ReadonlyMap<string, unknown>,
  open: (path: string) => void,
) {
  const [history, setHistory] = useState<History>({ hub, visits: [], index: -1 });
  const pending = useRef<number | undefined>(undefined);
  useEffect(() => {
    const target = pending.current;
    if (path || history.hub !== hub) pending.current = undefined;
    setHistory((h) => recordVisit(h, hub, path, target));
  }, [hub, path, history.hub]);
  function action(direction: number) {
    if (hub !== history.hub || history.visits[history.index] !== path) return;
    for (let i = history.index + direction; i >= 0 && i < history.visits.length; i += direction) {
      const dest = history.visits[i];
      if (dest !== path && paths.has(dest))
        return () => {
          pending.current = i;
          open(dest);
        };
    }
  }
  return { back: action(-1), forward: action(1) };
}
