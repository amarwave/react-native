import { EventEmitter } from './EventEmitter';
import type { EventListener, GlobalEventListener, Member } from './types';

interface QueuedPublish {
  event:   string;
  data:    unknown;
  resolve: (ok: boolean) => void;
}

export class Channel extends EventEmitter {
  readonly name: string;
  subscribed: boolean = false;

  /**
   * Who is on a `presence-` channel: `user_info` by `user_id`. Filled when
   * `subscribed` fires and kept up to date. Empty for other channels.
   */
  members: Record<string, unknown> = {};

  /** You on a `presence-` channel, as your server signed it. */
  me: Member | null = null;

  /**
   * How many connections are on this channel now. `null` until the server tells
   * it, which needs "Live subscriber count" in the settings of your app.
   */
  subscriptionCount: number | null = null;

  /** @internal The last event received, or where the subscription started. */
  _lastEventId?: string;

  private _aw: {
    _httpPublish(channel: string, event: string, data: unknown): Promise<boolean>;
    _sendClientEvent(channel: string, event: string, data: unknown): boolean;
  };
  private _queue: QueuedPublish[] = [];

  constructor(
    name: string,
    client: {
      _httpPublish(channel: string, event: string, data: unknown): Promise<boolean>;
      _sendClientEvent(channel: string, event: string, data: unknown): boolean;
    },
  ) {
    super();
    this.name = name;
    this._aw  = client;
  }

  bind<T = unknown>(event: string, fn: EventListener<T>): this {
    return super.bind(event, fn);
  }

  on<T = unknown>(event: string, fn: EventListener<T>): this {
    return super.on(event, fn);
  }

  bind_global(fn: GlobalEventListener): this {
    return super.bind_global(fn);
  }

  publish<T = unknown>(event: string, data: T): Promise<boolean> {
    if (!this.subscribed) {
      return new Promise<boolean>(resolve => {
        this._queue.push({ event, data, resolve });
      });
    }
    return this._aw._httpPublish(this.name, event, data);
  }

  trigger<T = unknown>(event: string, data: T): Promise<boolean> {
    return this.publish(event, data);
  }

  /** How many people are on this `presence-` channel. */
  get memberCount(): number {
    return Object.keys(this.members).length;
  }

  /**
   * Send an event straight to the others on this `private-` or `presence-`
   * channel, for example "is typing". Needs no App Secret. You do not get your
   * own event, and it is not sent again after a reconnect.
   *
   * The name gets `client-` in front if it is not there yet, so the others bind
   * `client-typing` here. Returns `false` when not subscribed.
   *
   * @example
   * ch.sendClientEvent('typing', { name: 'Ali' });
   */
  sendClientEvent<T = unknown>(event: string, data: T): boolean {
    if (!/^(private|presence)-/.test(this.name)) {
      throw new Error('Client events work only on private- and presence- channels');
    }
    if (!this.subscribed) return false;
    return this._aw._sendClientEvent(this.name, event.startsWith('client-') ? event : `client-${event}`, data ?? {});
  }

  _flushQueue(): void {
    this._queue.splice(0).forEach(({ event, data, resolve }) => {
      this._aw._httpPublish(this.name, event, data).then(resolve);
    });
  }

  _fireEvent(event: string, data?: unknown): void {
    this._emit(event, data);
  }

  /** @internal Reads who this user is from the signed channel_data. */
  _setMe(channelData?: string): void {
    if (!channelData) return;
    try {
      const { user_id, user_info } = JSON.parse(channelData) as Member;
      this.me = { user_id: String(user_id), user_info };
    } catch { /* the server will refuse it */ }
  }

  /** @internal Replaces the member list after a subscription. */
  _setMembers(data: unknown): void {
    const presence = (data as { presence?: { hash?: Record<string, unknown> } } | null)?.presence;
    if (presence) this.members = { ...presence.hash };
  }

  /** @internal */
  _memberEvent(added: boolean, member: Member): void {
    if (added) this.members[member.user_id] = member.user_info ?? null;
    else delete this.members[member.user_id];
    this._fireEvent(added ? 'member_added' : 'member_removed', member);
  }
}
