import { readFile } from 'node:fs/promises';
import type { Msg } from './fusion.ts';

export type ChatMessage = { user: string; text: string };

/**
 * Anonymous, read-only Twitch chat over the IRC WebSocket (nick `justinfanNNNN`, no credentials needed).
 * Reconnects with backoff until `stop` aborts.
 */
export function watchTwitchChat(channel: string, onMessage: (m: ChatMessage) => void, onStatus: (s: string) => void, stop: AbortSignal) {
  let backoff = 1_000;
  const connect = () => {
    if (stop.aborted) return;
    const ws = new WebSocket('wss://irc-ws.chat.twitch.tv:443');
    let opened = false;
    ws.onopen = () => {
      opened = true;
      ws.send('PASS SCHMOOPIIE'); // any password works for the anonymous nick
      ws.send(`NICK justinfan${Math.floor(10_000 + Math.random() * 80_000)}`);
      ws.send(`JOIN #${channel.toLowerCase()}`);
    };
    ws.onmessage = (ev) => {
      for (const line of String(ev.data).split('\r\n')) {
        if (line.startsWith('PING')) ws.send(line.replace('PING', 'PONG'));
        else if (line.includes(' JOIN #')) { backoff = 1_000; onStatus('chat connected'); }
        else {
          const m = parsePrivmsg(line);
          if (m) onMessage(m);
        }
      }
    };
    const retry = () => {
      if (stop.aborted) return;
      onStatus(opened ? 'chat disconnected; reconnecting' : 'chat connection failed; retrying');
      setTimeout(connect, backoff);
      backoff = Math.min(backoff * 2, 60_000);
    };
    ws.onclose = retry;
    ws.onerror = () => ws.close();
    stop.addEventListener('abort', () => ws.close(), { once: true });
  };
  connect();
}

/** `[@tags ]:nick!nick@nick.tmi.twitch.tv PRIVMSG #chan :text` */
export function parsePrivmsg(line: string): ChatMessage | null {
  const m = line.match(/^(?:@\S+ )?:([^!\s]+)![^ ]+ PRIVMSG #\S+ :(.*)$/);
  return m ? { user: m[1]!, text: m[2]! } : null;
}

/**
 * Reads a chat log: one JSON object per line, `{"t": <ms from the start of the video>, "user": "...", "text": "..."}`.
 * Bad lines are skipped, not fatal: logs from scrapers are often a little dirty.
 */
export async function readChatLog(file: string): Promise<Msg[]> {
  const out: Msg[] = [];
  for (const line of (await readFile(file, 'utf8')).split('\n')) {
    if (!line.trim()) continue;
    try {
      const m = JSON.parse(line) as { t?: unknown; user?: unknown; text?: unknown };
      if (typeof m.t === 'number' && Number.isFinite(m.t)) out.push({ t: m.t, user: String(m.user ?? ''), text: typeof m.text === 'string' ? m.text : undefined });
    } catch { /* skip */ }
  }
  return out.sort((a, b) => a.t - b.t);
}
