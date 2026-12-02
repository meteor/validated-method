import { ValidatedMethod } from 'meteor/mdg:validated-method';
import { assert } from 'chai';

// The package configuration before any test changes it
export const defaultConfig = { ...ValidatedMethod.config };

// 2.x releases < 2.8 do not support async methods
export const supportsAsyncMethods =
  typeof Meteor.callAsync === 'function' &&
  typeof Meteor.applyAsync === 'function';

// A method on a connection that registers nothing, so tests can create as
// many methods with the same name as they need and call `_execute` directly
export function unitMethod(options = {}) {
  return new ValidatedMethod({
    name: 'unitMethod',
    connection: { methods() {} },
    // A schema provides validate
    ...(options.schema === undefined && { validate: null }),
    run() {},
    ...options,
  });
}

// Resolves to the error, after checking it against an error object or a
// message pattern
export async function rejects(invoke, expected) {
  let caught;
  try {
    await invoke();
  } catch (error) {
    caught = error;
  }
  assert.exists(caught, 'Should have thrown');
  if (expected instanceof RegExp) {
    assert.match(caught.message, expected);
  } else if (expected) {
    assert.strictEqual(caught, expected);
  }
  return caught;
}

// Runs fn with a changed package configuration and restores it afterwards
export async function withConfig(changes, fn) {
  const saved = { ...ValidatedMethod.config };
  ValidatedMethod.configure(changes);
  try {
    return await fn();
  } finally {
    ValidatedMethod.configure(saved);
  }
}
