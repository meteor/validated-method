import { Meteor } from 'meteor/meteor';
import { ValidatedMethod } from 'meteor/mdg:validated-method';
import { assert } from 'chai';
import { unitMethod, rejects } from './helpers.js';

// Defined on client and server for the round trip test below
const rateLimitedMethod = new ValidatedMethod({
  name: 'rateLimitedMethod',
  rateLimit: { limit: 2, interval: 60000 },
  validate: null,
  run() {
    return 'result';
  },
});

describe('ValidatedMethod rateLimit option', () => {
  it('adds a DDPRateLimiter rule on the server', () => {
    const method = unitMethod({ name: 'limitedUnitMethod', rateLimit: { limit: 5, interval: 1000 } });
    if (Meteor.isClient) {
      assert.isUndefined(method._rateLimitRuleId);
      return;
    }
    const { DDPRateLimiter } = Package['ddp-rate-limiter'];
    try {
      const rule = DDPRateLimiter.printRules()[method._rateLimitRuleId];
      assert.include(rule.options, { numRequestsAllowed: 5, intervalTime: 1000 });
      assert.include(rule._matchers, { type: 'method', name: 'limitedUnitMethod' });
    } finally {
      DDPRateLimiter.removeRule(method._rateLimitRuleId);
    }
  });

  it('rejects invalid options', () => {
    for (const rateLimit of [{ limit: 5 }, { limit: '5', interval: 1000 }, 5]) {
      assert.equal(assert.throws(() => unitMethod({ rateLimit })).errorType, 'Match.Error');
    }
  });

  if (Meteor.isClient) {
    it('rejects calls over the limit', async () => {
      const call = () => new Promise((resolve, reject) => {
        rateLimitedMethod.call({}, (error, result) => (error ? reject(error) : resolve(result)));
      });
      assert.equal(await call(), 'result');
      assert.equal(await call(), 'result');
      const error = await rejects(call);
      assert.equal(error.error, 'too-many-requests');
    });
  }
});
