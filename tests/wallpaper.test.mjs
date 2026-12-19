import test from 'node:test';
import assert from 'node:assert/strict';

import { kindOf, mimeOf } from '../src/host/wallpaper.js';

test('mimeOf sniffs the common image and video headers', () => {
  assert.equal(mimeOf(Buffer.from([0xff, 0xd8, 0xff]), 'unknown'), 'image/jpeg');
  assert.equal(mimeOf(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'unknown'), 'image/png');
  assert.equal(mimeOf(null, 'clip.mp4'), 'video/mp4');
  assert.equal(mimeOf(null, 'clip.webm'), 'video/webm');
});

test('kindOf separates video, animation and still images', () => {
  assert.equal(kindOf('a.mp4'), 'video');
  assert.equal(kindOf('a.webm'), 'video');
  assert.equal(kindOf('a.gif'), 'animation');
  assert.equal(kindOf('a.apng'), 'animation');
  assert.equal(kindOf('a.png'), 'image');
});
