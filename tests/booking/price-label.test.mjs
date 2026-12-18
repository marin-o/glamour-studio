import test from 'node:test';
import assert from 'node:assert/strict';
import { localizedPriceLabel } from '../../src/lib/booking/booking-copy.js';

test('localizedPriceLabel maps leading "from" to "од" for Macedonian only', () => {
  assert.equal(localizedPriceLabel('from 3500 MKD', 'mk'), 'од 3500 MKD');
  assert.equal(localizedPriceLabel('from 4500 MKD', 'en'), 'from 4500 MKD');
  assert.equal(localizedPriceLabel('1200 MKD', 'mk'), '1200 MKD');
});
