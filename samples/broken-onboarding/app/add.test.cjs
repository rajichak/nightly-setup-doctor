const test = require('node:test');
const assert = require('node:assert/strict');
const add = require('./add.cjs');
test('adds signed integers', () => assert.equal(add(-1, 3), 2));
