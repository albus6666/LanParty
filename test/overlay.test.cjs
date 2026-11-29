const { test } = require('node:test');
const assert = require('node:assert/strict');
const { visibleBounds } = require('../src/overlay.cjs');
test('overlay stays visible after monitor removal and supports negative monitor coordinates', () => {
  const primary = { workArea: { x: 0, y: 0, width: 1920, height: 1080 } };
  const left = { workArea: { x: -1600, y: 0, width: 1600, height: 900 } };
  const saved = { x: -1400, y: 80, width: 224, height: 200 };
  assert.deepEqual(visibleBounds(saved, [primary, left]), saved);
  assert.deepEqual(visibleBounds(saved, [primary]), { x: 0, y: 80, width: 224, height: 200 });
  const huge = visibleBounds({ x: 1800, y: 900, width: 9000, height: 9000 }, [primary]);
  assert.deepEqual(huge, { x: 1640, y: 720, width: 280, height: 360 });
  const invalid = visibleBounds({ x: 'bad' }, [primary]); assert.ok(invalid.x >= 0 && invalid.x + invalid.width <= 1920);
  assert.deepEqual(visibleBounds(null, [primary]), { x: 20, y: 20, width: 224, height: 200 });
  assert.deepEqual(visibleBounds({ x: 100, y: 80, width: 412, height: 480 }, [primary]), { x: 100, y: 80, width: 280, height: 360 });
  assert.deepEqual(visibleBounds(null, [{ workArea: { x: 0, y: 0, width: 160, height: 80 } }]), { x: 0, y: 0, width: 160, height: 80 });
});
