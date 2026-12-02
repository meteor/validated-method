import { Meteor } from 'meteor/meteor';
import { ValidatedMethod, createMethod, configure, Methods } from 'meteor/mdg:validated-method';
import { Match } from 'meteor/check';
import { z } from 'zod';
import { assert } from 'chai';
import { rejects, supportsAsyncMethods } from './helpers.js';

// Registers nothing, so tests can reuse names; only `.call` and `.validate` work
const connection = { methods() {} };

// Defined on client and server for the round trip tests below
const addNumbers = createMethod({
  name: 'createMethod.add',
  schema: z.object({ a: z.number(), b: z.number() }),
  run({ a, b }) {
    return { sum: a + b, server: !this.isSimulation };
  },
});

const pipedMethod = createMethod({
  name: 'createMethod.piped',
  schema: { text: String },
}).pipe(
  ({ text }) => text.toUpperCase(),
  text => `${text}!`
);

describe('createMethod', () => {
  it('returns a function that calls the method and resolves to the server result', async () => {
    assert.isFunction(addNumbers);
    assert.equal(addNumbers.name, 'createMethod.add');
    assert.instanceOf(addNumbers.method, ValidatedMethod);
    assert.equal(addNumbers.method.name, 'createMethod.add');
    const promise = addNumbers({ a: 1, b: 2 });
    if (!supportsAsyncMethods) {
      await rejects(() => promise, /not supported/);
      return;
    }
    assert.deepEqual(await promise, { sum: 3, server: true });
    // Thrown by the client simulation, or by the server method on the server
    assert.instanceOf(await rejects(() => addNumbers({ a: 1 })), z.ZodError);
  });

  it('validates without running', () => {
    assert.deepEqual(addNumbers.validate({ a: 1, b: 2 }), { a: 1, b: 2 });
    assert.throws(() => addNumbers.validate({ a: 1 }), z.ZodError);
    assert.deepEqual(addNumbers.validate.only({ a: 1 }), { a: 1 });
  });

  it('runs the body with a given context through .call', async () => {
    const whoAmI = createMethod({
      name: 'whoAmI',
      connection,
      open: false,
      run() { return this.userId; },
    });
    const execution = whoAmI.call({ userId: 'user' });
    assert.instanceOf(execution, Promise);
    assert.equal(await execution, 'user');
    await rejects(() => whoAmI.call({}), /logged-out/);
  });

  it('pipes each step into the next', async () => {
    const calls = [];
    const invocation = { userId: 'user' };
    const method = createMethod({
      name: 'pipe',
      connection,
      schema: { value: Number },
      before(input) { calls.push(['before', input]); },
      after(result) { calls.push(['after', result]); },
    }).pipe(
      function ({ value }, context) {
        calls.push(['first', this, context.name]);
        return value + 1;
      },
      async value => value * 10,
      () => undefined,
      value => `${value}`
    );
    assert.equal(await method.call(invocation, { value: 1 }), '20');
    assert.deepEqual(calls, [
      ['before', { value: 1 }],
      ['first', invocation, 'pipe'],
      ['after', '20'],
    ]);
    if (supportsAsyncMethods) {
      assert.equal(await pipedMethod({ text: 'hi' }), 'HI!');
    }
  });

  it('ignores the return value of a validate function', async () => {
    const only = () => {};
    const validate = Object.assign(args => {
      if (!args.ok) throw new Error('invalid');
      return true;
    }, { only });
    const method = createMethod({ name: 'validated', connection, validate, run: args => args });
    assert.deepEqual(await method.call({}, { ok: true }), { ok: true });
    await rejects(() => method.call({}, { ok: false }), /invalid/);
    assert.strictEqual(method.method.validate.only, only);

    const asyncMethod = createMethod({
      name: 'asyncValidated',
      connection,
      validate: async () => 'ignored',
      run: args => args,
    });
    assert.deepEqual(await asyncMethod.call({}, { any: 1 }), { any: 1 });
    assert.notProperty(asyncMethod.validate, 'only');
  });

  it('requires a schema or validate when the body takes arguments', () => {
    assert.throws(() => createMethod({ name: 'noValidation', connection, run(args) { return args; } }),
      /needs a schema or a validate function/);
    assert.throws(() => createMethod({ name: 'noValidation', connection }).pipe(args => args),
      /needs a schema or a validate function/);
    assert.throws(() => createMethod({
      name: 'both', connection, schema: {}, validate() {}, run() {},
    }), /not both/);
  });

  it('skips validation when the body takes no arguments', async () => {
    const method = createMethod({ name: 'noArgs', connection, run: () => 'result' });
    assert.equal(await method.call({}, { anything: true }), 'result');
    const piped = createMethod({ name: 'noArgs', connection }).pipe(() => 'piped');
    assert.equal(await piped.call({}), 'piped');
  });

  it('accepts options as an alias of applyOptions', () => {
    const method = createMethod({
      name: 'withOptions',
      connection,
      options: { noRetry: true, wait: true },
      applyOptions: { wait: false },
      run() {},
    });
    assert.deepEqual(method.method.applyOptions,
      { returnStubValue: true, throwStubExceptions: true, noRetry: true, wait: false });
  });

  it('rejects invalid options', () => {
    for (const options of [{}, { name: 1 }, { name: 'bad', connection, run: 'run' }]) {
      assert.throws(() => createMethod(options), Match.Error);
    }
    assert.throws(() => createMethod({ name: 'bad', connection }).pipe('step'), Match.Error);
  });

  it('accepts options as an alias of applyOptions in configure', async () => {
    const saved = { ...ValidatedMethod.config };
    try {
      Methods.configure({ options: { noRetry: true, wait: true }, applyOptions: { wait: false } });
      assert.deepEqual(ValidatedMethod.config.applyOptions, { noRetry: true, wait: false });
      assert.notProperty(ValidatedMethod.config, 'options');
    } finally {
      configure(saved);
    }
    assert.deepEqual(ValidatedMethod.config.applyOptions, saved.applyOptions);
  });

  it('exports the jam:method Methods object', () => {
    assert.isTrue(Object.isFrozen(Methods));
    assert.strictEqual(Methods.create, createMethod);
    assert.strictEqual(Methods.configure, configure);
    assert.strictEqual(Methods.config, ValidatedMethod.config);
  });
});
