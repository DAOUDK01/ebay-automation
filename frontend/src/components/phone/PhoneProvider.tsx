"use client";
/**
 * The phone. Lives above every page, so a call goes on while the agent opens customers and quotations.
 * Calls run over SIP (JsSIP) between this browser and the phone system set in Calls > Set up; without a line,
 * calls are made on the agent's own phone and only written down here.
 */
import type { RTCSession, UA } from "jssip";
import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import useSWR, { mutate } from "swr";
import { toast } from "@/components/toast";
import { api, fetcher } from "@/lib/api";
import type { CallRecord, CallStatus, Contact, PhoneSettings } from "@/lib/calls";
import type { User } from "@/lib/types";
import { PhoneDock } from "./PhoneDock";
import { startTone } from "./tones";

/** off = no line for this agent; elsewhere = another tab of this browser has the phone */
export type Conn = "off" | "connecting" | "ready" | "failed" | "elsewhere";
export interface Live {
  id: string;
  direction: "in" | "out";
  via: "line" | "mobile";
  number: string;
  /** for the agent's own phone */
  tel: string;
  contact: Contact | null;
  state: "ringing" | "talking" | "ended";
  since: number | null;
  seconds: number;
  muted: boolean;
  held: boolean;
  status: CallStatus;
  reason: string;
}

interface Phone {
  agent: string;
  setAgent: (a: string) => void;
  settings?: PhoneSettings;
  conn: Conn;
  error: string;
  live: Live | null;
  /** via: "line" where there is one */
  call: (number: string, via?: "line" | "mobile") => void;
  answer: () => void;
  hangUp: () => void;
  mute: () => void;
  hold: () => void;
  key: (tone: string) => void;
  transfer: (user: string) => void;
  /** a call on the agent's own phone is over */
  finish: (status: CallStatus) => void;
  saved: (contact: Contact) => void;
  close: () => void;
}
const Ctx = createContext<Phone | null>(null);
export const usePhone = () => {
  const p = useContext(Ctx);
  if (!p) throw new Error("usePhone outside PhoneProvider");
  return p;
};

const AGENT_KEY = "pb360.phoneAgent";
const NAME = "pb360.phone";
const PUBLIC = /^\/(login|register|privacy|print)(\/|$)/;

/** the server must hear how a call ended, also over a shaky connection or while the page closes */
async function report(id: string, what: "answered" | "ended", body: object = {}) {
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(`/api/calls/${id}/${what}`, { method: "POST", keepalive: true, credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (res.ok || res.status < 500) break;
    } catch {
      /* offline: again */
    }
    if (i === 4) return toast.error("This call couldn't be saved: check the connection");
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
  void mutate((k) => typeof k === "string" && (k.startsWith("/calls") || k.startsWith("/customers")));
}

/** JsSIP's cause -> our status, and words for the agent */
function howItFailed(cause: string, code: number | undefined, rang: boolean): { status: CallStatus; reason: string } {
  switch (cause) {
    case "Busy":
      return { status: "busy", reason: "" };
    case "Canceled":
      return { status: rang ? "no_answer" : "cancelled", reason: "" };
    case "No Answer":
    case "Unavailable":
    case "Request Timeout":
      return { status: "no_answer", reason: "" };
    case "Rejected":
      return code === 603 ? { status: "no_answer", reason: "They declined the call" } : { status: "failed", reason: "The phone system refused this call" };
    case "Not Found":
    case "Address Incomplete":
      return { status: "failed", reason: "This number doesn't exist" };
    case "User Denied Media Access":
      return { status: "failed", reason: "The microphone is blocked. Allow it for this site in the browser, then call again" };
    case "Connection Error":
      return { status: "failed", reason: "The connection to the phone system was lost" };
    default:
      return { status: "failed", reason: cause };
  }
}

interface Current {
  session: RTCSession | null;
  id: Promise<string>;
  rang: boolean;
  answered: boolean;
}

export function PhoneProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const outside = PUBLIC.test(pathname);
  const { data: me } = useSWR<{ user: User }>(outside ? null : "/auth/me", fetcher, { shouldRetryOnError: false });
  const { data: st } = useSWR<{ settings: PhoneSettings }>(me ? "/calls/settings" : null, fetcher);
  const [chosen, setAgentState] = useState("");
  // a member calls under their own name; an admin chooses
  const agent = me?.user.role === "wati" ? me.user.name : chosen;
  const [conn, setConn] = useState<Conn>("off");
  const [error, setError] = useState("");
  const [live, setLiveState] = useState<Live | null>(null);
  const liveRef = useRef<Live | null>(null);
  const ua = useRef<UA | null>(null);
  const domain = useRef("");
  const current = useRef<Current | null>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const channel = useRef<BroadcastChannel | null>(null);

  const setLive = useCallback((next: Live | null | ((l: Live) => Live)) => {
    const v = typeof next === "function" ? (liveRef.current ? next(liveRef.current) : null) : next;
    liveRef.current = v;
    setLiveState(v);
  }, []);
  const busy = !!live && live.state !== "ended";

  useEffect(() => {
    try {
      setAgentState(localStorage.getItem(AGENT_KEY) ?? "");
    } catch {
      /* storage unavailable */
    }
  }, []);
  const setAgent = useCallback((a: string) => {
    if (liveRef.current && liveRef.current.state !== "ended") return toast.error("Finish the call first");
    setAgentState(a);
    try {
      localStorage.setItem(AGENT_KEY, a);
    } catch {
      /* ignore */
    }
  }, []);

  /** the call is over: once */
  const over = useCallback(
    (cur: Current, status: CallStatus, reason = "") => {
      if (current.current !== cur) return;
      current.current = null;
      void cur.id.then((id) => report(id, "ended", { status, reason }), () => {});
      if (audio.current) audio.current.srcObject = null;
      if (status === "cancelled") return setLive(null);
      setLive((l) => ({ ...l, state: "ended", status, reason, seconds: l.since ? Math.round((Date.now() - l.since) / 1000) : 0 }));
    },
    [setLive],
  );

  /** follow a SIP call from here to its end */
  const follow = useCallback(
    (cur: Current, session: RTCSession, direction: "in" | "out") => {
      const hear = (pc: RTCPeerConnection) =>
        pc.addEventListener("track", (e) => {
          if (current.current !== cur || !audio.current) return;
          audio.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
          void audio.current.play().catch(() => {});
        });
      if (session.connection) hear(session.connection);
      else session.on("peerconnection", (e) => hear(e.peerconnection));
      // don't wait for network paths that never answer: half a second after the last one found is enough
      let timer: ReturnType<typeof setTimeout>;
      session.on("icecandidate", (e) => {
        clearTimeout(timer);
        timer = setTimeout(e.ready, 500);
      });
      session.on("progress", () => {
        cur.rang = true;
      });
      session.on("accepted", () => {
        cur.answered = true;
        if (current.current === cur) setLive((l) => ({ ...l, state: "talking", since: Date.now(), status: "answered" }));
        void cur.id.then((id) => report(id, "answered"), () => {});
      });
      session.on("hold", (e) => e.originator === "local" && setLive((l) => ({ ...l, held: true })));
      session.on("unhold", (e) => e.originator === "local" && setLive((l) => ({ ...l, held: false })));
      session.on("ended", () => over(cur, "answered"));
      session.on("failed", (e) => {
        if (cur.answered) return over(cur, "answered", "The connection was lost");
        const message = e.message as { status_code?: number; getHeader?: (n: string) => string | undefined } | null;
        if (direction === "in") {
          // a colleague's phone rang too and they took it
          const elsewhere = /completed elsewhere|cause=200\b/i.test(message?.getHeader?.("Reason") ?? "");
          const mic = e.cause === "User Denied Media Access";
          return over(cur, elsewhere ? "cancelled" : "missed", mic ? howItFailed(e.cause, undefined, true).reason : "");
        }
        const f = howItFailed(String(e.cause), message?.status_code, cur.rang);
        over(cur, f.status, f.reason);
      });
    },
    [over, setLive],
  );

  // ---------------------------------------------------------------- the line
  const line = st?.settings.lines.find((l) => l.agent === agent && l.hasPassword);
  const wanted = me && line && st?.settings.server ? `${me.user.id}|${agent}|${st.settings.updatedAt}` : "";
  // somebody saving the settings must not cut a call off
  const [connected, setConnected] = useState("");
  useEffect(() => {
    if (!busy) setConnected(wanted);
  }, [busy, wanted]);

  useEffect(() => {
    // inside the phone app calls go out on the phone itself: no second line next to the computer's
    if (!connected || navigator.userAgent.includes("PartsBazar360HubApp")) {
      setConn("off");
      return;
    }
    let stopped = false;
    let release = () => {};
    const abort = new AbortController();
    setError("");
    setConn("connecting");

    async function start() {
      const { line } = await api<{ line: { server: string; domain: string; user: string; password: string } | null }>(`/calls/line?agent=${encodeURIComponent(agent)}`);
      if (stopped) return;
      if (!line) return setConn("off");
      const JsSIP = await import("jssip");
      if (stopped) return;
      domain.current = line.domain;
      const u = new JsSIP.UA({
        sockets: [new JsSIP.WebSocketInterface(line.server)],
        uri: `sip:${line.user}@${line.domain}`,
        password: line.password,
        session_timers: false,
        user_agent: "PartsBazar360 Hub",
      });
      ua.current = u;
      u.on("registered", () => {
        setError("");
        setConn("ready");
      });
      u.on("disconnected", () => {
        setError("Can't reach the phone system. Trying again.");
        setConn("failed");
      });
      u.on("connected", () => setConn("connecting"));
      u.on("registrationFailed", (e) => {
        const code = e.response?.status_code;
        setError(code && [401, 403, 404, 407].includes(code) ? `The phone system didn't accept extension ${line.user}. Check its user name and password in Set up.` : `The phone system refused the line: ${e.cause}`);
        setConn("failed");
      });
      u.on("newRTCSession", (e) => {
        if (e.originator !== "remote") return; // ours: followed where it's made
        const session = e.session;
        const from = session.remote_identity?.uri.user ?? "";
        const number = /^\+?\d{3,}$/.test(from) ? from : "Hidden number";
        const id = api<{ call: CallRecord; contact: Contact | null; tel: string }>("/calls", { body: { number, direction: "in", agent } }).then((r) => {
          if (current.current?.session === session) setLive((l) => ({ ...l, id: r.call.id, contact: r.contact, tel: r.tel }));
          return r.call.id;
        });
        id.catch(() => {});
        if (current.current) {
          session.terminate({ status_code: 486, reason_phrase: "Busy Here" });
          void id.then((x) => report(x, "ended", { status: "missed", reason: "On another call" }), () => {});
          toast.info(`Missed while you were talking: ${number}`);
          return;
        }
        const cur: Current = { session, id, rang: true, answered: false };
        current.current = cur;
        setLive({ id: "", direction: "in", via: "line", number, tel: "", contact: null, state: "ringing", since: null, seconds: 0, muted: false, held: false, status: "active", reason: "" });
        follow(cur, session, "in");
      });
      u.start();
    }
    const begin = () =>
      start().catch((e) => {
        if (stopped) return;
        setError(e.message);
        setConn("failed");
      });

    // one tab per browser has the phone; when it closes, the next one takes over
    if (navigator.locks) {
      void navigator.locks.query().then((q) => !stopped && q.held?.some((l) => l.name === NAME) && setConn("elsewhere"));
      navigator.locks
        .request(NAME, { signal: abort.signal }, () => {
          if (stopped) return;
          setConn("connecting");
          void begin();
          return new Promise<void>((r) => (release = r));
        })
        .catch(() => {});
    } else void begin();

    return () => {
      stopped = true;
      abort.abort();
      release();
      ua.current?.stop();
      ua.current = null;
    };
    // `connected` names the agent and the settings it was made for
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);

  // ---------------------------------------------------------------- calling
  const call = useCallback(
    async (number: string, via?: "line" | "mobile") => {
      if (current.current || (liveRef.current && liveRef.current.state !== "ended")) return toast.error("Finish the current call first");
      const how = via ?? (conn === "off" ? "mobile" : "line");
      if (how === "line" && conn === "elsewhere") {
        channel.current?.postMessage({ dial: number });
        return toast.info("Calling from your other tab, where the phone is open");
      }
      if (how === "line" && conn !== "ready") return toast.error(error || "The phone is still connecting. Try again in a moment");
      const wait: Current = { session: null, id: Promise.reject(new Error("not started")), rang: false, answered: false };
      wait.id.catch(() => {});
      current.current = wait; // a second click does nothing
      let made: { call: CallRecord; contact: Contact | null; dial: string; tel: string };
      try {
        made = await api("/calls", { body: { number, direction: "out", via: how, agent } });
      } catch (e: any) {
        current.current = null;
        return toast.error(e.message);
      }
      wait.id = Promise.resolve(made.call.id);
      setLive({
        id: made.call.id, direction: "out", via: how, number, tel: made.tel, contact: made.contact,
        state: "ringing", since: null, seconds: 0, muted: false, held: false, status: "active", reason: "",
      });
      if (how === "mobile") return;
      if (!ua.current) return over(wait, "failed", "The connection to the phone system was lost");
      try {
        const session = ua.current.call(`sip:${made.dial}@${domain.current}`, { mediaConstraints: { audio: true, video: false } });
        wait.session = session;
        follow(wait, session, "out");
      } catch (e: any) {
        over(wait, "failed", e.message);
      }
    },
    [agent, conn, error, follow, over, setLive],
  );

  // a call asked for in another tab
  const callRef = useRef(call);
  callRef.current = call;
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const c = new BroadcastChannel(NAME);
    channel.current = c;
    c.onmessage = (e) => ua.current && typeof e.data?.dial === "string" && void callRef.current(e.data.dial, "line");
    return () => c.close();
  }, []);

  // ringing sounds
  const ringing = live?.state === "ringing" && live.via === "line" ? live.direction : null;
  useEffect(() => {
    if (!ringing) return;
    return startTone(ringing === "in" ? "ring" : "back");
  }, [ringing]);

  // leaving the page ends the call: ask first, and write down how it ended
  useEffect(() => {
    if (!busy || live?.via !== "line") return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    const leave = () => {
      const cur = current.current;
      if (!cur) return;
      const l = liveRef.current;
      if (l?.id) void report(l.id, "ended", { status: cur.answered ? "answered" : l.direction === "in" ? "missed" : "no_answer" });
      cur.session?.terminate();
    };
    window.addEventListener("beforeunload", ask);
    window.addEventListener("pagehide", leave);
    return () => {
      window.removeEventListener("beforeunload", ask);
      window.removeEventListener("pagehide", leave);
    };
  }, [busy, live?.via]);

  const phone = useMemo<Phone>(() => {
    const session = () => current.current?.session ?? null;
    return {
      agent, setAgent, settings: st?.settings, conn, error, live,
      call: (n, via) => void call(n, via),
      answer: () => {
        const s = session();
        if (s && liveRef.current?.state === "ringing") s.answer({ mediaConstraints: { audio: true, video: false } });
      },
      hangUp: () => {
        const cur = current.current;
        if (!cur) return;
        if (cur.session) cur.session.terminate();
        else over(cur, "cancelled");
      },
      mute: () => {
        const s = session();
        if (!s) return;
        const muted = !s.isMuted().audio;
        if (muted) s.mute({ audio: true });
        else s.unmute({ audio: true });
        setLive((l) => ({ ...l, muted }));
      },
      hold: () => {
        const s = session();
        if (!s) return;
        const ok = s.isOnHold().local ? s.unhold() : s.hold();
        if (!ok) toast.error("One moment, then try again");
      },
      key: (tone) => {
        // the way phone networks expect key tones (menus: "press 1 for...")
        if (liveRef.current?.state === "talking") session()?.sendDTMF(tone, { transportType: "RFC2833" as any });
      },
      transfer: (user) => {
        const s = session();
        if (!s) return;
        s.refer(`sip:${user}@${domain.current}`, {
          eventHandlers: {
            accepted: () => {
              toast.success("Call transferred");
              s.terminate();
            },
            failed: () => toast.error("The transfer didn't work: you still have the call"),
            requestFailed: () => toast.error("The phone system didn't accept the transfer"),
          },
        });
      },
      finish: (status) => {
        const cur = current.current;
        if (!cur || cur.session) return;
        if (status === "answered") cur.answered = true;
        over(cur, status);
      },
      saved: (contact) => setLive((l) => ({ ...l, contact })),
      close: () => liveRef.current?.state === "ended" && setLive(null),
    };
  }, [agent, call, conn, error, live, over, setAgent, setLive, st?.settings]);

  return (
    <Ctx.Provider value={phone}>
      {children}
      <audio ref={audio} autoPlay className="hidden" />
      {!outside && me && <PhoneDock />}
    </Ctx.Provider>
  );
}
