import { DEFAULT_MODEL } from '@/agent/models';

import type { ConfigFormOpts } from './types';

export function modelFields(opts: ConfigFormOpts): object[] {
  const models = opts.discovery?.models ?? [];
  const current = models.find((m) => (opts.model === DEFAULT_MODEL ? m.isDefault : m.id === opts.model));

  const select = (name: string, initial: string | undefined, list: { id: string; name: string }[]) => ({
    tag: 'select_static',
    name,
    initial_option: initial || DEFAULT_MODEL,
    options: [
      { id: DEFAULT_MODEL, name: '跟随 CLI 默认' },
      ...list.filter((m) => m.id !== DEFAULT_MODEL),
    ].map((m) => ({ value: m.id, text: { tag: 'plain_text', content: m.name } })),
  });

  const fields: object[] = [
    { tag: 'markdown', content: '**模型** · ' + (opts.discovery?.protocol ?? opts.agentKind) },
  ];
  if (opts.discoveryError || opts.discovery?.warning)
    fields.push({
      tag: 'div',
      text: { tag: 'plain_text', content: opts.discoveryError ?? opts.discovery?.warning },
    });

  if (models.length) {
    const list = models.slice(0, 90);

    // 即使列表被截断，也要保留已保存的自定义模型，避免提交表单时丢失。
    if (opts.model !== DEFAULT_MODEL && !list.some((m) => m.id === opts.model))
      list.push({ id: opts.model, name: opts.model });
    fields.push(select('model', opts.model, list));
  }

  // 目录为空时不接受新的自定义 ID，保留已有设置并允许显式恢复默认。
  if (opts.discovery?.protocol === 'acp' && !models.length) {
    fields.push({ tag: 'markdown', content: 'ACP 未返回模型列表，可使用 Agent 默认模型。' });
    if (opts.model !== DEFAULT_MODEL)
      fields.push(select('model', opts.model, [{ id: opts.model, name: opts.model }]));
  } else {
    fields.push({
      tag: 'input',
      name: models.length ? 'custom_model' : 'model',
      input_type: 'text',
      ...(!models.length && opts.model !== DEFAULT_MODEL ? { default_value: opts.model } : {}),
      placeholder: {
        tag: 'plain_text',
        content: models.length ? '自定义模型 ID（优先于上方选择）' : '留空使用 CLI 默认模型',
      },
    });
  }

  const efforts = current?.reasoningEfforts ?? [];
  if (efforts.length)
    fields.push(
      { tag: 'markdown', content: '**推理强度**' },
      select(
        'reasoning_effort',
        efforts.includes(opts.reasoningEffort ?? '') ? opts.reasoningEffort : undefined,
        efforts.map((id) => ({ id, name: id })),
      ),
    );

  const speed = opts.discovery?.options.find((o) => o.id === 'speed');
  if (speed)
    fields.push(
      { tag: 'markdown', content: '**速度**' },
      select(
        'speed',
        opts.speed,
        speed.values.map((id) => ({ id, name: id })),
      ),
    );
  fields.push({
    tag: 'button',
    name: 'refresh_models',
    type: 'default',
    form_action_type: 'submit',
    text: { tag: 'plain_text', content: '刷新所选模型的配置' },
    behaviors: [{ type: 'callback', value: { cmd: 'config.refresh' } }],
  });

  return fields;
}

export function replyFields(opts: ConfigFormOpts): object[] {
  return [
    {
      tag: 'markdown',
      content:
        '**消息回复方式**\n' +
        '_纯文本:agent 跑完一次性发出,不流式,体感最轻_\n' +
        '_消息卡片:轻量流式 markdown 卡片,飞书原生打字机动画_',
    },
    {
      tag: 'select_static',
      name: 'message_reply',
      // 'card' (交互卡片) is hidden from the picker for now; existing
      // configs with `messageReply: 'card'` still work — showConfigForm
      // displays them as 'markdown' in the form, but submitting only
      // overwrites if the user actually picks something.
      initial_option: opts.messageReply === 'card' ? 'markdown' : opts.messageReply,
      options: [
        { text: { tag: 'plain_text', content: '纯文本' }, value: 'text' },
        { text: { tag: 'plain_text', content: '消息卡片(默认)' }, value: 'markdown' },
      ],
    },
    { tag: 'markdown', content: '\n**私聊回复位置**' },
    {
      tag: 'select_static',
      name: 'dm_reply_placement',
      initial_option: opts.dmReplyPlacement,
      options: [
        { text: { tag: 'plain_text', content: '对话回复(默认)' }, value: 'conversation' },
        { text: { tag: 'plain_text', content: '话题回复' }, value: 'thread' },
      ],
    },
    { tag: 'markdown', content: '\n**普通群回复位置**\n_话题内始终回复到当前话题_' },
    {
      tag: 'select_static',
      name: 'group_reply_placement',
      initial_option: opts.groupReplyPlacement,
      options: [
        { text: { tag: 'plain_text', content: '对话回复' }, value: 'conversation' },
        { text: { tag: 'plain_text', content: '话题回复(默认)' }, value: 'thread' },
      ],
    },
    {
      tag: 'markdown',
      content:
        '\n**工具调用显示**\n' +
        '_显示:可以看到 bot 跑了什么命令、读了哪些文件等过程_\n' +
        '_隐藏:只看 agent 最终的文字答复,跳过所有工具块_',
    },
    {
      tag: 'select_static',
      name: 'show_tool_calls',
      initial_option: opts.showToolCalls ? 'show' : 'hide',
      options: [
        { text: { tag: 'plain_text', content: '显示(默认)' }, value: 'show' },
        { text: { tag: 'plain_text', content: '隐藏' }, value: 'hide' },
      ],
    },
    {
      tag: 'markdown',
      content:
        '\n**COT 过程消息**\n' +
        '_关闭:只发送最终回复_\n' +
        '_简略:展示 agent 过程文本和工具摘要_\n' +
        '_详细:额外展示工具参数和输出摘要_',
    },
    {
      tag: 'select_static',
      name: 'cot_messages',
      initial_option: opts.cotMessages,
      options: [
        { text: { tag: 'plain_text', content: '关闭' }, value: 'off' },
        { text: { tag: 'plain_text', content: '简略' }, value: 'brief' },
        { text: { tag: 'plain_text', content: '详细' }, value: 'detailed' },
      ],
    },
  ];
}

export function runLimitFields(opts: ConfigFormOpts): object[] {
  return [
    {
      tag: 'markdown',
      content:
        '\n**并发上限**\n' +
        '_全局同时运行的 agent 进程数(主要影响话题群多话题并行场景)_\n' +
        '_默认 10,范围 1-50。超出的请求会 FIFO 排队_',
    },
    {
      tag: 'input',
      name: 'max_concurrent_runs',
      default_value: String(opts.maxConcurrentRuns),
      placeholder: { tag: 'plain_text', content: '10' },
      input_type: 'text',
    },
    {
      tag: 'markdown',
      content:
        '\n**run 探活(分钟)**\n' +
        '_agent 长时间没输出时自动 kill,防止假死_\n' +
        '_0 = 关闭(默认),范围 1-120。可被 `/timeout` 在单个 scope 覆盖_',
    },
    {
      tag: 'input',
      name: 'run_idle_timeout_minutes',
      default_value: String(opts.runIdleTimeoutMinutes),
      placeholder: { tag: 'plain_text', content: '0' },
      input_type: 'text',
    },
  ];
}
