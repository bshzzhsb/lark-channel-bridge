import type { AcpAgentKind } from '@/config/agent-kinds';

import type { Rpc, Turn, Wire } from '../transport';

export interface AcpSession {
  kind: AcpAgentKind;
  rpc: Rpc;
  id: string;
  caps: Wire;
  state: Wire;
  turn?: Turn;
  onConfigUpdate?: () => void;
  timer?: NodeJS.Timeout;
  key: string;
}
