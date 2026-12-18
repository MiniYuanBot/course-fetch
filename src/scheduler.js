// 请求队列：优先补给在途请求较少的录像，同等条件下按入队顺序。
import { abortError } from './downloader.js';

export function positiveInteger(value, name) {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`${name} 必须是正整数`);
  return value;
}

export function createRequestLimiter(limit = 8) {
  positiveInteger(limit, '请求上限');
  let active = 0;
  const queue = [];
  const activeByGroup = new Map();
  function pump() {
    while (active < limit && queue.length) {
      let next = 0;
      let fewest = Infinity;
      // 教学网的 Prototype.js 把数组的 entries() 覆盖为 toArray()。
      for (let index = 0; index < queue.length; index++) {
        const running = activeByGroup.get(queue[index].group) || 0;
        if (running >= fewest) continue;
        next = index;
        fewest = running;
        if (running === 0) break;
      }
      const [job] = queue.splice(next, 1);
      job.signal?.removeEventListener('abort', job.onAbort);
      if (job.signal?.aborted) {
        job.reject(abortError());
        continue;
      }
      active++;
      activeByGroup.set(job.group, fewest + 1);
      // 槽位覆盖完整响应体读取，直到底层请求结束才释放。
      Promise.resolve().then(() => {
        if (job.signal?.aborted) throw abortError();
        return job.fn();
      }).then(job.resolve, job.reject).finally(() => {
        active--;
        const remaining = activeByGroup.get(job.group) - 1;
        if (remaining) activeByGroup.set(job.group, remaining);
        else activeByGroup.delete(job.group);
        pump();
      });
    }
  }
  return {
    limit,
    get active() { return active; },
    get queued() { return queue.length; },
    run(fn, signal, group) {
      if (signal?.aborted) return Promise.reject(abortError());
      return new Promise((resolve, reject) => {
        const job = { fn, signal, group, resolve, reject, onAbort: null };
        job.onAbort = () => {
          const index = queue.indexOf(job);
          if (index !== -1) queue.splice(index, 1);
          reject(abortError());
        };
        signal?.addEventListener('abort', job.onAbort, { once: true });
        queue.push(job);
        pump();
      });
    },
    wrap(request, group) {
      return (url, type, signal, resource) => this.run(() => request(url, type, signal, resource), signal, group);
    },
  };
}

// 仍有多条录像需要请求时，各自保留基础窗口；最后一条可以扩大预取窗口。
export function createTailPrefetch(limit, bufferThreshold) {
  let enabled = false;
  const listeners = new Set();
  return {
    get limit() { return enabled ? limit : 0; },
    bufferThreshold,
    enable() {
      enabled = true;
      for (const refill of listeners) refill();
      listeners.clear();
    },
    subscribe(refill) {
      if (!enabled) listeners.add(refill);
      return () => listeners.delete(refill);
    },
  };
}
