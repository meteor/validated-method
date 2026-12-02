import { Meteor } from 'meteor/meteor';
import { ValidatedMethod } from 'meteor/mdg:validated-method';
import { assert } from 'chai';
import { unitMethod, rejects, withConfig, supportsAsyncMethods } from './helpers.js';

// Defined on client and server for the round trip tests below
const serverOnlyMethod = new ValidatedMethod({
  name: 'serverOnlyMethod',
  serverOnly: true,
  validate: null,
  run() {
    return this.isSimulation ? 'stub result' : 'server result';
  },
});

const closedServerOnlyMethod = new ValidatedMethod({
  name: 'closedServerOnlyMethod',
  serverOnly: true,
  open: false,
  validate: null,
  run() {
    return 'result';
  },
});

const callWithCallback = (method, args) => new Promise((resolve, reject) => {
  method.call(args, (error, result) => (error ? reject(error) : resolve(result)));
});

describe('ValidatedMethod serverOnly option', () => {
  function registrations(options) {
    const registered = [];
    const method = unitMethod({
      connection: { methods: methods => registered.push(...Object.keys(methods)) },
      ...options,
    });
    return { method, registered };
  }

  it('registers the method on the server only', () => {
    const { method, registered } = registrations({ serverOnly: true });
    assert.deepEqual(registered, Meteor.isServer ? ['unitMethod'] : []);
    assert.isTrue(method.serverOnly);
    assert.deepEqual(registrations({}).registered, ['unitMethod']);
  });

  it('does not return a stub value', () => {
    const { method } = registrations({ serverOnly: true, applyOptions: { returnStubValue: true } });
    assert.isFalse(method.applyOptions.returnStubValue);
  });

  it('applies the configuration to methods created afterwards', async () => {
    await withConfig({ serverOnly: true }, () => {
      assert.isTrue(registrations({}).method.serverOnly);
      assert.isFalse(registrations({ serverOnly: false }).method.serverOnly);
    });
    assert.isFalse(registrations({}).method.serverOnly);
  });

  it('rejects invalid options', () => {
    assert.equal(assert.throws(() => unitMethod({ serverOnly: 'yes' })).errorType, 'Match.Error');
  });

  if (Meteor.isClient) {
    it('calls the server without a client simulation', async () => {
      assert.notProperty(Meteor.connection._methodHandlers, 'serverOnlyMethod');
      assert.equal(await callWithCallback(serverOnlyMethod, {}), 'server result');
      if (supportsAsyncMethods) {
        assert.equal(await serverOnlyMethod.callAsync({}), 'server result');
      }
    });

    it('checks the login on the server', async () => {
      const error = await rejects(() => callWithCallback(closedServerOnlyMethod, {}));
      assert.equal(error.error, 'logged-out');
    });
  }
});
