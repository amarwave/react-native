import type { ClusterName } from './types';

interface ClusterEntry {
  ws:  string;
  wss: string;
  api: string;
}

export const CLUSTERS: Partial<Record<ClusterName, ClusterEntry>> = {
  default: {
    ws:  'ws://amarwave.com',
    wss: 'wss://amarwave.com',
    api: 'https://amarwave.com',
  },
  local: {
    ws:  'ws://localhost:3001',
    wss: 'wss://localhost:3001',
    api: 'http://localhost:8000',
  },
  ap1: {
    ws:  'ws://amarwave.com',
    wss: 'wss://amarwave.com',
    api: 'https://amarwave.com',
  },
  ap2: {
    ws:  'ws://amarwave.com',
    wss: 'wss://amarwave.com',
    api: 'https://amarwave.com',
  },
  eu: {
    ws:  'ws://amarwave.com',
    wss: 'wss://amarwave.com',
    api: 'https://amarwave.com',
  },
  us: {
    ws:  'ws://amarwave.com',
    wss: 'wss://amarwave.com',
    api: 'https://amarwave.com',
  },
};

export type { ClusterEntry };

/** Not with `new URL()`: since React Native 0.80 its `hostname` is empty for ws:// and wss://. */
export function hostAndPort(url: string): [string, number] {
  const [, scheme, host, port] = /^(\w+):\/\/([^:/]+):?(\d*)/.exec(url)!;
  return [host!, Number(port) || (/^(wss|https)$/.test(scheme!) ? 443 : 80)];
}
