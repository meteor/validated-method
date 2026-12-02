import { Meteor } from 'meteor/meteor';
import { ValidatedMethod, configure } from 'meteor/mdg:validated-method';
import { assert } from 'chai';
import { unitMethod, rejects, withConfig, defaultConfig, supportsAsyncMethods } from './helpers.js';

// Defined on client and server for the round trip tests below
let closedRuns = 0;
const closedMethod = new ValidatedMethod({
  name: 'closedMethod',
  open: false,
  validate: null,
  run() {
    closedRuns++;
    return 'result';
  },
});

describe('ValidatedMethod login requirement', () => {
  it('requires a logged-in user by default', () => {
    assert.isFalse(defaultConfig.open);
    assert.instanceOf(defaultConfig.loggedOutError, Meteor.Error);
    assert.equal(defaultConfig.loggedOutError.error, 'logged-out');
  });

  it('rejects logged-out callers before validation, hooks and run', () => {
    const calls = [];
    const method = unitMethod({
      open: false,
      validate() { calls.push('validate'); },
      before() { calls.push('before'); },
      run() { calls.push('run'); return 'result'; },
    });
    for (const context of [{}, { userId: null }, undefined]) {
      const error = assert.throws(() => method._execute(context, {}));
      assert.strictEqual(error, ValidatedMethod.config.loggedOutError);
    }
    assert.isEmpty(calls);
    assert.equal(method._execute({ userId: 'user' }, {}), 'result');
    assert.deepEqual(calls, ['validate', 'before', 'run']);
  });

  it('follows the configuration unless the method sets open', async () => {
    const inherits = unitMethod({ run: () => 'result' });
    const open = unitMethod({ open: true, run: () => 'result' });
    const closed = unitMethod({ open: false, run: () => 'result' });
    await withConfig({ open: false }, () => {
      assert.throws(() => inherits._execute({}, {}), /logged-out/);
      assert.equal(open._execute({}, {}), 'result');
    });
    await withConfig({ open: true }, () => {
      assert.equal(inherits._execute({}, {}), 'result');
      assert.throws(() => closed._execute({}, {}), /logged-out/);
    });
  });

  it('throws the configured logged-out error', async () => {
    const error = new Meteor.Error('custom-logged-out');
    await withConfig({ loggedOutError: error }, () => {
      assert.strictEqual(assert.throws(() => unitMethod({ open: false })._execute({}, {})), error);
    });
  });

  it('rejects invalid options', () => {
    for (const options of [{ open: 'yes' }, { loggedOutError: 'logged-out' }]) {
      const error = assert.throws(() => configure(options));
      assert.equal(error.errorType, 'Match.Error');
    }
    const error = assert.throws(() => unitMethod({ open: 1 }));
    assert.equal(error.errorType, 'Match.Error');
  });

  if (Meteor.isClient) {
    // The test client is not logged in
    it('rejects call() in the client simulation without calling the server', done => {
      closedMethod.call({}, error => {
        assert.equal(error && error.error, 'logged-out');
        assert.equal(closedRuns, 0);
        done();
      });
    });
  }

  if (supportsAsyncMethods) {
    it('rejects callAsync from a logged-out caller', async () => {
      const error = await rejects(() => closedMethod.callAsync({}));
      assert.equal(error.error, 'logged-out');
      assert.equal(closedRuns, 0);
    });
  }
});
