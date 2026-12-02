import { Meteor } from 'meteor/meteor';
import { createMethod, schema, server, open, close } from 'meteor/mdg:validated-method';
import { Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { assert } from 'chai';
import { rejects, withConfig, supportsAsyncMethods } from './helpers.js';

// Defined on client and server for the round trip test below
const shout = createMethod('functional.shout', schema({ text: String })(function ({ text }) {
  return `${text.toUpperCase()} from ${this.isSimulation ? 'stub' : 'server'}`;
}));

// createMethod(name, fn) registers on the default connection, so names must be unique
const unique = name => `functional.${name}.${Random.id()}`;

describe('createMethod with a function', () => {
  it('creates a method named by the first argument', async () => {
    assert.equal(shout.name, 'functional.shout');
    // A plain context is not a simulation
    assert.equal(await shout.call({}, { text: 'hi' }), 'HI from server');
    if (supportsAsyncMethods) {
      assert.equal(await shout({ text: 'hi' }), 'HI from server');
      await rejects(() => shout({ text: 1 }));
    }
  });

  it('combines schema, server, open and close in any order', () => {
    const fn = args => args;
    const a = createMethod(unique('a'), server(open(schema({ text: String })(fn)))).method;
    const b = createMethod(unique('b'), schema(Number)(close(server(fn)))).method;
    assert.include(a, { serverOnly: true, open: true });
    assert.deepEqual(a.schema, { text: String });
    assert.include(b, { serverOnly: true, open: false, schema: Number });
    assert.equal(a.run, fn);
    // The outermost wrapper wins for the same option, as in jam:method
    assert.isTrue(createMethod(unique('c'), open(close(() => {}))).method.open);
  });

  it('wraps without changing the function', () => {
    const calls = [];
    const fn = function (first, second) {
      calls.push([this, first, second]);
      return 'result';
    };
    const wrapped = open(fn);
    assert.notStrictEqual(wrapped, fn);
    assert.equal(wrapped.length, 2);
    assert.isEmpty(Object.getOwnPropertySymbols(fn));
    const self = {};
    assert.equal(wrapped.call(self, 1, 2), 'result');
    assert.deepEqual(calls, [[self, 1, 2]]);
    // Reusing the function keeps each method's options apart
    assert.isTrue(createMethod(unique('open'), open(() => {})).method.open);
    assert.isFalse(createMethod(unique('closed'), close(() => {})).method.open);
  });

  it('honors close() when every method is open', async () => {
    await withConfig({ open: true }, async () => {
      const closed = createMethod(unique('closed'), close(function () { return this.userId; }));
      await rejects(() => closed.call({}), /logged-out/);
      assert.equal(await closed.call({ userId: 'user' }), 'user');
    });
  });

  it('needs a schema when the function takes arguments', () => {
    assert.throws(() => createMethod(unique('noSchema'), args => args), /needs a schema/);
  });

  it('accepts a missing function on the client only', async () => {
    if (Meteor.isClient) {
      const placeholder = schema({ text: String })(undefined);
      assert.isFunction(placeholder);
      assert.isUndefined(await createMethod(unique('placeholder'), placeholder).call({}, { text: 'a' }));
    } else {
      assert.throws(() => schema({ text: String })(undefined), Match.Error);
    }
  });

  it('requires the method name', () => {
    assert.throws(() => createMethod(function named() {}), /createMethod\(name, fn\)/);
    assert.throws(() => createMethod(unique('name'), 'run'), Match.Error);
    assert.throws(() => open('fn'), Match.Error);
  });

  it('accepts wrapped functions as run, without their options', async () => {
    const created = createMethod({
      name: unique('object'),
      connection: { methods() {} },
      run: close(() => 'result'),
    });
    assert.isUndefined(created.method.open);
    assert.equal(await created.call({}), 'result');
  });
});
