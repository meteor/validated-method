# Change log

## 3.0.0

Adds most of [jam:method](https://github.com/jamauro/method)'s features.

- **Breaking:** methods require a logged-in user and throw `Meteor.Error('logged-out')`
  otherwise, also when called from server code outside a method. Set `open: true` on a method,
  or call `ValidatedMethod.configure({ open: true })` to keep the previous behavior.
- `schema` option: validate with a `check` pattern, a zod schema or a SimpleSchema instance.
  `run` receives the parsed arguments, and `method.validate.only(args)` validates a subset.
- `before` and `after` hooks, with a context that has `onResult` and `onError`.
- `serverOnly` and `rateLimit` options.
- `ValidatedMethod.configure` (also exported as `configure`) for global hooks, `open`,
  `loggedOutError`, `serverOnly` and default `applyOptions`.
- `createMethod` returns a function that calls the method, with `.pipe`, `.validate` and
  `.call(context, args)`. `createMethod(name, fn)` works with the `schema`, `server`, `open`
  and `close` wrappers, and `Methods` is exported for code written for jam:method.
- `attachMethods(collection, methods)` makes methods callable as `Todos.setDone(args)`.
- On Meteor 3, the promise from client `callAsync` has `stubPromise` and `serverPromise`.
- Integrates with jam:easy-schema and jam:offline when the app uses them.
- Fixed: `callAsync` no longer changes the method's `applyOptions` for later `call`s.
- The package now uses `ddp-rate-limiter` on the server.

## 2.0.0

- **Breaking:** requires Meteor 2.3 or newer; Meteor 1.x is no longer supported.
- `validate` may return a promise, so async validators such as SimpleSchema 3's
  `validator()` are supported. `run` waits for validation to finish.
  [PR #96](https://github.com/meteor/validated-method/pull/96)
- On the client, `call` routes methods with async validation through `callAsync`,
  so validation errors still stop the server call. Without a callback, `call`
  then returns a promise.
- `callAsync` rejects instead of throwing when async methods are unavailable
  (Meteor older than 2.8, or a connection without `applyAsync`).
- The test suite runs on `meteortesting:mocha` with coverage, and CI covers
  Meteor 2.3 to 3.6.

## 1.3.0

- Added `callAsync` as the counter part for `Meteor.callAsync` 
more can be seen in the [PR](https://github.com/meteor/validated-method/pull/92)

## 1.2.0

- Remove underscore and modernize
- Add direct check for Connection object and remove the check from the check call.

## 1.1.0

- Allow overriding default `Meteor.apply` options via `applyOptions` option. [#46](https://github.com/meteor/validated-method/pull/46)

## 1.0.2

- Relax `versionsFrom` constraint so that it works with 1.3 beta 16. [#42](https://github.com/meteor/validated-method/issues/42)

## 1.0.1

- Added error handling when a mixin doesn't return any options, thanks to [PR #24](https://github.com/meteor/validated-method/pull/24).

## 1.0.0

- Added mixins, which are functions that transform incoming Method options.

## 0.2.3

- `this.name` is now accessible if the Method is called via `_execute`.

## 0.2.2

- You can now access the Method name through `this.name` inside `run()`.

## 0.2.1

- Throw errors if a callback is not passed, just like normal Methods do.

## 0.2.0

- Renamed from `mdg:method` to `mdg:validated-method` and `Method` to `ValidatedMethod`
- Removed `schema` option, the way to use SimpleSchema now is by passing `SimpleSchema#validator()` into the `validate` option
- Added a special meaning to `validate: null` to allow people to intentionally skip validation if they need to, for example when a method has no arguments

## 0.1.0

Initial version
