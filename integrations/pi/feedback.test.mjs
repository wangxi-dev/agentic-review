import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

test('Pi routes a multiline review to the launching session and disconnects on shutdown', async t => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), unref() {},
  });
  t.mock.method(childProcess, 'spawn', (_exe, args) => {
    assert.equal(args[1], '--feedback-stdio');
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const { default: extension } = await import('./launch-agentic-review.ts');
  const events = {}, messages = [];
  let launch;
  extension({
    on(name, fn) { events[name] = fn; },
    registerMarkdownTransformer() {},
    registerCommand(name, command) { launch = command.handler; },
    sendUserMessage(...args) { messages.push(args); },
  });
  await launch('.', { cwd: process.cwd(), ui: { notify: assert.fail } });
  const markdown = 'First 📝\nSecond';
  const line = JSON.stringify({ type: 'review.feedback.v1', markdown }) + '\n';
  child.stdout.write(line.slice(0, 10));
  child.stdout.write(line.slice(10));
  assert.equal(messages.length, 1);
  assert.ok(messages[0][0].endsWith(markdown));
  assert.deepEqual(messages[0][1], { deliverAs: 'followUp' });
  assert.equal(child.stdin.read().toString(), 'ok\n');
  events.session_shutdown();
  assert.ok(child.stdin.destroyed && child.stdout.destroyed);
});
