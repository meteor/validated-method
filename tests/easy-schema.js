import { ValidatedMethod, createMethod, attachMethods, schema } from 'meteor/mdg:validated-method';
import { check, Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { z } from 'zod';
import { assert } from 'chai';
import { unitMethod } from './helpers.js';

// Stands in for jam:easy-schema's check, shape, pick and _getParams. The
// real package depends on mongo, which would make the test run start MongoDB.
const meta = Symbol('meta');
const mark = (pattern, value) => Object.defineProperty(pattern, meta, { value });

function fakeEasySchema() {
  const calls = [];
  return {
    calls,
    shape(value, { optionalize = false } = {}) {
      calls.push(['shape', value, optionalize]);
      const shaped = {};
      Object.entries(value).forEach(([key, pattern]) => {
        shaped[key] = optionalize ? Match.Optional(pattern) : pattern;
      });
      return mark(shaped, { shaped: true });
    },
    pick(value, keys) {
      calls.push(['pick', keys]);
      const picked = {};
      keys.filter(key => key in value).forEach(key => { picked[key] = value[key]; });
      return mark(picked, { shaped: true });
    },
    // The real one parses the function's source
    _getParams(fn) {
      calls.push(['_getParams', fn]);
      return fn.params || [];
    },
    check(data, pattern) {
      calls.push(['check', data, pattern]);
      check(data, pattern);
    },
  };
}

async function withEasySchema(fn) {
  const previous = Package['jam:easy-schema'];
  const easy = fakeEasySchema();
  Package['jam:easy-schema'] = easy;
  try {
    return await fn(easy);
  } finally {
    if (previous === undefined) delete Package['jam:easy-schema'];
    else Package['jam:easy-schema'] = previous;
  }
}

const withParams = (fn, params) => Object.assign(fn, { params });
const todosSchema = () => mark({ _id: String, text: String, done: Boolean },
  { shaped: true, name: 'todos' });

describe('ValidatedMethod with jam:easy-schema', () => {
  it('validates object schemas with its check, shaping them once', () => withEasySchema(easy => {
    const method = unitMethod({ schema: { text: String }, run: args => args });
    assert.deepEqual(easy.calls.map(call => call[0]), ['shape', 'shape']);
    const [[, , optionalize], [, shaped, optionalizeShaped]] = easy.calls;
    assert.isFalse(optionalize);
    assert.isTrue(optionalizeShaped);

    const args = { text: 'a' };
    assert.strictEqual(method._execute({}, args), args);
    assert.deepEqual(easy.calls[2], ['check', args, shaped]);
    assert.throws(() => method._execute({}, { text: 1 }), Match.Error);
    assert.deepEqual(method.validate.only({}), {});
    assert.throws(() => method.validate.only({ text: 1 }), Match.Error);
  }));

  it('uses a shaped schema as it is', () => withEasySchema(easy => {
    const shaped = mark({ text: String }, { shaped: true });
    unitMethod({ schema: shaped });
    assert.deepEqual(easy.calls.map(call => call[0]), ['shape']);
    assert.strictEqual(easy.calls[0][1], shaped);
  }));

  it('narrows a collection schema to the keys run destructures', () => withEasySchema(easy => {
    const run = withParams(args => args, ['text']);
    const method = unitMethod({ schema: todosSchema(), run });
    assert.deepEqual(easy.calls[0], ['_getParams', run]);
    assert.deepEqual(easy.calls[1], ['pick', ['text']]);
    assert.deepEqual(method._execute({}, { text: 'a' }), { text: 'a' });
    assert.throws(() => method._execute({}, { done: true }), Match.Error);
  }));

  it('reads the destructured keys itself when _getParams finds none', () => withEasySchema(() => {
    // Built at runtime so the source stays untranspiled, like server code on Meteor 3
    for (const [run, keys] of [
      [new Function('{ _id, text }', 'return { _id, text };'), ['_id', 'text']],
      [new Function('{ done: isDone = false, text, ...rest }', 'return [isDone, text, rest];'),
        ['done', 'text']],
    ]) {
      const method = unitMethod({ schema: todosSchema(), run });
      const args = Object.fromEntries(keys.map(key => [key, key === 'done' ? true : 'a']));
      assert.doesNotThrow(() => method.validate(args));
      assert.throws(() => method.validate({ ...args, other: 1 }), Match.Error);
    }
  }));

  it('requires an explicit schema when the keys cannot be read', () => withEasySchema(() => {
    for (const run of [args => args, function () {}.bind(null)]) {
      assert.throws(() => unitMethod({ name: 'unreadable', schema: todosSchema(), run }),
        /Cannot tell which keys method 'unreadable' destructures/);
    }
  }));

  it('narrows a collection schema to the first step of a pipe', () => withEasySchema(easy => {
    const first = withParams(({ done }) => done, ['done']);
    createMethod({ name: 'easyPipe', connection: { methods() {} }, schema: todosSchema() })
      .pipe(first, done => !done);
    assert.deepEqual(easy.calls[0], ['_getParams', first]);
  }));

  it('leaves other schemas alone', () => withEasySchema(easy => {
    unitMethod({ schema: z.object({ text: z.string() }) });
    assert.equal(unitMethod({ schema: String, run: args => args })._execute({}, 'a'), 'a');
    assert.isEmpty(easy.calls);
  }));

  describe('attachMethods', () => {
    const collection = () => ({ _name: `easy${Random.id()}`, schema: todosSchema() });

    it('validates with the part of the collection schema a function destructures', async () => {
      await withEasySchema(async easy => {
        const add = withParams(({ text }) => text, ['text']);
        const todos = attachMethods(collection(), { add });
        assert.deepEqual(easy.calls[0], ['_getParams', add]);
        assert.equal(await todos.add.call({}, { text: 'a' }), 'a');
        assert.throws(() => todos.add.method.validate({ text: 'a', done: true }), Match.Error);
      });
    });

    it('keeps schemas and validators given explicitly', async () => {
      await withEasySchema(async easy => {
        const validate = () => {};
        const todos = attachMethods(collection(), {
          withSchema: schema(String)(text => text),
          noArgs: () => 'none',
        }, {});
        const withValidate = attachMethods(collection(), { ok: text => text }, { validate });
        assert.equal(todos.withSchema.method.schema, String);
        assert.isUndefined(todos.noArgs.method.schema);
        assert.isUndefined(withValidate.ok.method.schema);
        assert.notInclude(easy.calls.map(call => call[0]), '_getParams');
      });
    });
  });

  it('is not used once removed', () => {
    assert.notProperty(Package, 'jam:easy-schema');
    const method = new ValidatedMethod({
      name: 'withoutEasySchema',
      connection: { methods() {} },
      schema: { text: String },
      run: args => args,
    });
    assert.throws(() => method._execute({}, { text: 1 }), Match.Error);
  });
});
