import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../public/sentiment-timeline.js', import.meta.url), 'utf8');
function project(points, settings) {
  const context = vm.createContext({});
  vm.runInContext(source, context);
  return context.MemeSentimentTimeline.project(points, settings);
}

test('Phase C time scale uses actual event timestamps rather than observation index', () => {
  const now = 600000;
  const view = project([
    {at:now - 300000, score:20},
    {at:now - 290000, score:30},
    {at:now - 10000, score:70}
  ], {asOf:now, sessionStartedAt:now - 400000});
  assert.equal(view.mode, 'CURRENT');
  assert.equal(view.points.length, 3);
  assert.ok(view.points[1].x-view.points[0].x < 20);
  assert.ok(view.points[2].x-view.points[1].x > 300);
  assert.equal(view.hasGaps, true);
  assert.equal(view.segments.length, 2);
});

test('Phase C does not draw across a coverage gap or invent missing points', () => {
  const now = 600000;
  const view = project([
    {at:now - 120000, score:40},
    {at:now - 119000, score:42},
    {at:now - 10000, score:70},
    {at:now - 9000, score:68}
  ], {asOf:now, sessionStartedAt:now - 200000});
  assert.equal(view.points.length, 4);
  assert.equal(view.segments.length, 2);
  assert.equal(view.segments[0].length, 2);
  assert.equal(view.segments[1].length, 2);
});

test('Phase C rejects future points, invalid scores, and duplicate timestamps', () => {
  const now = 600000;
  const view = project([
    {at:now - 20000, score:30},
    {at:now - 20000, score:35},
    {at:now - 10000, score:-100},
    {at:now + 10000, score:100},
    {at:now - 5000, score:Infinity}
  ], {asOf:now, sessionStartedAt:now - 90000});
  assert.equal(view.points.length, 1);
  assert.equal(view.points[0].score, 35);
  assert.equal(view.hasGaps, false);
});

test('Phase C never presents previous-session observations as live', () => {
  const now = 600000;
  const view = project([
    {at:now - 30000, score:72},
    {at:now - 20000, score:60}
  ], {asOf:now, sessionStartedAt:now - 10000});
  assert.equal(view.mode, 'HISTORY');
  assert.equal(view.stale, false);
});

test('Phase C marks older current-session evidence as stale', () => {
  const now = 600000;
  const view = project([
    {at:now - 90000, score:72},
    {at:now - 80000, score:65}
  ], {asOf:now, sessionStartedAt:now - 200000});
  assert.equal(view.mode, 'CURRENT');
  assert.equal(view.stale, true);
});

test('Phase C does not rely on previous session when live evidence is available', () => {
  const now = 600000;
  const view = project([
    {at:now - 200000, score:15},
    {at:now - 20000, score:40},
    {at:now - 10000, score:52}
  ], {asOf:now, sessionStartedAt:now - 25000});
  assert.equal(view.mode, 'CURRENT');
  assert.equal(view.points.length, 2);
  assert.deepEqual(Array.from(view.points, p=>p.score), [40,52]);
});

test('Phase C projection handles missing or corrupted timelines without crashing', () => {
  const view = project(null, {asOf:600000, sessionStartedAt:500000});
  assert.equal(view.mode, 'EMPTY');
  assert.equal(view.points.length, 0);
});
