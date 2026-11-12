'use strict';
/**
 * Express 4 does not forward errors from `async` route handlers to the error middleware (the request
 * would just hang). This tiny patch makes every handler that returns a rejected Promise call next(err),
 * so all our async database code is handled by the central error handler in server.js.
 * Load it ONCE, before any routes are created.
 */
const Layer = require('express/lib/router/layer');

if (!Layer.prototype.__wodAsyncPatched) {
  Layer.prototype.handle_request = function handle(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return next(); // not a request handler (it is an error handler)
    try {
      const out = fn(req, res, next);
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (err) { next(err); }
  };
  Layer.prototype.__wodAsyncPatched = true;
}
