import { Meteor } from 'meteor/meteor';
import { ValidatedMethod } from 'meteor/mdg:validated-method';
import { DDP } from 'meteor/ddp-client';
import { assert } from 'chai';
import { unitMethod, rejects, supportsAsyncMethods } from './helpers.js';

// Defined on client and server for the round trip tests below
const methodWithStubResult = new ValidatedMethod({
  name: 'methodWithStubResult',
  validate({ fail }) {
    if (fail && this.isSimulation) throw new Meteor.Error('stub-error');
  },
  run() {
    return this.isSimulation ? 'stub result' : 'server result';
  },
});

if (Meteor.isClient && supportsAsyncMethods) {
  describe('ValidatedMethod callAsync stubPromise and serverPromise', () => {
    let previousInvocation;
    let previousRunning;

    beforeEach(() => {
      previousInvocation = DDP._CurrentMethodInvocation.get();
      previousRunning = DDP._CurrentMethodInvocation._isCallAsyncMethodRunning();
    });

    afterEach(() => {
      DDP._CurrentMethodInvocation._set(previousInvocation);
      DDP._CurrentMethodInvocation._setCallAsyncMethodRunning(previousRunning);
    });

    function fixture(stubPromise) {
      let callback;
      const method = unitMethod({
        connection: {
          methods() {},
          applyAsync(name, args, options, received) {
            callback = received;
            return Object.assign(Promise.resolve('ignored'), { stubPromise });
          },
        },
      });
      return { method, finish: (...result) => callback(...result) };
    }

    it('exposes the stub promise from applyAsync and the server result', async () => {
      const stubPromise = Promise.resolve('stub result');
      const { method, finish } = fixture(stubPromise);
      const promise = method.callAsync({});
      assert.strictEqual(promise.stubPromise, stubPromise);
      finish(undefined, 'server result');
      assert.equal(await promise.serverPromise, 'server result');
      assert.equal(await promise, 'server result');
    });

    it('rejects serverPromise with the server error', async () => {
      const error = new Meteor.Error('server-error');
      const { method, finish } = fixture(Promise.resolve());
      const promise = method.callAsync({});
      finish(error);
      await rejects(() => promise.serverPromise, error);
      await rejects(() => promise, error);
    });

    it('passes on a rejected stub promise', async () => {
      const error = new Meteor.Error('stub-error');
      const { method, finish } = fixture(Promise.reject(error));
      const promise = method.callAsync({});
      await rejects(() => promise.stubPromise, error);
      finish(undefined, 'server result');
      assert.equal(await promise, 'server result');
    });

    it('adds nothing when applyAsync reports no stub promise', () => {
      const promise = unitMethod({
        connection: { methods() {}, applyAsync: () => Promise.resolve() },
      }).callAsync({});
      assert.notProperty(promise, 'stubPromise');
      assert.notProperty(promise, 'serverPromise');
    });

    if (Meteor.isFibersDisabled) {
      it('resolves stubPromise with the simulation result on Meteor 3', async () => {
        const { stubPromise, serverPromise } = methodWithStubResult.callAsync({ fail: false });
        assert.equal(await stubPromise, 'stub result');
        assert.equal(await serverPromise, 'server result');
      });

      it('rejects both promises when the simulation throws on Meteor 3', async () => {
        const { stubPromise, serverPromise } = methodWithStubResult.callAsync({ fail: true });
        assert.equal((await rejects(() => stubPromise)).error, 'stub-error');
        assert.equal((await rejects(() => serverPromise)).error, 'stub-error');
      });
    }
  });
}
