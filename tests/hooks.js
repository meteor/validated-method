import { Meteor } from 'meteor/meteor';
import { ValidatedMethod, configure } from 'meteor/mdg:validated-method';
import { check } from 'meteor/check';
import { assert } from 'chai';
import { unitMethod, rejects, withConfig, supportsAsyncMethods } from './helpers.js';

// Defined on client and server for the round trip test below
const methodWithHooks = new ValidatedMethod({
  name: 'methodWithHooks',
  validate(args) {
    check(args, { deny: Boolean });
  },
  before({ deny }) {
    if (deny) throw new Meteor.Error('denied');
  },
  run() {
    return Meteor.isServer ? 'server result' : 'stub result';
  },
});

describe('ValidatedMethod hooks', () => {
  it('runs global and method hooks around run, in order', async () => {
    const calls = [];
    const record = name => function (input, context) {
      calls.push({ name, self: this, input, context });
      return 'ignored';
    };
    const invocation = { userId: 'user' };
    const args = { value: 1 };
    const result = {};

    await withConfig({ before: record('global before'), after: [record('global after')] }, () => {
      const method = unitMethod({
        name: 'hooked',
        before: [record('before 1'), record('before 2')],
        after: record('after'),
        run(input, context) {
          calls.push({ name: 'run', self: this, input, context });
          return result;
        },
      });
      // Synchronous hooks keep _execute synchronous
      assert.strictEqual(method._execute(invocation, args), result);
    });

    assert.deepEqual(calls.map(call => call.name),
      ['global before', 'before 1', 'before 2', 'run', 'after', 'global after']);
    const context = calls[0].context;
    assert.include(context, { originalInput: args, type: 'method', name: 'hooked' });
    for (const call of calls) {
      assert.strictEqual(call.self, invocation);
      assert.strictEqual(call.context, context);
    }
    // before hooks and run get the arguments, after hooks get the result
    for (const call of calls.slice(0, 4)) assert.strictEqual(call.input, args);
    for (const call of calls.slice(4)) assert.strictEqual(call.input, result);
  });

  it('waits for async hooks and run in order', async () => {
    const calls = [];
    const later = name => async () => {
      await new Promise(resolve => Meteor.setTimeout(resolve, 5));
      calls.push(name);
    };
    const method = unitMethod({
      before: [later('before 1'), later('before 2')],
      async run() {
        calls.push('run');
        return 'result';
      },
      after: later('after'),
    });
    const execution = method._execute({}, {});
    assert.instanceOf(execution, Promise);
    assert.equal(await execution, 'result');
    assert.deepEqual(calls, ['before 1', 'before 2', 'run', 'after']);
  });

  it('runs hooks only after async validation passes', async () => {
    const calls = [];
    const error = new Error('invalid');
    const method = unitMethod({
      async validate({ valid }) {
        calls.push('validate');
        if (!valid) throw error;
      },
      before() { calls.push('before'); },
      run() { calls.push('run'); },
    });
    await rejects(() => method._execute({}, { valid: false }), error);
    assert.deepEqual(calls, ['validate']);
    await method._execute({}, { valid: true });
    assert.deepEqual(calls, ['validate', 'validate', 'before', 'run']);
  });

  it('stops at a failing before hook', async () => {
    const calls = [];
    const error = new Meteor.Error('denied');
    const method = unitMethod({
      before: [() => { throw error; }, () => calls.push('second before')],
      run() { calls.push('run'); },
      after() { calls.push('after'); },
    });
    assert.throws(() => method._execute({}, {}), Meteor.Error, /denied/);

    const asyncMethod = unitMethod({
      before: async () => { throw error; },
      run() { calls.push('run'); },
    });
    await rejects(() => asyncMethod._execute({}, {}), error);
    assert.isEmpty(calls);
  });

  it('reports the result to onResult callbacks', async () => {
    const results = [];
    const register = (input, context) => {
      context.onResult(result => results.push(result));
    };
    assert.equal(unitMethod({ before: register, run: () => 'sync' })._execute({}, {}), 'sync');
    assert.equal(await unitMethod({ before: register, run: async () => 'async' })._execute({}, {}),
      'async');
    assert.deepEqual(results, ['sync', 'async']);
  });

  it('lets onError callbacks replace the error', async () => {
    const original = new Error('original');
    const replaced = new Meteor.Error('replaced');
    const seen = [];
    const register = (input, context) => {
      context.onError(error => { seen.push(error); });
      context.onError(error => (error === original ? replaced : undefined));
    };
    const failing = unitMethod({ before: register, run() { throw original; } });
    assert.throws(() => failing._execute({}, {}), Meteor.Error, /replaced/);

    const failingAsync = unitMethod({ before: register, async run() { throw original; } });
    await rejects(() => failingAsync._execute({}, {}), replaced);
    assert.deepEqual(seen, [original, original]);
  });

  it('rejects hooks that are not functions', () => {
    for (const hooks of [{ before: 'nope' }, { after: [() => {}, 1] }]) {
      const error = assert.throws(() => unitMethod(hooks));
      assert.equal(error.errorType, 'Match.Error');
    }
  });

  describe('configure', () => {
    it('rejects unknown and invalid options', () => {
      for (const options of [{ unknown: true }, { before: 1 }, { applyOptions: 'wait' }]) {
        const error = assert.throws(() => configure(options));
        assert.equal(error.errorType, 'Match.Error');
      }
    });

    it('is also available as ValidatedMethod.configure and returns the config', async () => {
      const hook = () => {};
      await withConfig({}, () => {
        assert.strictEqual(ValidatedMethod.configure({ before: hook }), ValidatedMethod.config);
        assert.strictEqual(ValidatedMethod.config.before, hook);
      });
      assert.notStrictEqual(ValidatedMethod.config.before, hook);
    });

    it('merges applyOptions into methods created afterwards', async () => {
      const before = unitMethod();
      await withConfig({ applyOptions: { noRetry: true, returnStubValue: false } }, () => {
        assert.deepEqual(unitMethod().applyOptions,
          { returnStubValue: false, throwStubExceptions: true, noRetry: true });
        assert.deepEqual(unitMethod({ applyOptions: { noRetry: false } }).applyOptions,
          { returnStubValue: false, throwStubExceptions: true, noRetry: false });
      });
      assert.deepEqual(before.applyOptions, { returnStubValue: true, throwStubExceptions: true });
    });
  });

  if (Meteor.isClient) {
    it('runs hooks in the client simulation and on the server', done => {
      methodWithHooks.call({ deny: true }, error => {
        assert.equal(error && error.error, 'denied');
        methodWithHooks.call({ deny: false }, (secondError, result) => {
          assert.isUndefined(secondError);
          assert.equal(result, 'server result');
          done();
        });
      });
    });

    if (supportsAsyncMethods) {
      it('rejects callAsync from a before hook without calling the server', async () => {
        const error = await rejects(() => methodWithHooks.callAsync({ deny: true }));
        assert.equal(error.error, 'denied');
        assert.equal(await methodWithHooks.callAsync({ deny: false }), 'server result');
      });
    }
  }
});
