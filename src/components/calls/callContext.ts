import { createContext, useContext } from 'react';

export type CallKind = 'audio' | 'video';

export const CallContext = createContext<{ startCall: (conversationId: string, kind: CallKind) => Promise<void> }>({
  startCall: async () => {},
});

export const useCalls = () => useContext(CallContext);
