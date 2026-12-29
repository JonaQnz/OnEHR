'use strict';

/** One line of JSON per finished test, for scripts/cdr-tests.mjs. */
module.exports = async function* reporter(source) {
  for await (const { type, data } of source) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    const status = data.skip !== undefined ? 'skipped' : type === 'test:pass' ? 'passed' : 'failed';
    yield JSON.stringify({
      name: data.name, depth: data.nesting, status, ms: Math.round(data.details?.duration_ms ?? 0),
      ...(status === 'skipped' && typeof data.skip === 'string' && { reason: data.skip }),
    }) + '\n';
  }
};
