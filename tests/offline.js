import { Meteor } from 'meteor/meteor';
import { assert } from 'chai';
import { unitMethod, supportsAsyncMethods } from './helpers.js';

// Stands in for jam:offline's Offline.config and queueMethod
async function withOffline(autoSync, fn) {
  const previous = Package['jam:offline'];
  const queued = [];
  Package['jam:offline'] = {
    Offline: { config: { autoSync } },
    queueMethod(...args) {
      queued.push(args);
      return Promise.resolve();
    },
  };
  try {
    return await fn(queued);
  } finally {
    if (previous === undefined) delete Package['jam:offline'];
    else Package['jam:offline'] = previous;
  }
}

function fixture(connected) {
  const sent = [];
  const method = unitMethod({
    applyOptions: { wait: true },
    connection: {
      methods() {},
      status: () => ({ connected }),
      apply(name, args, options) {
        sent.push(options);
      },
      applyAsync(name, args, options, callback) {
        sent.push(options);
        callback(undefined, 'result');
      },
    },
  });
  return { method, sent };
}

describe('ValidatedMethod with jam:offline', () => {
  if (Meteor.isServer) {
    it('does not queue calls on the server', () => withOffline(true, queued => {
      const { method, sent } = fixture(false);
      method.call({});
      assert.isEmpty(queued);
      assert.strictEqual(sent[0], method.applyOptions);
    }));
    return;
  }

  it('queues calls made while disconnected, without retries by Meteor', () => withOffline(true,
    async queued => {
      const { method, sent } = fixture(false);
      const args = { value: 1 };
      method.call(args);
      assert.deepEqual(queued, [['unitMethod', args]]);
      assert.include(sent[0], { noRetry: true, wait: true });
      assert.notProperty(method.applyOptions, 'noRetry');
      if (supportsAsyncMethods) {
        assert.equal(await method.callAsync(args), 'result');
        assert.lengthOf(queued, 2);
        assert.include(sent[1], { noRetry: true, isFromCallAsync: true });
      }
    }));

  it('sends calls normally while connected', () => withOffline(true, queued => {
    const { method, sent } = fixture(true);
    method.call({});
    assert.isEmpty(queued);
    assert.strictEqual(sent[0], method.applyOptions);
  }));

  it('does not queue calls when autoSync is off', () => withOffline(false, queued => {
    const { method } = fixture(false);
    method.call({});
    assert.isEmpty(queued);
  }));

  it('uses Meteor.status for connections without status()', () => withOffline(true, queued => {
    const { method } = fixture(false);
    delete method.connection.status;
    method.call({});
    assert.lengthOf(queued, Meteor.status().connected ? 0 : 1);
  }));

  it('reports a failure to queue without failing the call', () => withOffline(true, async () => {
    const error = new Error('quota exceeded');
    Package['jam:offline'].queueMethod = () => Promise.reject(error);
    const { _debug } = Meteor;
    const reported = [];
    Meteor._debug = (...args) => reported.push(args);
    try {
      const { method, sent } = fixture(false);
      method.call({});
      await new Promise(resolve => Meteor.setTimeout(resolve, 0));
      assert.lengthOf(sent, 1);
      assert.deepEqual(reported, [["jam:offline could not queue method 'unitMethod'", error]]);
    } finally {
      Meteor._debug = _debug;
    }
  }));
});
