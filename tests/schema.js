import { Meteor } from 'meteor/meteor';
import { ValidatedMethod } from 'meteor/mdg:validated-method';
import { Match } from 'meteor/check';
import SimpleSchema from 'simpl-schema';
import AsyncSimpleSchema from 'meteor/aldeed:simple-schema';
import { z } from 'zod';
import { assert } from 'chai';
import { unitMethod, rejects, supportsAsyncMethods } from './helpers.js';

// Returns the arguments that run received
const echo = schema => unitMethod({ schema, run: args => args });

// Defined on client and server for the round trip tests below
let schemaServerRuns = 0;
const methodWithPattern = new ValidatedMethod({
  name: 'methodWithPattern',
  schema: { text: String },
  run({ text }) {
    if (!this.isSimulation) schemaServerRuns++;
    return text;
  },
});

const methodWithAsyncSchema = new ValidatedMethod({
  name: 'methodWithAsyncSchema',
  schema: new AsyncSimpleSchema({ text: String }),
  run({ text }) {
    return `${this.isSimulation ? 'stub' : 'server'}: ${text}`;
  },
});

describe('ValidatedMethod schema option', () => {
  describe('with a check pattern', () => {
    const pattern = { text: String, done: Match.Optional(Boolean) };

    it('validates the arguments and passes them to run', () => {
      const args = { text: 'a' };
      assert.strictEqual(echo(pattern)._execute({}, args), args);
      assert.throws(() => echo(pattern)._execute({}, { text: 1 }), Match.Error);
      assert.throws(() => echo(pattern)._execute({}, { text: 'a', extra: 1 }), Match.Error);
    });

    it('validates only the given keys with validate.only', () => {
      const method = echo({ text: String, done: Boolean });
      assert.deepEqual(method.validate.only({ done: true }), { done: true });
      assert.throws(() => method.validate.only({ done: 'yes' }), Match.Error);
      assert.throws(() => method.validate.only({ extra: 1 }), Match.Error);
      assert.throws(() => method.validate({ done: true }), Match.Error);
    });

    it('treats plain objects with parse or validate keys as patterns', () => {
      const method = echo({ parse: Function, validate: Boolean });
      const args = { parse() {}, validate: true };
      assert.strictEqual(method._execute({}, args), args);
      assert.throws(() => method._execute({}, { parse() {}, validate: 'no' }), Match.Error);
    });

    it('accepts non-object patterns', () => {
      assert.equal(echo(String)._execute({}, 'text'), 'text');
      assert.equal(echo(String).validate.only('text'), 'text');
      assert.throws(() => echo(String)._execute({}, 1), Match.Error);
    });
  });

  describe('with zod', () => {
    const schema = z.object({ text: z.string().trim(), count: z.number().default(1) });

    it('passes the parsed arguments to run', () => {
      assert.deepEqual(echo(schema)._execute({}, { text: ' a ' }), { text: 'a', count: 1 });
      assert.throws(() => echo(schema)._execute({}, { text: 1 }), z.ZodError);
    });

    it('validates only the given keys with validate.only', () => {
      const method = echo(schema);
      assert.deepEqual(method.validate.only({ text: ' b ' }), { text: 'b' });
      assert.throws(() => method.validate.only({ count: 'many' }), z.ZodError);
    });

    it('validates fully with validate.only when the schema has no partial()', () => {
      const method = echo(z.string());
      assert.equal(method.validate.only('text'), 'text');
      assert.throws(() => method.validate.only(1), z.ZodError);
    });
  });

  describe('with SimpleSchema', () => {
    const schema = new SimpleSchema({ text: String, done: Boolean });

    it('validates the arguments and passes them to run', () => {
      const args = { text: 'a', done: false };
      assert.strictEqual(echo(schema)._execute({}, args), args);
      assert.throws(() => echo(schema)._execute({}, { text: 'a' }), /Done is required/);
    });

    it('validates only the given keys with validate.only', () => {
      assert.deepEqual(echo(schema).validate.only({ done: true }), { done: true });
      assert.throws(() => echo(schema).validate.only({ done: 'yes' }), /must be of type Boolean/);
    });

    it('waits for SimpleSchema 3 validation on Meteor 3', async () => {
      const asyncSchema = new AsyncSimpleSchema({ text: String });
      const args = { text: 'a' };
      const execution = echo(asyncSchema)._execute({}, args);
      if (Meteor.isFibersDisabled) assert.instanceOf(execution, Promise);
      assert.strictEqual(await execution, args);
      await rejects(() => echo(asyncSchema)._execute({}, { text: 1 }), /must be of type String/);
      assert.deepEqual(await echo(asyncSchema).validate.only({ text: 'b' }), { text: 'b' });
    });
  });

  it('keeps a validate function, for example from a mixin, over the schema', () => {
    const calls = [];
    const method = unitMethod({
      schema: { text: String },
      validate() { calls.push('validate'); },
      run: args => args,
    });
    const args = { text: 1 };
    assert.strictEqual(method._execute({}, args), args);
    assert.deepEqual(calls, ['validate']);
    assert.isUndefined(method.validate.only);
  });

  it('still requires validate or schema', () => {
    const error = assert.throws(() => unitMethod({ validate: undefined }));
    assert.equal(error.errorType, 'Match.Error');
  });

  if (Meteor.isClient) {
    it('rejects invalid arguments in the client simulation without calling the server', done => {
      methodWithPattern.call({ text: 1 }, error => {
        assert.instanceOf(error, Match.Error);
        methodWithPattern.call({ text: 'a' }, (secondError, result) => {
          assert.isUndefined(secondError);
          assert.equal(result, 'a');
          assert.equal(schemaServerRuns, 0, 'server runs are counted on the server only');
          done();
        });
      });
    });

    if (supportsAsyncMethods) {
      it('validates an async schema before calling the server', async () => {
        await rejects(() => methodWithAsyncSchema.callAsync({ text: 1 }), /must be of type String/);
        assert.equal(await methodWithAsyncSchema.callAsync({ text: 'a' }), 'server: a');
        const viaCall = await new Promise((resolve, reject) => {
          methodWithAsyncSchema.call({ text: 'b' }, (error, result) => (
            error ? reject(error) : resolve(result)));
        });
        assert.equal(viaCall, 'server: b');
      });
    }
  }
});
