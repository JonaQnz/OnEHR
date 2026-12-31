import { vi } from 'vitest';
import type { FormHostToWorkerMessage } from '../scripting/runtime/formScriptProtocol';

// Exercise the real FormScriptClient and all host paths with a configurable rule.
export function stubFormWorker(cancelSubmit = true) {
  const events: string[] = [];
  vi.stubGlobal('Worker', class {
    onmessage?: (event: MessageEvent) => void;
    postMessage(message: FormHostToWorkerMessage) {
      const send = (data: unknown) => queueMicrotask(() => this.onmessage?.(new MessageEvent('message', { data })));
      if (message.type === 'init') send({ type: 'ready' });
      if (message.type === 'values' && message.stored) events.push('final');
      if (message.type === 'validate' || message.type === 'lifecycle') {
        const name = message.type === 'validate' ? 'validate' : message.name;
        events.push(name);
        const result = cancelSubmit && name === 'beforeSubmit'
          ? { cancelled: true, message: 'Freigabe fehlt' } : { cancelled: false };
        send({ type: 'response', requestId: message.requestId, result });
      }
    }
    terminate() {}
  });
  return events;
}
