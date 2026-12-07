import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadMedia, HttpError } from '../src/downloader.js';

const MP4_URL = 'https://resourcese.pku.edu.cn/play/recording.mp4?sig=example';
const ORIGINAL = Uint8Array.of(0, 0, 0, 10, 102, 116, 121, 112, 0, 0);

test('原始 MP4 顺序分段写入，末块按文件长度截断，内容保持不变', async () => {
  const ranges = [], writes = [], progress = [];
  const result = await downloadMedia({
    mediaUrl: MP4_URL, chunkBytes: 4,
    request: async (url, type, signal, resource) => {
      assert.equal(url, MP4_URL);
      assert.equal(type, 'arraybuffer');
      assert.equal(resource.kind, 'mp4-range');
      assert.equal(writes.length, ranges.length);
      const { start, end } = resource.range;
      ranges.push([start, end]);
      return { contentRange: `bytes ${start}-${end}/${ORIGINAL.length}`, data: ORIGINAL.slice(start, end + 1).buffer };
    },
    async write(bytes) { writes.push(bytes); },
    onProgress: (update) => { progress.push([update.done, update.total, update.bytes]); },
  });
  assert.deepEqual(ranges, [[0, 3], [4, 7], [8, 9]]);
  assert.deepEqual(progress, [[0, 3, 0], [1, 3, 4], [2, 3, 8], [3, 3, 10]]);
  assert.deepEqual(Buffer.concat(writes), Buffer.from(ORIGINAL));
  assert.deepEqual(result, { bytes: ORIGINAL.length, badTs: 0 });
});

test('MP4 字节范围或响应体长度不匹配时不写入错误数据', async () => {
  for (const response of [
    { data: new ArrayBuffer(4) },
    { contentRange: 'bytes 1-4/10', data: new ArrayBuffer(4) },
    { contentRange: 'bytes 0-3/10', data: new ArrayBuffer(3) },
  ]) {
    await assert.rejects(downloadMedia({
      mediaUrl: MP4_URL, chunkBytes: 4, request: async () => response,
      write: () => assert.fail('错误的响应不应写盘'),
    }), /字节范围或长度不正确/);
  }
});

test('MP4 下载遇到 403 不重试', async () => {
  let attempts = 0;
  await assert.rejects(downloadMedia({
    mediaUrl: MP4_URL, retryDelayMs: 0,
    async request() { attempts++; throw new HttpError(403); },
    write: () => assert.fail('无权访问时不应写盘'),
  }), { status: 403 });
  assert.equal(attempts, 1);
});

test('取消 MP4 下载时中止当前分段，不再请求或写入', async () => {
  const controller = new AbortController();
  let attempts = 0;
  const download = downloadMedia({
    mediaUrl: MP4_URL, signal: controller.signal,
    request(url, type, signal) {
      attempts++;
      assert.equal(signal, controller.signal);
      return new Promise(() => {});
    },
    write: () => assert.fail('已取消时不应写盘'),
  });
  controller.abort();
  await assert.rejects(download, { name: 'AbortError' });
  assert.equal(attempts, 1);
});
