import { check, Match } from 'meteor/check';

// checked per call, so environments without async methods can be simulated in tests
const supportsAsyncMethods = () =>
    typeof Meteor.callAsync === 'function' &&
    typeof Meteor.applyAsync === 'function';

const canCallAsync = method =>
  supportsAsyncMethods() && typeof method.connection.applyAsync === 'function';

// Thrown from a client stub started by call() when validate returns a promise.
// Meteor's client `apply` cannot wait for an async stub, so call() catches this
// and retries through callAsync, which awaits validation before calling the server.
const asyncValidationInCallStub = new Error(
  'validate returned a promise inside a call() stub; retrying with callAsync');

// With jam:offline syncing automatically (a weak dependency), calls made
// while disconnected are also queued for it to replay, so Meteor must not
// resend them itself
function offlineApplyOptions(method, args, applyOptions) {
  const jamOffline = Meteor.isClient && Package['jam:offline'];
  if (!jamOffline?.Offline?.config?.autoSync) return applyOptions;
  const { connection } = method;
  const status = typeof connection.status === 'function' ? connection.status() : Meteor.status();
  if (status.connected) return applyOptions;
  Promise.resolve(jamOffline.queueMethod(method.name, args))
    .catch(error => Meteor._debug(`jam:offline could not queue method '${method.name}'`, error));
  return { ...applyOptions, noRetry: true };
}

function callAsyncWithCallback(method, args, callback) {
  const promise = method.callAsync(args);
  if (!callback) {
    return promise;
  }
  promise.then(result => callback(undefined, result), callback);
  return undefined;
}

const isThenable = value => typeof value?.then === 'function';

// Continues synchronously unless the value is a promise, so methods without
// async steps still return their result directly, as call() stubs expect.
const andThen = (value, fn) => (isThenable(value) ? Promise.resolve(value).then(fn) : fn(value));

const toArray = value => {
  if (Array.isArray(value)) return value;
  return value ? [value] : [];
};

const hooksPattern = Match.Optional(Match.OneOf(Function, [Function]));

const isPlainObject = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

// The part of an object pattern that covers the given keys. Keys missing
// from the pattern stay out, so check() still rejects them.
const pickPattern = (pattern, keys) => {
  if (!isPlainObject(pattern)) return pattern;
  const picked = {};
  keys.filter(key => key in pattern).forEach(key => { picked[key] = pattern[key]; });
  return picked;
};

// Optional integration, see package.js
const easySchema = () => Package['jam:easy-schema'];

// The steps of a run function built by createMethod().pipe()
const pipelineSteps = Symbol('pipelineSteps');

// jam:easy-schema marks the schemas it has shaped, and collection schemas also
// carry the collection name
const easySchemaMeta = schema => Object.getOwnPropertySymbols(schema)
  .map(symbol => schema[symbol])
  .find(value => value?.shaped) || {};

// The keys a function destructures from its first parameter, such as
// ['_id', 'text'] for `async setText({ _id, text })`. Nested patterns are not
// supported.
const destructuredKeys = fn => {
  const match = Function.prototype.toString.call(fn).match(/^[^(]*\(\s*\{([^}]*)\}/);
  if (!match) return [];
  return match[1].split(',')
    .map(part => part.trim().split(/[\s:=]/)[0])
    .filter(key => key && !key.startsWith('...'));
};

// jam:easy-schema reads the keys from the transpiled source, which fails for
// untranspiled server code on Meteor 3, so the source is read directly then
function paramsOf(easy, fn, methodName) {
  const fromEasySchema = easy._getParams(fn);
  const params = fromEasySchema.length ? fromEasySchema : destructuredKeys(fn);
  if (!params.length) {
    throw new Error(`Cannot tell which keys method '${methodName}' destructures from its `
      + 'arguments to pick them from the collection schema; pass a schema explicitly');
  }
  return params;
}

// Validates object schemas with jam:easy-schema's check, as jam:method does.
// A collection's schema is narrowed to the keys run destructures.
function easySchemaValidator(easy, schema, run, methodName) {
  const { name, shaped } = easySchemaMeta(schema);
  let pattern = schema;
  // A pipeline's input goes to its first step
  const receiver = run && (run[pipelineSteps] ? run[pipelineSteps][0] : run);
  if (!shaped) pattern = easy.shape(schema);
  else if (name && receiver) pattern = easy.pick(schema, paramsOf(easy, receiver, methodName));
  const partial = easy.shape(pattern, { optionalize: true });
  const validate = data => {
    easy.check(data, pattern);
    return data;
  };
  validate.only = data => {
    easy.check(data, partial);
    return data;
  };
  return validate;
}

// Builds validate from a schema: a zod-like schema (parse), a SimpleSchema
// (validate) or a check() pattern. It resolves to the arguments run gets, so
// zod transforms and defaults apply. validate.only checks just the keys given.
function schemaValidator(schema, run, methodName) {
  const easy = easySchema();
  if (easy && isPlainObject(schema)) {
    return easySchemaValidator(easy, schema, run, methodName);
  }

  // Plain objects are check() patterns, even with a `parse` or `validate` key
  const isInstance = !isPlainObject(schema);
  let validate;
  if (isInstance && typeof schema.parse === 'function') {
    validate = data => schema.parse(data);
    validate.only = data => (typeof schema.partial === 'function' ? schema.partial() : schema)
      .parse(data);
  } else if (isInstance && typeof schema.validate === 'function') {
    // SimpleSchema 3 validates asynchronously
    validate = data => andThen(schema.validate(data), () => data);
    validate.only = data => andThen(schema.pick(...Object.keys(data)).validate(data), () => data);
  } else {
    validate = data => {
      check(data, schema);
      return data;
    };
    validate.only = data => {
      check(data, pickPattern(schema, Object.keys(Object(data))));
      return data;
    };
  }
  return validate;
}

// Package-wide defaults, changed with ValidatedMethod.configure()
const config = {
  // run before / after every method
  before: [],
  after: [],
  // merged into the applyOptions of methods created afterwards
  applyOptions: {},
  // methods require a logged-in user unless they set `open: true`
  open: false,
  loggedOutError: new Meteor.Error('logged-out', 'You must be logged in'),
  // methods created afterwards skip the client simulation
  serverOnly: false,
};

export function configure(options) {
  check(options, {
    before: hooksPattern,
    after: hooksPattern,
    applyOptions: Match.Optional(Object),
    // jam:method's name for applyOptions
    options: Match.Optional(Object),
    open: Match.Optional(Boolean),
    loggedOutError: Match.Optional(Match.Where(error => error instanceof Error)),
    serverOnly: Match.Optional(Boolean),
  });
  const { options: aliasedApplyOptions, ...rest } = options;
  return Object.assign(config, rest, aliasedApplyOptions && {
    applyOptions: { ...aliasedApplyOptions, ...rest.applyOptions },
  });
}

function failReturnFromValidate() {
  throw new Error(`Returning from validate doesn't do anything; \
perhaps you meant to throw an error?`);
}

const checkValidateResult = (result, args) => {
  if (typeof result !== 'undefined') {
    failReturnFromValidate();
  }
  return args;
};

export class ValidatedMethod {
  static configure(options) {
    return configure(options);
  }

  static get config() {
    return config;
  }

  constructor(options) {
    // Default to no mixins
    options.mixins = options.mixins || [];
    check(options.mixins, [Function]);
    check(options.name, String);
    options = applyMixins(options, options.mixins);

    if(options.connection) {
      // Make sure we have a valid connection object
      if(typeof options.connection !== 'object'
      || !options.connection.methods) throw new Error('Invalid connection type');
    } else {
      // connection argument defaults to Meteor, which is where Methods are defined on client and
      // server
      options.connection = Meteor;
    }

    // Allow validate: null shorthand for methods that take no arguments
    if (options.validate === null) {
      options.validate = function () {};
    }

    // A schema builds validate unless something else, such as a mixin,
    // already provided one
    const validatesWithSchema = options.validate === undefined && options.schema !== undefined;
    if (validatesWithSchema) {
      options.validate = schemaValidator(options.schema, options.run, options.name);
    }

    // If this is null/undefined, make it an empty object
    options.applyOptions = options.applyOptions || {};

    check(options, Match.ObjectIncluding({
      name: String,
      validate: Function,
      run: Function,
      mixins: [Function],
      applyOptions: Object,
      before: hooksPattern,
      after: hooksPattern,
      open: Match.Optional(Boolean),
      serverOnly: Match.Optional(Boolean),
      rateLimit: Match.Optional({ limit: Number, interval: Number }),
    }));

    const serverOnly = options.serverOnly ?? config.serverOnly;

    // Default options passed to Meteor.apply, can be overridden with applyOptions
    const defaultApplyOptions = {
      // Make it possible to get the ID of an inserted item
      returnStubValue: true,

      // Don't call the server method if the client stub throws an error, so that we don't end
      // up doing validations twice
      throwStubExceptions: true,
    };

    options.applyOptions = {
      ...defaultApplyOptions,
      ...config.applyOptions,
      ...options.applyOptions,
      // Without a simulation there is no stub value to return
      ...(serverOnly && { returnStubValue: false }),
    };

    // Attach all options to the ValidatedMethod instance
    Object.assign(this, options);
    this._validatesWithSchema = validatesWithSchema;
    this.serverOnly = serverOnly;

    if (this.rateLimit && Meteor.isServer) {
      // Counted per method, user, connection and client address
      const { DDPRateLimiter } = Package['ddp-rate-limiter'];
      this._rateLimitRuleId = DDPRateLimiter.addRule({
        type: 'method',
        name: this.name,
        userId: () => true,
        connectionId: () => true,
        clientAddress: () => true,
      }, this.rateLimit.limit, this.rateLimit.interval);
    }

    // A client without the method sends calls straight to the server
    if (serverOnly && Meteor.isClient) {
      return;
    }

    const method = this;
    this.connection.methods({
      [options.name](args) {
        // Silence audit-argument-checks since arguments are always checked when using this package
        check(args, Match.Any);
        const methodInvocation = this;

        return method._execute(methodInvocation, args);
      }
    });
  }

  call(args, callback) {
    // Accept calling with just a callback
    if ( typeof args === 'function' ) {
      callback = args;
      args = {};
    }

    // Async validation needs callAsync on the client. It is detected on the
    // first call and remembered, so later calls skip the synchronous stub.
    const canRetryAsync = Meteor.isClient &&
      canCallAsync(this) &&
      this.applyOptions.throwStubExceptions &&
      !DDP._CurrentMethodInvocation.get();
    if (canRetryAsync && this._validatesAsync) {
      return callAsyncWithCallback(this, args, callback);
    }

    const wasInCallStub = this._inCallStub;
    this._inCallStub = canRetryAsync;
    try {
      return this.connection.apply(this.name, [args],
        offlineApplyOptions(this, args, this.applyOptions), callback);
    } catch (err) {
      if (err !== asyncValidationInCallStub) {
        if (callback) {
          // Get errors from the stub in the same way as from the server-side method
          callback(err);
          return undefined;
        }
        // No callback passed, throw instead of silently failing; this is what
        // "normal" Methods do if you don't pass a callback.
        throw err;
      }
    } finally {
      this._inCallStub = wasInCallStub;
    }

    this._validatesAsync = true;
    return callAsyncWithCallback(this, args, callback);
  }

  callAsync(args) {
    // Report missing support as a rejection, like any other callAsync failure
    if (!canCallAsync(this)) {
      return Promise.reject(new Error(supportsAsyncMethods()
        ? `The connection of method '${this.name}' does not support applyAsync`
        : 'Async methods are not supported in this version of Meteor'));
    }
		//taken from the callAsync method internals which will use applyAsync with a isFromCallAsync param
		//which will flag methods as running on DDP
		//reset current method invocation and mark it as running
		if (Meteor.isClient) {
			DDP._CurrentMethodInvocation._set();
			DDP._CurrentMethodInvocation._setCallAsyncMethodRunning(true);

			let applyResult;
			const promise = new Promise((resolve, reject) => {
				const clientResultOrThenable = this.connection.applyAsync(
					this.name,
					[args],
					//ensure throwStubExceptions which we need in order
					//to catch client exceptions and re-throw them as promise rejections
					//mimic callAsync through isFromCallAsync
					//merge with this.applyOptions without changing them for later calls
					{
						...offlineApplyOptions(this, args, this.applyOptions),
						throwStubExceptions: true,
						isFromCallAsync: true,
					},
					(err, serverResult) => {
						//set the current invocation running to false as soon as server returned its
						//promise so that subsequent methods in .then's of the first method run in their
						//own context instead of thinking they are a stub for the first method
						//MethodOne.call(params)
						//.then(() => MethodTwo.call())
						//.catch(err => log(err));

						DDP._CurrentMethodInvocation._setCallAsyncMethodRunning(false);

						if (err) reject(err);
						resolve(serverResult);
					}
				),
				isThenable = clientResultOrThenable && typeof clientResultOrThenable.then === 'function';
				applyResult = clientResultOrThenable;

				//catch exceptions on the stub and re-route them to the promise wrapper
				if (isThenable) clientResultOrThenable.catch(err => reject(err));
			});

			// Meteor 3 also reports the simulation's result, for example to use an
			// inserted document's ID before the server confirms it
			const stubPromise = applyResult && applyResult.stubPromise;
			if (typeof stubPromise?.then === 'function') {
				promise.stubPromise = stubPromise;
				promise.serverPromise = promise.then(result => result);
				// Callers may use only one of them
				stubPromise.catch(() => {});
				promise.serverPromise.catch(() => {});
			}
			return promise;
		}

		//when called from server, just return the promise as returned by the method
		return this.connection.applyAsync(this.name, [args], this.applyOptions);
  }

  _execute(methodInvocation = {}, args) {
    // Add `this.name` to reference the Method name
    methodInvocation.name = this.name;

    const onResult = [];
    const onError = [];
    // Passed to hooks and run as their second argument
    const context = {
      originalInput: args,
      type: 'method',
      name: this.name,
      onResult(callback) { onResult.push(callback); },
      onError(callback) { onError.push(callback); },
    };
    // onError callbacks may replace the error by returning another one
    const fail = error => {
      throw onError.reduce((current, callback) => callback(current) ?? current, error);
    };
    const succeed = result => {
      onResult.forEach(callback => callback(result));
      return result;
    };

    let result;
    try {
      // Checked first, so logged-out callers learn nothing from validation errors
      if (!(this.open ?? config.open) && !methodInvocation.userId) {
        throw config.loggedOutError;
      }
      result = andThen(this._validateArgs(methodInvocation, args), input => {
        context.originalInput = input;
        return this._runPipeline(methodInvocation, input, context);
      });
    } catch (error) {
      return fail(error);
    }
    return isThenable(result) ? Promise.resolve(result).then(succeed, fail) : succeed(result);
  }

  // Resolves to the arguments that the hooks and run receive
  _validateArgs(methodInvocation, args) {
    const result = this.validate.call(methodInvocation, args);
    if (isThenable(result)) {
      if (this._inCallStub) {
        // The retry validates again, so this result is only discarded.
        Promise.resolve(result).catch(() => {});
        throw asyncValidationInCallStub;
      }
      return Promise.resolve(result).then(value => this._validatedArgs(value, args));
    }
    return this._validatedArgs(result, args);
  }

  _validatedArgs(validateResult, args) {
    // Schema validators return the parsed arguments
    return this._validatesWithSchema ? validateResult : checkValidateResult(validateResult, args);
  }

  // Global before hooks, the method's before hooks, run, the method's after
  // hooks, then global after hooks. Hooks get the same input as run (before)
  // or its result (after) and cannot change what the method returns.
  _runPipeline(methodInvocation, input, context) {
    const before = [...toArray(config.before), ...toArray(this.before)];
    const after = [...toArray(this.after), ...toArray(config.after)];
    let result;
    const steps = [
      ...before.map(hook => () => hook.call(methodInvocation, input, context)),
      () => andThen(this.run.call(methodInvocation, input, context), value => {
        result = value;
      }),
      ...after.map(hook => () => hook.call(methodInvocation, result, context)),
    ];
    const done = steps.reduce((previous, step) => andThen(previous, step), undefined);
    return andThen(done, () => result);
  }
}

// Marks the functions returned by createMethod
const createdMethod = Symbol('createdMethod');

// Each step gets the previous step's result; returning undefined passes the
// previous value on
const pipeline = steps => {
  const run = function (input, context) {
    return steps.reduce((previous, step) => andThen(previous, value =>
      andThen(step.call(this, value, context), result => (result === undefined ? value : result))
    ), input);
  };
  run[pipelineSteps] = steps;
  return run;
};

// createMethod validators may return anything, as in jam:method
const ignoreResult = validate => {
  const wrapped = function (args) {
    return andThen(validate.call(this, args), () => undefined);
  };
  wrapped.only = validate.only;
  return wrapped;
};

function toCallable(method) {
  // Calls the method like callAsync
  const callable = args => method.callAsync(args);
  Object.defineProperty(callable, 'name', { value: method.name });
  // Validates without running the method
  callable.validate = args => method.validate(args);
  if (method.validate.only) {
    callable.validate.only = args => method.validate.only(args);
  }
  // Runs the method body with a given invocation context, for example
  // { userId } in tests, like _execute but always returning a promise
  callable.call = async (context, args) => method._execute(context, args);
  callable.method = method;
  callable[createdMethod] = true;
  return callable;
}

// Options set with schema(), server(), open() and close(), and the function
// they wrap
const functionOptions = Symbol('functionOptions');
const wrappedFunction = Symbol('wrappedFunction');

// Returns a new function, so the original can be reused with other options
function withOptions(fn, options) {
  check(fn, Function);
  const original = fn[wrappedFunction] || fn;
  const wrapper = function (...args) {
    return original.apply(this, args);
  };
  // createMethod checks the number of parameters
  Object.defineProperty(wrapper, 'length', { value: original.length });
  wrapper[wrappedFunction] = original;
  wrapper[functionOptions] = { ...fn[functionOptions], ...options };
  return wrapper;
}

/**
 * schema(value)(fn): validate the method's arguments with value. On the
 * client, fn may be missing, for example when it is imported from server code.
 */
export const schema = value => fn => withOptions(
  fn === undefined && Meteor.isClient ? () => {} : fn, { schema: value });

// Runs the method on the server only, see the serverOnly option
export const server = fn => withOptions(fn, { serverOnly: true });

// The method does not require a logged-in user
export const open = fn => withOptions(fn, { open: true });

// The method requires a logged-in user, whatever the configuration says
export const close = fn => withOptions(fn, { open: false });

/**
 * Creates a method and returns a function that calls it and returns a
 * promise. Takes the ValidatedMethod options; `options` is accepted as an
 * alias of applyOptions. Without run, returns { pipe(...steps) }.
 *
 * createMethod(name, fn) creates a method from a function, optionally
 * wrapped with schema(), server(), open() or close().
 */
export function createMethod(options, fn) {
  if (typeof options === 'string') {
    check(fn, Function);
    return createMethod({
      name: options,
      ...fn[functionOptions],
      run: fn[wrappedFunction] || fn,
    });
  }
  if (typeof options === 'function') {
    // Minifiers rename functions, so the client would call another method name
    throw new Error('Pass the method name to createMethod: createMethod(name, fn)');
  }
  check(options, Match.ObjectIncluding({ name: String }));
  const { run, options: aliasedApplyOptions, ...rest } = options;
  const { name, schema, validate } = rest;

  const build = (body, steps) => {
    if (schema !== undefined && validate !== undefined) {
      throw new Error(`Pass either schema or validate to method '${name}', not both`);
    }
    // Methods whose steps take no arguments need no validation
    const takesArgs = steps.some(step => step.length > 0);
    if (schema === undefined && validate === undefined && takesArgs) {
      throw new Error(`Method '${name}' needs a schema or a validate function`);
    }
    let validator;
    if (validate) validator = ignoreResult(validate);
    else if (schema === undefined) validator = null;
    return toCallable(new ValidatedMethod({
      ...rest,
      validate: validator,
      applyOptions: { ...aliasedApplyOptions, ...rest.applyOptions },
      run: body,
    }));
  };

  if (run !== undefined) {
    check(run, Function);
    return build(run, [run]);
  }
  return {
    pipe(...steps) {
      check(steps, [Function]);
      return build(pipeline(steps), steps);
    },
  };
}

/**
 * Creates a method for each function in methods, named
 * `${collection._name}.${key}`, and sets it on the collection, so
 * Todos.create(args) calls the 'todos.create' method. Functions from
 * createMethod keep their name. options apply to every created method; a
 * promise of methods, such as import('./methods'), is attached once it
 * resolves.
 */
export function attachMethods(collection, methods, options = {}) {
  if (isThenable(methods)) {
    return Promise.resolve(methods).then(resolved => attachMethods(collection, resolved, options));
  }
  check(collection, Match.Where(value => typeof value?._name === 'string'));
  check(methods, Match.Where(value => value !== null && typeof value === 'object'));
  check(options, Object);

  const entries = Object.entries(methods);
  // Check every name first, so an error leaves the collection unchanged
  entries.forEach(([key, value]) => {
    check(value, Function);
    if (key in collection) {
      throw new Error(`Cannot attach method '${key}' to the '${collection._name}' collection: `
        + 'it already has a property with that name');
    }
  });
  const easy = easySchema();
  entries.forEach(([key, value]) => {
    if (value[createdMethod]) {
      collection[key] = value;
      return;
    }
    const methodOptions = { ...options, ...value[functionOptions] };
    const run = value[wrappedFunction] || value;
    // With jam:easy-schema, validate with the part of the collection's schema
    // that the function destructures
    const derivesSchema = easy && collection.schema && run.length > 0 &&
      methodOptions.schema === undefined && methodOptions.validate === undefined;
    const name = `${collection._name}.${key}`;
    collection[key] = createMethod({
      name,
      ...methodOptions,
      ...(derivesSchema && { schema: easy.pick(collection.schema, paramsOf(easy, run, name)) }),
      run,
    });
  });
  return collection;
}

// The jam:method entry point
export const Methods = Object.freeze({
  config,
  configure,
  create: createMethod,
});

// Mixins get a chance to transform the arguments before they are passed to the actual Method
function applyMixins(args, mixins) {
  // Save name of the method here, so we can attach it to potential error messages
  const { name } = args;

  mixins.forEach((mixin) => {
    args = mixin(args);

    if(!Match.test(args, Object)) {
      const functionName = mixin.toString().match(/function\s(\w+)/);
      let msg = 'One of the mixins';

      if(functionName) {
        msg = `The function '${functionName[1]}'`;
      }

      throw new Error(`Error in ${name} method: ${msg} didn't return the options object.`);
    }
  });

  return args;
}
