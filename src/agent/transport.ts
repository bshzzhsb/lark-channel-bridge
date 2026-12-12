import { type AnyMessage, ndJsonStream } from '@agentclientprotocol/sdk';

import { Readable, Writable } from 'node:stream';

import { spawnProcess } from '@/platform/spawn';

import type { AgentEvent, AgentRun, AgentRunOptions } from './types';

// Protocol payloads vary between CLI releases. Keep the dynamic JSON boundary here.
export type Wire = Record<string, any>;

export type Emit = (e: AgentEvent) => void;

export type Turn = { emit: Emit; signal: AbortSignal; approve: (text: string) => Promise<boolean> };

export function runTurn(opts: AgentRunOptions, execute: (turn: Turn) => Promise<void>): AgentRun {
  if (!opts.cwd) throw new Error('cwd is required');

  const controller = new AbortController();
  const { signal } = controller;

  // 把协议回调转换为异步事件流，保留消费者开始读取前收到的事件。
  const queue: AgentEvent[] = [];
  let wake: (() => void) | undefined;
  let ended = false;

  const emit: Emit = (e) => {
    if (ended) return;
    ended = e.type === 'done' || e.type === 'error';
    queue.push(e);
    wake?.();
  };

  const done = Promise.resolve()
    .then(() =>
      execute({
        signal,
        emit,
        approve: (text) =>
          !signal.aborted && opts.approve ? opts.approve(text, signal) : Promise.resolve(false),
      }),
    )
    .catch((error) => {
      if (!signal.aborted) emit({ type: 'error', terminationReason: 'failed', message: String(error) });
    })
    .finally(() => {
      // 只有适配器尚未发送终态时，这个兜底事件才会入队。
      emit({ type: 'done', terminationReason: signal.aborted ? 'interrupted' : 'normal' });
      controller.abort();
    });

  return {
    runId: opts.runId,
    events: {
      async *[Symbol.asyncIterator]() {
        while (queue.length || !ended) {
          if (!queue.length)
            await new Promise<void>((r) => {
              wake = r;
            });
          while (queue.length) yield queue.shift()!;
        }
      },
    },

    async stop() {
      if (!ended) controller.abort();
      await done;
    },

    async waitForExit(ms) {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          done.then(() => true),
          new Promise<boolean>((r) => {
            timer = setTimeout(() => r(false), ms);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export class Rpc {
  private pending = new Map<number, { resolve: (v: Wire) => void; reject: (e: Error) => void }>();
  private seq = 0;
  private child;
  private writer;
  closed = false;
  onMessage: (method: string, p: Wire, request: boolean) => Promise<unknown> = async () => undefined;

  constructor(
    binary: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    private acp = false,
  ) {
    const child = (this.child = spawnProcess(binary, args, {
      cwd,
      env,
      stdio: 'pipe',
      windowsHide: true,
    }));

    child.stderr!.resume();
    child.on('error', (e) => this.close(e));
    child.stdin!.on('error', (e) => this.close(e));

    // 两个协议都通过 stdio 逐行传输 JSON，只有 ACP 写入 jsonrpc 版本字段。
    const stream = ndJsonStream(
      Writable.toWeb(child.stdin!) as WritableStream<Uint8Array>,
      Readable.toWeb(child.stdout!) as ReadableStream<Uint8Array>,
    );
    this.writer = stream.writable.getWriter();
    void this.read(stream.readable.getReader()).catch((e) => this.close(e));
    child.on('close', () => this.close());
  }

  private async read(reader: ReadableStreamDefaultReader<AnyMessage>) {
    while (!this.closed) {
      const { value, done } = await reader.read();
      if (done) break;

      const msg = value as Wire;

      // 异步处理服务端请求，等候审批期间仍要接收响应和取消通知。
      if (msg.method) {
        const request = msg.id != null;
        void this.onMessage(msg.method, msg.params ?? {}, request)
          .then((result) => {
            if (request)
              this.write(
                result === undefined
                  ? { id: msg.id, error: { code: -32601, message: 'Unsupported request' } }
                  : { id: msg.id, result },
              );
          })
          .catch(() => {
            if (request) this.write({ id: msg.id, error: { code: -32603, message: 'Request failed' } });
          });
      } else {
        const pending = this.pending.get(msg.id);
        if (msg.error) pending?.reject(new Error(msg.error.message || 'Agent request failed'));
        else pending?.resolve(msg.result ?? {});
      }
    }

    this.close();
  }

  private write(msg: Wire) {
    if (!this.closed)
      void this.writer
        .write((this.acp ? { jsonrpc: '2.0', ...msg } : msg) as AnyMessage)
        .catch((e) => this.close(e));
  }

  notify(method: string, params?: Wire) {
    this.write({ method, params });
  }

  async call(method: string, params: Wire = {}, ms = 20000): Promise<Wire> {
    if (this.closed) throw Error('Agent connection closed');

    const id = ++this.seq;
    let timer: NodeJS.Timeout | undefined;

    try {
      return await new Promise<Wire>((resolve, reject) => {
        // 先登记请求，再写入管道，确保快速响应也能找到对应的 Promise。
        this.pending.set(id, { resolve, reject });
        if (ms) timer = setTimeout(() => reject(Error(method + ' timed out')), ms);
        this.write({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  onClose?: (e: Error) => void;

  close(e = Error('Agent disconnected. Check CLI version and login.')) {
    if (this.closed) return;
    this.closed = true;

    // 断线时同时唤醒等待 RPC 响应和等待回合完成通知的调用方。
    for (const p of this.pending.values()) p.reject(e);
    this.onClose?.(e);

    this.child.stdin?.end();
    if (this.child.exitCode === null) {
      this.child.kill();
      setTimeout(() => {
        if (this.child.exitCode === null && !this.child.signalCode) this.child.kill('SIGKILL');
      }, 1500).unref();
    }
  }
}
