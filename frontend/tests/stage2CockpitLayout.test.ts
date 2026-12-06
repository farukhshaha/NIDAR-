import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FRONTEND_SRC = path.resolve(import.meta.dirname, '..', 'src');

const readSrc = (relPath: string) =>
  fs.readFileSync(path.join(FRONTEND_SRC, relPath), 'utf8');

test('DashboardPage implements ~23/52/25 3-column cockpit grid with responsive reflow and single-owner panels', () => {
  const dash = readSrc('pages/DashboardPage.tsx');

  // 3-column grid proportions ~23/52/25 on xl+ and responsive stacking/reflow below xl
  assert.match(dash, /data-testid="cockpit-grid"/);
  assert.match(dash, /xl:grid-cols-\[minmax\(265px,23fr\)_minmax\(0,52fr\)_minmax\(290px,25fr\)\]/);
  assert.match(dash, /lg:order-1 xl:order-2/);
  assert.match(dash, /lg:order-2 xl:order-3/);
  assert.match(dash, /lg:order-3 lg:col-span-2 xl:col-span-1 xl:order-1/);
  assert.match(dash, /data-testid="cockpit-left"/);
  assert.match(dash, /data-testid="cockpit-center"/);
  assert.match(dash, /data-testid="cockpit-right"/);

  // Left: TelemetryHealthPanel, Centre: GcsGpsMap with VEGAPilot-01 HUD overlays, Right: OperatorControlPanel above expandable Attitude
  const leftIdx = dash.indexOf('data-testid="cockpit-left"');
  const centerIdx = dash.indexOf('data-testid="cockpit-center"');
  const rightIdx = dash.indexOf('data-testid="cockpit-right"');
  assert.ok(leftIdx > 0 && centerIdx > leftIdx && rightIdx > centerIdx);

  const rightSection = dash.slice(rightIdx);
  const opCtrlIdx = rightSection.indexOf('<OperatorControlPanel');
  const attSectionIdx = rightSection.indexOf('data-testid="expandable-attitude-section"');
  const horizonIdx = rightSection.indexOf('<ArtificialHorizon');
  assert.ok(opCtrlIdx > 0 && attSectionIdx > opCtrlIdx && horizonIdx > attSectionIdx);

  // Single owner: OperatorControlPanel, TelemetryHealthPanel, and ArtificialHorizon rendered once
  assert.equal(dash.match(/<OperatorControlPanel/g)?.length, 1);
  assert.equal(dash.match(/<TelemetryHealthPanel/g)?.length, 1);
  assert.equal(dash.match(/<ArtificialHorizon/g)?.length, 1);

  // Layout clutter removed from DashboardPage toolbar
  assert.doesNotMatch(dash, /Hero Map/);
  assert.doesNotMatch(dash, /Full Cinema/);
  assert.doesNotMatch(dash, /3-Col Split/);
  assert.doesNotMatch(dash, /HUD Cards:/);
  assert.doesNotMatch(dash, />520px</);
  assert.doesNotMatch(dash, />640px</);
  assert.doesNotMatch(dash, />800px</);
  assert.doesNotMatch(dash, />CONSOLIDATED</);
});

test('PrimaryFlightDisplay keeps all four rectangular metric cards in compact layout', () => {
  const pfd = readSrc('components/PrimaryFlightDisplay.tsx');

  assert.match(pfd, /Altitude/);
  assert.match(pfd, /Ground Speed/);
  assert.match(pfd, /Power \/ Battery/);
  assert.match(pfd, /Flight State/);
  assert.match(pfd, /px-3 py-2/);
  // Old tall spacing removed
  assert.doesNotMatch(pfd, /\bp-3\.5\b/);
  assert.doesNotMatch(pfd, /\bmy-2\b/);
});

test('GcsGpsMap removes 2D/3D toggle, consolidates Map Options, keeps offline status & safe ResizeObserver', () => {
  const mapSrc = readSrc('components/GcsGpsMap.tsx');

  // 2D/3D switcher and decorative engine badges removed
  assert.doesNotMatch(mapSrc, /3D Mode Disabled/);
  assert.doesNotMatch(mapSrc, /GOOGLE MAPS ENGINE/);
  assert.doesNotMatch(mapSrc, /SCALE:/);

  // Consolidated Map Options button & popover dialog
  assert.match(mapSrc, /Map Options/);
  assert.match(mapSrc, /aria-expanded=\{isMapOptionsOpen\}/);
  assert.match(mapSrc, /aria-label="Map Options"/);
  assert.match(mapSrc, /Google Satellite Hybrid/);

  // Meaningful offline/fallback status and Leaflet attribution preserved
  assert.match(mapSrc, /L\.control\.attribution/);
  assert.match(mapSrc, /FALLBACK: TACTICAL GRID/);
  assert.match(mapSrc, /OFFLINE SAT: NOT INSTALLED/);

  // ResizeObserver uses rAF + invalidateSize({ pan: false, animate: false })
  assert.match(mapSrc, /new ResizeObserver/);
  assert.match(mapSrc, /requestAnimationFrame/);
  assert.match(mapSrc, /invalidateSize\(\{\s*pan:\s*false,\s*animate:\s*false\s*\}\)/);
});
