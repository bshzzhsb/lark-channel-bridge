import type { RunState } from '@/card/run-state';

export function finalAnswerOnlyState(state: RunState): RunState {
  return {
    ...state,
    // 进度文本即使在中断时也不能充当答案，终止提示由渲染器根据 terminal 生成。
    blocks: state.finalText ? [{ kind: 'text', content: state.finalText, streaming: false }] : [],
    reasoning: { content: '', active: false },
    footer: null,
  };
}
