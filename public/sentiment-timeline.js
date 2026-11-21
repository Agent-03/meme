// Phase C: purely visual, causal projection of scored sentiment observations.
// Never synthesizes missing points, joins feed gaps, or influences trading.
(function (root) {
  'use strict';
  const WINDOW_MS = 300000;
  const GAP_MS = 35000;
  const finite = x => typeof x === 'number' && Number.isFinite(x);

  function project(source, {asOf = Date.now(), sessionStartedAt = null} = {}) {
    const now = finite(asOf) ? asOf : Date.now();
    const session = finite(sessionStartedAt) && sessionStartedAt > 0 ?
      sessionStartedAt : Number.POSITIVE_INFINITY;
    const unique = new Map();
    for (const point of Array.isArray(source) ? source : []) {
      if (!finite(point?.at) || point.at > now ||
          !finite(point?.score) || point.score < 0 || point.score > 100) continue;
      unique.set(point.at, {at: point.at, score: point.score});
    }
    const ordered = [...unique.values()].sort((a, b) => a.at - b.at).slice(-90);
    const sessionPoints = ordered.filter(p => p.at >= session);
    const recent = sessionPoints.filter(p => p.at >= now - WINDOW_MS);
    let mode = 'EMPTY';
    let chosen = [];
    let endAt = now;
    if (recent.length) {
      mode = 'CURRENT';
      chosen = recent;
    } else if (sessionPoints.length) {
      mode = 'STALE';
      chosen = sessionPoints;
      endAt = chosen.at(-1).at;
    } else if (ordered.length) {
      mode = 'HISTORY';
      chosen = ordered;
      endAt = chosen.at(-1).at;
    }
    const startAt = endAt - WINDOW_MS;
    const points = chosen.filter(p => p.at >= startAt && p.at <= endAt)
      .map(p => ({
        ...p,
        x: Math.round((4 + (p.at - startAt) / WINDOW_MS * 432) * 10) / 10,
        y: Math.round((86 - p.score * .7) * 10) / 10
      }));
    const segments = [];
    for (const point of points) {
      const previous = segments.at(-1)?.at(-1);
      if (!previous || point.at - previous.at > GAP_MS) segments.push([]);
      segments.at(-1).push(point);
    }
    const lastAt = points.at(-1)?.at ?? null;
    return {
      mode, points, segments, lastAt, startAt, endAt,
      hasGaps: segments.length > 1,
      stale: mode === 'STALE' ||
        (mode === 'CURRENT' && finite(lastAt) && now - lastAt > 30000)
    };
  }
  root.MemeSentimentTimeline = Object.freeze({project});
})(typeof window !== 'undefined' ? window : globalThis);
