# mdg:validated-method

### Define Meteor methods in a structured way, with mixins

```js
// Method definition
const method = new ValidatedMethod({
  name, // DDP method name
  mixins, // Method extensions
  validate, // argument validation, or:
  schema, // a check() pattern, zod or SimpleSchema schema (added in 3.0.0)
  before, // hooks around run (added in 3.0.0)
  after,
  open, // true if logged-out users may call it (added in 3.0.0)
  serverOnly, // true to skip the client simulation (added in 3.0.0)
  rateLimit, // { limit, interval } (added in 3.0.0)
  applyOptions, // options passed to Meteor.apply
  run // Method body
});

// Method call
method.call({ arg1, arg2 });

// Method callAsync added in 1.3.0
method.callAsync({ arg1, arg2 }); 
//      ˆˆˆˆˆ not callback based, returns a Promise.

// A method you call directly, returns a Promise (added in 3.0.0)
const add = createMethod({ name, schema, run });
await add({ arg1, arg2 });
```

This is a simple wrapper package for `Meteor.methods`. The need for such a package came
when the Meteor Guide was being written and we realized there was a lot of best-practices
boilerplate around methods that could be easily abstracted away.

> Note: this package requires Meteor 2.3 or newer. `callAsync` and the functions returned by
> `createMethod` require Meteor 2.8 or newer.

> **Since 3.0.0, methods require a logged-in user** unless they set `open: true`. See
> [Requiring a logged-in user](#requiring-a-logged-in-user).

### Benefits of ValidatedMethod

1. Have an object that represents your method. Refer to it through JavaScript scope rather than
by a magic string name.
1. Built-in validation of arguments through `aldeed:simple-schema`, or roll your own argument validation.
1. Easily call your method from tests or server-side code, passing in any user ID you want. No need for [two-tiered methods](https://www.discovermeteor.com/blog/meteor-pattern-two-tiered-methods/) anymore!
1. [Throw errors from the client-side method simulation](#validation-and-throwstubexceptions) to prevent execution of the server-side
method - this means you can do complex client-side validation in the body on the client, and not
waste server-side resources.
1. Get the return value of the stub by default, to take advantage of [consistent ID generation](#id-generation-and-returnstubvalue). This
way you can implement a custom insert method with optimistic UI.
1. Install Method extensions via mixins.
1. Validate with a `schema`, run `before` and `after` hooks, rate limit, and skip the client
simulation with built-in options. Most of these come from
[jam:method](https://github.com/jamauro/method), see [Coming from jam:method](#coming-from-jammethod).

See extensive code samples in the [Todos example app](https://github.com/meteor/todos).

### Defining a method

#### Using SimpleSchema

Let's examine a method from the new [Todos example app](https://github.com/meteor/todos/blob/b890fc2ac8846051031370035421893fa4145b86/packages/lists/methods.js#L17) which makes a list private and takes the `listId` as an argument. The method also does permissions checks based on the currently logged-in user. Note this code uses new [ES2015 JavaScript syntax features](http://info.meteor.com/blog/es2015-get-started).

```js
// Export your method from this module
export const makePrivate = new ValidatedMethod({
  // The name of the method, sent over the wire. Same as the key provided
  // when calling Meteor.methods
  name: 'Lists.methods.makePrivate',

  // Validation function for the arguments. Only keyword arguments are accepted,
  // so the arguments are an object rather than an array. The SimpleSchema validator
  // throws a ValidationError from the mdg:validation-error package if the args don't
  // match the schema
  validate: new SimpleSchema({
    listId: { type: String }
  }).validator(),

  // This is optional, but you can use this to pass options into Meteor.apply every
  // time this method is called.  This can be used, for instance, to ask meteor not
  // to retry this method if it fails.
  applyOptions: {
    noRetry: true,
  },

  // This is the body of the method. Use ES2015 object destructuring to get
  // the keyword arguments
  run({ listId }) {
    // `this` is the same method invocation object you normally get inside
    // Meteor.methods
    if (!this.userId) {
      // Throw errors with a specific error code
      throw new Meteor.Error('Lists.methods.makePrivate.notLoggedIn',
        'Must be logged in to make private lists.');
    }

    const list = Lists.findOne(listId);

    if (list.isLastPublicList()) {
      throw new Meteor.Error('Lists.methods.makePrivate.lastPublicList',
        'Cannot make the last public list private.');
    }

    Lists.update(listId, {
      $set: { userId: this.userId }
    });

    Lists.userIdDenormalizer.set(listId, this.userId);
  }
});
```

The `validator` function called in the example requires SimpleSchema version 1.4+.
With SimpleSchema 3 the validator is async; see [Async validation](#async-validation).

Be aware that by default the `validator` function does not [clean](https://github.com/aldeed/meteor-simple-schema#cleaning-data)
the method parameters before checking them. This behavior differs from that of
`aldeed:collection2`, which always cleans the input data before inserts, updates,
or upserts.

If you want the validator to clean its inputs before checking, make sure to pass
the `{ clean: true }` option to the `validator` function:

```js
  validate: new SimpleSchema({
    listId: { type: String }
  }).validator({ clean: true }),
```

#### Using your own argument validation function

If `aldeed:simple-schema` doesn't work for your validation needs, just define a custom `validate`
method that throws a [`ValidationError`](https://github.com/meteor/validation-error) instead:

```js
const method = new ValidatedMethod({
  name: 'methodName',

  validate({ myArgument }) {
    const errors = [];

    if (myArgument % 2 !== 0) {
      errors.push({
        name: 'myArgument',
        type: 'not-even',
        details: {
          value: myArgument
        }
      });
    }

    if (errors.length) {
      throw new ValidationError(errors);
    }
  },

  // ...
});
```

#### Using `check` to validate arguments

You can use `check` in your validate function if you don't want to pass `ValidationError` objects to the client, like so:

```js
const method = new ValidatedMethod({
  name: 'methodName',

  validate(args) {
    check(args, {
      myArgument: String
    });
  },

  // ...
});
```

#### Using the schema option

Instead of a `validate` function, you can pass a `schema`. It can be a `check` pattern, a
[zod](https://zod.dev) schema, or a SimpleSchema instance:

```js
const setDone = new ValidatedMethod({
  name: 'todos.setDone',
  schema: { _id: String, done: Boolean }, // check pattern
  // schema: z.object({ _id: z.string(), done: z.boolean() }), // zod
  // schema: new SimpleSchema({ _id: String, done: Boolean }), // SimpleSchema
  run({ _id, done }) {
    // ...
  },
});
```

`run` receives the arguments as the schema returns them, so zod transforms and defaults apply.
Use `method.validate(args)` to validate without running the method, and
`method.validate.only(args)` to validate only the keys you pass, for example a single form field.
SimpleSchema 3 validates asynchronously, see [Async validation](#async-validation).

When a method has both, `validate` wins over `schema`, so mixins that build `validate` from a
`schema` option, like the [schemaMixin](#mixins) below, keep working.

#### Async validation

`validate` may return a promise, for example when it is an `async` function or a
SimpleSchema 3 validator (`aldeed:simple-schema@3` or `simpl-schema@3`, whose
`validator()` is async). `run` is only called once the promise resolves, and a
rejection reaches the caller like any other validation error.

```js
const method = new ValidatedMethod({
  name: 'methodName',
  // SimpleSchema 3: the validator returns a promise
  validate: new SimpleSchema({ listId: { type: String } }).validator(),
  run({ listId }) {
    // ...
  },
});

await method.callAsync({ listId });
```

Prefer `callAsync` for such methods. On the client, Meteor cannot wait for an async
simulation started by `call`, so `call` detects async validation on its first use and
from then on routes the method through `callAsync`. This keeps
[throwStubExceptions](#validation-and-throwstubexceptions) working: invalid arguments
are rejected on the client without calling the server. The callback still receives
the error or the server result. Without a callback, `call` returns a promise instead
of the simulation's return value. The first call runs the client-side validation twice.

This needs Meteor 2.8 or newer and `throwStubExceptions` enabled, which is the
default. Otherwise, and when the method is invoked through `Meteor.call` directly,
Meteor's default behavior applies: the server validates the arguments, and Meteor
logs a warning about the async simulation.

#### Requiring a logged-in user

Since 3.0.0, a method throws `Meteor.Error('logged-out')` when there is no logged-in user, before
validating its arguments. Set `open: true` on methods anyone may call:

```js
const signUp = new ValidatedMethod({
  name: 'users.signUp',
  open: true,
  // ...
});
```

This also applies to calls from server code outside a method, which have no user. To test a
method, pass a `userId` in the context, see [method#_execute](#method_executecontext-object-args-object).
To keep the behavior of earlier versions, make every method open and require a user where needed
with `open: false`:

```js
ValidatedMethod.configure({ open: true });
```

#### Before and after hooks

`before` and `after` take a function or an array of functions. `before` hooks run after
validation, with the arguments; `after` hooks run after `run`, with its result. Hooks run with the
method invocation as `this`, can be async, and pass their input on: they can throw, but they
cannot change the arguments or the result.

```js
async function checkOwnership({ _id }) {
  const todo = await Todos.findOneAsync(_id);
  if (todo.authorId !== this.userId) {
    throw new Meteor.Error('not-authorized');
  }
}

function log(result, context) {
  console.log(`${context.name} returned`, result);
}

const setDone = new ValidatedMethod({
  name: 'todos.setDone',
  schema: { _id: String, done: Boolean },
  before: checkOwnership,
  after: log,
  run({ _id, done }) {
    return Todos.updateAsync(_id, { $set: { done } });
  },
});
```

Hooks and `run` get a context as their second argument, with the method `name`, the validated
`originalInput`, and `onResult(callback)` and `onError(callback)` to observe the outcome. An
`onError` callback may return another error to throw instead.

[Global hooks](#configuring) run around every method's own hooks.

#### Server-only methods

`serverOnly: true` skips the client simulation: the method is not defined on the client, and calls
go straight to the server. The method's code is still sent to the client unless you import it from
[secret server code](#secret-server-code), for example with `await import()` inside `run`.

#### Rate limiting

`rateLimit: { limit, interval }` allows `limit` calls per `interval` milliseconds for each user,
connection and client address, through
[DDPRateLimiter](https://docs.meteor.com/api/methods.html#ddpratelimiter).

#### Skipping argument validation

If your method does not need argument validation, perhaps because it does not take any arguments, you can use `validate: null` to skip argument validation.

#### Defining a method on a non-default connection

You can define a method on a non-default DDP connection by passing an extra `connection` option to the constructor.

#### Options to Meteor.apply

The validated method, when called, executes itself via `Meteor.apply`.  The `apply` method also takes a few [options](http://docs.meteor.com/#/full/meteor_apply) which can be used to alter the way Meteor handles the method. If you want to use those options you can supply them to the validated method when it is created, using the `applyOptions` member.  Pass it an object that will be used with `Meteor.apply`.

By default, `ValidatedMethod` uses the following options:

```js
{
  // Make it possible to get the ID of an inserted item
  returnStubValue: true,

  // Don't call the server method if the client stub throws an error, so that we don't end
  // up doing validations twice
  throwStubExceptions: true,
};
```

Other options you might be interested in passing are:

- `noRetry: true` This will stop the method from retrying if your client disconnects and reconnects.
- `onResultReceived: (result) => { ... }` A callback to call when the return value is sent from the server. This actually happens before the regular Method callback fires, you can read more [details about the Method lifecycle in the Meteor Guide](http://guide.meteor.com/methods.html#call-lifecycle).

#### Configuring

`ValidatedMethod.configure(options)`, also exported as `configure`, sets package-wide defaults.
Call it in code that runs on the client and the server.

```js
import { configure } from 'meteor/mdg:validated-method';

configure({
  before: [], // hooks to run before every method's own before hooks
  after: [], // hooks to run after every method's own after hooks
  open: false, // true to let logged-out users call methods that do not set open
  loggedOutError: new Meteor.Error('logged-out', 'You must be logged in'),
  serverOnly: false, // true to skip the client simulation for methods created afterwards
  applyOptions: {}, // merged into the applyOptions of methods created afterwards
});
```

`ValidatedMethod.config` holds the current values.

#### Secret server code

If you want to keep some of your method code secret on the server, check out [Served Files](http://guide.meteor.com/security.html#served-files) from the Meteor Guide.

### Using a ValidatedMethod

#### method#call(args: Object)

Call a method like so:

```js
import {
  makePrivate,
} from '/imports/api/lists/methods';

makePrivate.call({
  listId: list._id
}, (err, res) => {
  if (err) {
    handleError(err.error);
  }

  doSomethingWithResult(res);
});
```

The return value of the server-side method is available as the second argument of the method
callback. For methods with async validation, see [Async validation](#async-validation).

#### method#callAsync(args: Object)

Returns a promise for the return value of the server-side method:

```js
const result = await makePrivate.callAsync({
  listId: list._id
});
```

On the client, errors thrown by the simulation reject the promise and the server is not
called. `callAsync` requires Meteor 2.8 or newer; on older releases the promise rejects.

On Meteor 3, the promise also has `stubPromise`, for the result of the client simulation, and
`serverPromise`, for the server's result. Use them to act before the server confirms, for example
with the ID of an inserted document:

```js
const { stubPromise, serverPromise } = insert.callAsync({ text });
const todoId = await stubPromise;
router.go(`/todos/${todoId}`);

await serverPromise.catch(() => {
  // The server rejected the insert, undo what you did above
  router.go('/');
});
```

#### method#\_execute(context: Object, args: Object)

Call this from your test code to simulate calling a method on behalf of a particular user:

```js
it('only makes the list public if you made it private', () => {
  // Set up method arguments and context
  const context = { userId };
  const args = { listId };

  makePrivate._execute(context, args);

  const otherUserContext = { userId: Random.id() };

  assert.throws(() => {
    makePublic._execute(otherUserContext, args);
  }, Meteor.Error, /Lists.methods.makePublic.accessDenied/);

  // Make sure things are still private
  assertListAndTodoArePrivate();
});
```

### createMethod

`createMethod` creates a `ValidatedMethod` and returns a function that calls it, like `callAsync`:

```js
import { createMethod } from 'meteor/mdg:validated-method';

export const setDone = createMethod({
  name: 'todos.setDone',
  schema: { _id: String, done: Boolean },
  run({ _id, done }) {
    return Todos.updateAsync(_id, { $set: { done } });
  },
});

await setDone({ _id, done: true });
```

It takes the same options as `ValidatedMethod`, with a few differences:

- It needs a `schema` or a `validate` function, but not both, unless the body takes no
  arguments.
- The return value of `validate` is ignored.
- `options` is accepted as another name for `applyOptions`.

The returned function also has:

- `validate(args)` and `validate.only(args)`, to validate without running the method.
- `call(context, args)`, to run the method body with a context such as `{ userId }` in tests. It
  returns a promise.
- `method`, the `ValidatedMethod`.

#### Piping functions

Without `run`, `createMethod` returns an object with `pipe`. Each function gets the previous
function's result, or the previous value when it returns `undefined`:

```js
export const create = createMethod({
  name: 'todos.create',
  schema: { text: String },
}).pipe(
  checkQuota,
  insertTodo,
  sendNotification
);
```

#### Creating methods from functions

`createMethod(name, fn)` creates a method from a function. Wrap the function to set options:
`schema(value)`, `server` (sets `serverOnly`), `open` and `close` (sets `open: false`):

```js
import { createMethod, schema, server } from 'meteor/mdg:validated-method';

const fetchGifs = async ({ searchTerm, limit }) => { /* ... */ };

export const getGifs = createMethod('gifs.fetch',
  server(schema({ searchTerm: String, limit: Number })(fetchGifs)));
```

The name is required: minifiers rename functions, so a name taken from the function would differ
between the client and the server.

#### Attaching methods to a collection

`attachMethods(collection, methods, options)` creates a method named `<collection>.<key>` for each
function in `methods` and sets it on the collection:

```js
import { Mongo } from 'meteor/mongo';
import { attachMethods } from 'meteor/mdg:validated-method';
import * as methods from './methods';

export const Todos = attachMethods(new Mongo.Collection('todos'), methods);

await Todos.setDone({ _id, done: true }); // calls 'todos.setDone'
```

Functions returned by `createMethod` keep their name. `options` apply to every created method, and
options set with `schema`, `server`, `open` or `close` take precedence. Names the collection already
uses, such as `insert`, are refused. Pass a promise, such as `import('./methods')`, to keep the
methods' code out of the initial client bundle; they are attached once it resolves.

### jam:easy-schema and jam:offline

When your app uses [jam:easy-schema](https://github.com/jamauro/easy-schema), object schemas are
validated with its `check`. A collection's schema, such as `Todos.schema`, is narrowed to the keys
that `run` destructures, and `attachMethods` gives functions without a schema the part of
`collection.schema` they destructure:

```js
export const setDone = async ({ _id, done }) => {
  // validated against _id and done from Todos.schema
};
```

Nested destructuring is not supported; pass a schema explicitly then.

When your app uses [jam:offline](https://github.com/jamauro/offline) with `autoSync`, calls made
while disconnected are queued for jam:offline to replay when the client reconnects.

### Coming from jam:method

Most of [jam:method](https://github.com/jamauro/method) is available here. Import from
`meteor/mdg:validated-method` instead of `meteor/jam:method`, and note these differences:

- Methods take a single argument object, like `ValidatedMethod`.
- `createMethod(fn)` needs a name: `createMethod(name, fn)`.
- `Mongo.Collection` is not changed: use `attachMethods(collection, methods)` instead of
  `new Mongo.Collection(name, { methods })` or `collection.attachMethods(methods)`.
- Hooks always pass their input on, also with `pipe`.
- There are no TypeScript declarations yet.

### Mixins

Every `ValidatedMethod` can optionally take an array of _mixins_. A mixin is simply a function that takes the options argument from the constructor, and returns a new object of options. For example, a mixin that enables a `schema` property and fills in `validate` for you would look like this:

```js
function schemaMixin(methodOptions) {
  methodOptions.validate = methodOptions.schema.validator();
  return methodOptions;
}
```

Then, you could use it like this:

```js
const methodWithSchemaMixin = new ValidatedMethod({
  name: 'methodWithSchemaMixin',
  mixins: [schemaMixin],
  schema: new SimpleSchema({
    int: { type: Number },
    string: { type: String },
  }),
  run() {
    return 'result';
  }
});
```

### Community mixins

If you write a helpful `ValidatedMethod` mixin, please file an issue or PR so that it can be listed here!

- [tunifight:loggedin-mixin](https://atmospherejs.com/tunifight/loggedin-mixin) : Simple mixin to check if the user is logged in before calling the `run` function.
- [didericis:permissions-mixin](https://atmospherejs.com/didericis/permissions-mixin) : A permissions mixin to use with mdg:validated-method package.
- [didericis:callpromise-mixin](https://atmospherejs.com/didericis/callpromise-mixin) : A mixin for the mdg:validated-method package that adds `callPromise`.
- [lacosta:method-hooks](https://atmospherejs.com/lacosta/method-hooks) : A mixin that adds before and after hooks
- [ziarno:restrict-mixin](https://atmospherejs.com/ziarno/restrict-mixin) : A mixin to throw errors if condition pass
- [ziarno:provide-mixin](https://atmospherejs.com/ziarno/provide-mixin) : A mixin to add arguments to the run function
- [rlivingston:simple-schema-mixin](https://atmospherejs.com/rlivingston/simple-schema-mixin) : A mixin to ease the use of SimpleSchema for validation.

### Ideas

- With a little bit of work, this package could be improved to allow easily generating a form from a method, based on the schema of the arguments it takes. We just need a way of specifying some of the arguments programmatically - for example, if you want to make a form to add a comment to a post, you need to pass the post ID somehow - you don't want to just have a text field called "Post ID".

### Discussion and in-depth info

#### Validation and throwStubExceptions

By default, using `Meteor.call` to call a Meteor method invokes the client-side simulation and the server-side implementation. If the simulation fails or throws an error, the server-side implementation happens anyway. However, we believe that it is likely that an error in the simulation is a good indicator that an error will happen on the server as well. For example, if there is a validation error in the arguments, or the user doesn't have adequate permissions to call that method, it's often easy to identify that ahead of time on the client.

If you already know the method will fail, why call it on the server at all? That's why this package turns on a [hidden option](https://forums.meteor.com/t/exception-handling-best-practices/4301) to `Meteor.apply` called `throwStubExceptions`.

With this option enabled, an error thrown by the client simulation will stop the server-side method from being called at all.

Watch out - while this behavior is good for conserving server resources in the case where you know the call will fail, you need to make sure the simulation doesn't throw errors in the case where the server call would have succeeded. This means that if you have some permission logic that relies on data only available on the server, you should wrap it in an `if (!this.isSimulation) { ... }` statement.

#### ID generation and returnStubValue

One big benefit of the built-in client-side `Collection#insert` call is that you can get the ID of
the newly inserted document on the client right away. This is sometimes listed as a benefit of
using allow/deny over custom defined methods. Not anymore!

For a while now, Meteor has had a [hard-to-find](https://forums.meteor.com/t/how-to-return-value-on-meteor-call-in-client/1277/9) option to `Meteor.apply` called `returnStubValue`. This lets you return a value from a client-side simulation, and use that value immediately on the client. Also, Meteor goes to great lengths to make sure that ID generation on the client and server is consistent. Now, it's easy to take advantage of this feature since this package enables `returnStubValue` by default.

Here's an example of how you could implement a custom insert method, taken from the [Todos example app](https://github.com/meteor/todos/blob/master/packages/lists/methods.js) we are working on for the Meteor Guide:

```js
const insert = new ValidatedMethod({
  name: 'Lists.methods.insert',
  validate: new SimpleSchema({}).validator(),
  run() {
    return Lists.insert({});
  }
});
```

You can get the ID generated by `insert` by reading the return value of `call`:

```js
import {
  insert,
} from '/imports/api/lists/methods';

// The return value of the stub is an ID generated on the client
const listId = insert.call((err) => {
  if (err) {
    // At this point, we have already redirected to the new list page, but
    // for some reason the list didn't get created. This should almost never
    // happen, but it's good to handle it anyway.
    FlowRouter.go('home');
    alert('Could not create list.');
  }
});

FlowRouter.go('listsShow', { _id: listId });
```

### Running tests

```shell
npm ci
npm run test # runs once
npm run test:watch # reruns on changes
```

### Package test coverage

Install the development tools and run the same package tests with manual
[Istanbul instrumentation](https://github.com/istanbuljs/istanbuljs/tree/main/packages/istanbul-lib-instrument):

```shell
npm ci
npm run test:coverage
```

The runner temporarily replaces `validated-method.js` with an instrumented
version, then runs
`meteor test-packages --once --driver-package meteortesting:mocha ./`.
The original is kept in `.coverage-backup/` and restored afterwards, also after
a failure or Ctrl+C; if a run is killed outright, the next run restores it first.
`package.js` always uses the original source. Test-only Mocha hooks save counters in `.nyc_output/`. The runner merges
the counters and writes `coverage/index.html`, `coverage/lcov.info`, and
`coverage/coverage-final.json`, with locations referring to the original source.
It preserves a failing test command's exit status.
Run only one coverage process at a time in this checkout.

For browser coverage, configure the test driver's browser support (for example,
`TEST_BROWSER_DRIVER=puppeteer npm run test:coverage` with Puppeteer available to
the driver). The client hook awaits transfer of its counters to the test server
before finishing. Without a browser, the runner explicitly reports server-only
coverage; client branches remain uncovered. With `TEST_BROWSER_DRIVER` set,
missing browser coverage fails the run, and a run that does not finish within
10 minutes is killed. Reports are also generated after
test failures if the hooks collected counters. Startup failures produce an error
instead of an empty coverage report.

### Credits

`createMethod`, hooks, the login requirement, the schema option and the jam:easy-schema and
jam:offline integrations follow [jam:method](https://github.com/jamauro/method) by John Mauro,
released under the MIT License.
