import { Meteor } from 'meteor/meteor';
import { Match } from 'meteor/check';
import { Random } from 'meteor/random';
import { attachMethods, createMethod, schema, close } from 'meteor/mdg:validated-method';
import { assert } from 'chai';
import { rejects, supportsAsyncMethods } from './helpers.js';

// Stands in for a Mongo.Collection, which would make the test run start MongoDB
class FakeCollection {
  constructor(name) {
    this._name = name;
  }

  find() {}

  insertAsync() {}
}

// Defined on client and server for the round trip test below
const AttachTodos = attachMethods(new FakeCollection('attachTodos'), {
  add: schema({ text: String })(function ({ text }) {
    return `${text} on the ${this.isSimulation ? 'client' : 'server'}`;
  }),
});

// Attached methods register on the default connection, so names must be unique
const fakeCollection = () => new FakeCollection(`attach${Random.id()}`);

describe('attachMethods', () => {
  it('creates a method per function, named after the collection', async () => {
    const collection = fakeCollection();
    const returned = attachMethods(collection, {
      echo: schema({ text: String })(args => args),
      async whoAmI() { return this.userId; },
    });
    assert.strictEqual(returned, collection);
    assert.equal(collection.echo.method.name, `${collection._name}.echo`);
    assert.equal(collection.whoAmI.method.name, `${collection._name}.whoAmI`);
    assert.deepEqual(await collection.echo.call({}, { text: 'a' }), { text: 'a' });
    assert.instanceOf(await rejects(() => collection.echo.call({}, { text: 1 })), Match.Error);
    assert.equal(await collection.whoAmI.call({ userId: 'user' }), 'user');
  });

  it('applies options to every method, below the function options', async () => {
    const calls = [];
    const collection = fakeCollection();
    attachMethods(collection, {
      first: () => 'first',
      second: close(() => 'second'),
    }, { open: true, before: () => calls.push('before') });
    assert.isTrue(collection.first.method.open);
    assert.isFalse(collection.second.method.open);
    assert.equal(await collection.first.call({}), 'first');
    assert.deepEqual(calls, ['before']);
  });

  it('attaches methods from createMethod as they are', () => {
    const created = createMethod({ name: `created${Random.id()}`, run() {} });
    const collection = attachMethods(fakeCollection(), { created });
    assert.strictEqual(collection.created, created);
  });

  it('attaches a promise of methods once it resolves', async () => {
    const collection = fakeCollection();
    const result = attachMethods(collection, Promise.resolve({ later: () => 'later' }));
    assert.notProperty(collection, 'later');
    assert.strictEqual(await result, collection);
    assert.equal(await collection.later.call({}), 'later');
  });

  it('refuses names the collection already uses, without attaching any', () => {
    // Own and inherited properties
    for (const name of ['_name', 'find', 'insertAsync', 'constructor']) {
      const collection = fakeCollection();
      assert.throws(() => attachMethods(collection, { ok() {}, [name]() {} }),
        new RegExp(`Cannot attach method '${name}'`));
      assert.notProperty(collection, 'ok');
    }
  });

  it('rejects invalid arguments', () => {
    // Local collections have no name
    assert.throws(() => attachMethods(new FakeCollection(null), { a() {} }), Match.Error);
    assert.throws(() => attachMethods(fakeCollection(), null), Match.Error);
    assert.throws(() => attachMethods(fakeCollection(), { notAFunction: 1 }), Match.Error);
    assert.throws(() => attachMethods(fakeCollection(), {}, 'options'), Match.Error);
  });

  if (Meteor.isClient && supportsAsyncMethods) {
    it('calls the attached method on the server', async () => {
      assert.equal(await AttachTodos.add({ text: 'todo' }), 'todo on the server');
    });
  }
});
