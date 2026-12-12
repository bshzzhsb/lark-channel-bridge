import { renderCard } from '@/card/run-renderer';
import { initialState, type RunState } from '@/card/run-state';
import { renderText } from '@/card/text-renderer';

import type { ReplySession } from './reply';

interface ProducerSource {
  abandoned(): boolean;
  state(): RunState;
  done(): Promise<RunState>;
}

export function createProgressProducer(reply: ReplySession, mode: 'card' | 'markdown') {
  let started = false;
  let update: ((state: RunState) => Promise<void>) | undefined;
  const open = (source: ProducerSource) => {
    const content =
      mode === 'card'
        ? {
            card: {
              initial: renderCard(initialState, reply.cardRenderOptions),
              producer: async (ctrl: { update(next: object): Promise<void> }) => {
                started = true;

                if (source.abandoned()) return;

                update = (state) => ctrl.update(renderCard(state, reply.cardRenderOptions));
                await update(source.state());
                await source.done();
              },
            },
          }
        : {
            markdown: async (ctrl: { setContent(markdown: string): Promise<void> }) => {
              started = true;

              if (source.abandoned()) return;

              update = (state) => ctrl.setContent(renderText(state));
              await update(source.state());
              await source.done();
            },
          };

    return reply.channel.stream(reply.chatId, content, reply.sendOpts);
  };

  return {
    open,
    started: () => started,
    update: async (state: RunState) => {
      await update?.(state);
    },
  };
}
