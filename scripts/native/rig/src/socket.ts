// A Socket.IO v5 client on Node's own WebSocket, the way the native clients do it (docs/native/analysis/03 §3): one
// WebSocket, `proto` is the number 2, no Origin header, a fresh token on every connect.
import { data } from "./api";
import type { Session } from "./clerk";
import { log, RigError, sleep, SOCKET } from "./env";

export type Ack = { ok: boolean; code?: string; [k: string]: any };
type Handler = (payload: any) => void;

const ACK_MS = 5_000;
const DEAD_MS = 19_000;

export class RigSocket {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private acks = new Map<number, { done: (a: Ack) => void; timer: NodeJS.Timeout }>();
  private handlers = new Map<string, Handler[]>();
  private token: { value: string; expiresAt: number } | null = null;
  private watchdog: NodeJS.Timeout | null = null;
  private refresh: NodeJS.Timeout | null = null;
  connected = false;
  connectMs = 0;
  bootId = "";
  /** Called when the link drops without `close()`. */
  onDrop: (() => void) | null = null;

  constructor(
    readonly session: Session,
    readonly trace = false,
  ) {}

  private async socketToken(): Promise<string> {
    if (!this.token || this.token.expiresAt * 1000 - Date.now() < 120_000) {
      const t = await data(this.session, "GET", "/api/socket-token");
      this.token = { value: t.token, expiresAt: t.expiresAt };
    }
    return this.token.value;
  }

  async connect(): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const code = await this.open().catch((err: Error) => err.message);
      if (code === null) return;
      if (code === "upgrade_required") throw new RigError("the socket server refused protocol 2 (upgrade_required)");
      if (code === "unauthorized") this.token = null;
      if (attempt >= 5) throw new RigError(`cannot connect to the dev socket: ${code}`);
      await sleep(Math.min(5_000, 500 * 2 ** attempt));
    }
  }

  /** One attempt: null when connected, else the reason. */
  private async open(): Promise<string | null> {
    const token = await this.socketToken();
    const t0 = Date.now();
    return new Promise((resolve) => {
      const ws = new WebSocket(`${SOCKET}/socket.io/?EIO=4&transport=websocket`);
      this.ws = ws;
      let settled = false;
      const settle = (r: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (r !== null) ws.close();
        resolve(r);
      };
      const timer = setTimeout(() => settle("timeout"), 15_000);
      ws.onmessage = (e) => {
        const raw = String(e.data);
        this.alive(ws);
        if (raw === "2") return ws.send("3");
        if (this.trace) log(`  ${this.session.letter} <- ${raw.slice(0, 400)}`);
        if (raw.startsWith("0")) return ws.send(`40${JSON.stringify({ token, proto: 2, build: "native-rig" })}`);
        if (raw.startsWith("40")) {
          this.connected = true;
          this.connectMs = Date.now() - t0;
          this.scheduleRefresh();
          return settle(null);
        }
        if (raw.startsWith("44")) {
          const body = JSON.parse(raw.slice(2)) as { message?: string };
          return settle(body.message ?? "connect_error");
        }
        if (raw.startsWith("41")) {
          this.token = null;
          return ws.close();
        }
        if (raw.startsWith("43")) {
          const m = /^43(\d+)(\[.*)$/s.exec(raw);
          const pending = m && this.acks.get(Number(m[1]));
          if (!m || !pending) return;
          this.acks.delete(Number(m[1]));
          clearTimeout(pending.timer);
          return pending.done((JSON.parse(m[2]!) as Ack[])[0]!);
        }
        if (raw.startsWith("42")) {
          const [name, payload] = JSON.parse(raw.slice(raw.indexOf("["))) as [string, any];
          if (name === "session:hello") this.bootId = payload.bootId;
          for (const h of this.handlers.get(name) ?? []) h(payload);
        }
      };
      ws.onerror = () => settle("network error or refused handshake");
      ws.onclose = (e) => {
        settle(`closed (${e.code})`);
        if (this.ws !== ws) return;
        const dropped = this.connected;
        this.stop();
        if (dropped) this.onDrop?.();
      };
    });
  }

  private alive(ws: WebSocket): void {
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = setTimeout(() => {
      if (this.ws !== ws) return;
      ws.close();
      const dropped = this.connected;
      this.stop();
      if (dropped) this.onDrop?.();
    }, DEAD_MS);
  }

  private scheduleRefresh(): void {
    if (this.refresh) clearTimeout(this.refresh);
    const inMs = Math.max(5_000, this.token!.expiresAt * 1000 - Date.now() - 115_000);
    this.refresh = setTimeout(() => {
      void (async () => {
        this.token = null;
        const token = await this.socketToken();
        const ack = await this.emit("session:refresh_token", { token });
        if (!ack.ok) log(`  ${this.session.letter}: session:refresh_token answered ${ack.code}`);
        if (this.connected) this.scheduleRefresh();
      })().catch((err: Error) => log(`  ${this.session.letter}: token refresh failed: ${err.message}`));
    }, inMs);
  }

  on(event: string, h: Handler): void {
    this.handlers.set(event, [...(this.handlers.get(event) ?? []), h]);
  }

  emit(cmd: string, payload: unknown, timeoutMs = ACK_MS): Promise<Ack> {
    const ws = this.ws;
    if (!this.connected || !ws) return Promise.resolve({ ok: false, code: "not_connected" });
    return new Promise((done) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.acks.delete(id);
        done({ ok: false, code: "timeout" });
      }, timeoutMs);
      this.acks.set(id, { done, timer });
      if (this.trace && cmd !== "session:refresh_token") log(`  ${this.session.letter} -> ${cmd} ${JSON.stringify(payload)}`);
      ws.send(`42${id}${JSON.stringify([cmd, payload])}`);
    });
  }

  private stop(): void {
    this.connected = false;
    this.ws = null;
    if (this.watchdog) clearTimeout(this.watchdog);
    if (this.refresh) clearTimeout(this.refresh);
    for (const { done, timer } of this.acks.values()) {
      clearTimeout(timer);
      done({ ok: false, code: "not_connected" });
    }
    this.acks.clear();
  }

  close(): void {
    const ws = this.ws;
    this.stop();
    ws?.close();
  }
}
