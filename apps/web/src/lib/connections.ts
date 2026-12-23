// Connections, roles and the model catalog from the server (01-runtimes.md §3.3), shared by every
// view that shows them: Settings → Models, the model picker, onboarding and the chat's recovery
// banner. Each resource loads once, is shared by all its readers, and is refreshed after a change.
// Also: which apps the account has connected (the Marketplace and the bot overview).
import { useEffect, useState, useSyncExternalStore } from "react";
import { unknownModel, type Catalog, type Model, type RunnerInfo } from "@shipwith/core";
import { api, type ConnectionView, type EffectiveRole, type Me } from "./api";
import { SHARED_OPENROUTER } from "./connections.logic";
import { desktop } from "./desktop";
import { liveModels, RECOMMENDED } from "./models";
import { onCodingEvent, useStore } from "./store";

// ---------------------------------------------------------------- a shared resource

interface Snapshot<T> {
  data: T | null;
  error: string | null;
  loading: boolean;
  at: number | null;
}

interface Resource<T> {
  get: () => Snapshot<T>;
  subscribe: (fn: () => void) => () => void;
  refresh: () => Promise<T | null>;
  set: (fn: (d: T | null) => T | null) => void;
}

function resource<T>(load: () => Promise<T>, onEmit?: () => void): Resource<T> {
  let snap: Snapshot<T> = { data: null, error: null, loading: false, at: null };
  let inflight: Promise<T | null> | null = null;
  const subs = new Set<() => void>();
  const emit = (next: Partial<Snapshot<T>>) => {
    snap = { ...snap, ...next };
    subs.forEach((f) => f());
    onEmit?.();
  };
  const refresh = () =>
    (inflight ??= (async () => {
      emit({ loading: true });
      try {
        const data = await load();
        emit({ data, error: null, loading: false, at: Date.now() });
        return data;
      } catch (e) {
        emit({ error: (e as Error).message, loading: false });
        return null;
      } finally {
        inflight = null;
      }
    })());
  return {
    get: () => snap,
    subscribe(fn) {
      subs.add(fn);
      if (snap.at === null && !inflight) void refresh();
      return () => void subs.delete(fn);
    },
    refresh,
    set: (fn) => emit({ data: fn(snap.data) }),
  };
}

const useResource = <T,>(r: Resource<T>) => useSyncExternalStore(r.subscribe, r.get);

// ---------------------------------------------------------------- connections

interface ConnectionsData {
  connections: ConnectionView[];
  runners: RunnerInfo[];
}

const connectionsRes = resource<ConnectionsData>(async () => {
  const [c, runners] = await Promise.all([api.connections(), api.runners().catch(() => [] as RunnerInfo[])]);
  return { connections: c.connections, runners };
});

export const connectionsStore = {
  refresh: () => connectionsRes.refresh(),
  /** A connection the server just returned (created or changed). */
  upsert(c: ConnectionView) {
    connectionsRes.set((d) => (d ? { ...d, connections: d.connections.some((x) => x.id === c.id) ? d.connections.map((x) => (x.id === c.id ? c : x)) : [...d.connections, c] } : d));
    // Its models may have changed with its key.
    modelRes.delete(c.id);
  },
  remove(id: string) {
    connectionsRes.set((d) => (d ? { ...d, connections: d.connections.filter((x) => x.id !== id) } : d));
    modelRes.delete(id);
  },
  /** Asks every connection for a fresh status, then reloads the list. */
  async checkAll() {
    const list = connectionsRes.get().data?.connections ?? [];
    await Promise.all(list.filter((c) => !c.disabled).map((c) => api.checkConnection(c.id).catch(() => null)));
    await connectionsRes.refresh();
  },
};

export function useConnections() {
  const s = useResource(connectionsRes);
  return { connections: s.data?.connections ?? null, runners: s.data?.runners ?? [], error: s.error, loading: s.loading, checkedAt: s.at };
}

export const connectionById = (id: string) => connectionsRes.get().data?.connections.find((c) => c.id === id) ?? null;

// A runner connecting or going (this Mac just paired, a laptop slept) changes which connections
// can run and where: reload the list once it's been loaded, so open views never show it stale.
onCodingEvent((e) => {
  if ((e.type === "runners.updated" || e.type === "resynced") && connectionsRes.get().at !== null) void connectionsRes.refresh();
});

/** The runner inside this Mac app, if this page runs in it ("This Mac"); it changes when the Mac pairs. */
export function useThisRunnerId(): string | null {
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    if (!desktop) return;
    let live = true;
    desktop.runner.status().then((s) => live && setId(s.runnerId ?? null), () => {});
    const off = desktop.runner.onStatus((s) => live && setId(s.runnerId ?? null));
    return () => {
      live = false;
      off();
    };
  }, []);
  return id;
}

// ---------------------------------------------------------------- the server's shared OpenRouter key

export { SHARED_OPENROUTER };

export function sharedOpenRouter(me: Me | null, connections: ConnectionView[]): ConnectionView | null {
  if (!me?.providers?.openrouter?.sharedKey || connections.some((c) => c.driver === "openrouter")) return null;
  return {
    id: SHARED_OPENROUTER,
    driverId: "openrouter",
    driver: "openrouter",
    flavor: null,
    family: "api",
    supported: true,
    label: "OpenRouter",
    color: null,
    host: "server",
    hosts: ["server"],
    logout: null,
    disabled: false,
    public: {},
    status: { checkedAt: 0, installed: null, version: null, auth: "authenticated" },
    createdAt: 0,
    updatedAt: 0,
  };
}

// ---------------------------------------------------------------- models

const modelRes = new Map<string, Resource<Model[]>>();
// Any connection's models changed: for views that read several at once (the picker's search).
let modelsVersion = 0;
const modelSubs = new Set<() => void>();
const bump = () => {
  modelsVersion++;
  modelSubs.forEach((f) => f());
};

function modelsFor(id: string): Resource<Model[]> {
  let r = modelRes.get(id);
  if (!r) {
    r =
      id === SHARED_OPENROUTER
        ? resource(async () => {
            const live = await liveModels();
            const ids = new Set(RECOMMENDED.map((m) => m.id));
            return [...RECOMMENDED.map((m) => ({ ...unknownModel(m.id), label: m.label })), ...live.filter((m) => !ids.has(m.id)).map((m) => ({ ...unknownModel(m.id), label: m.label }))];
          }, bump)
        : resource(async () => (await api.connectionModels(id)).models, bump);
    modelRes.set(id, r);
  }
  return r;
}

const EMPTY: Snapshot<Model[]> = { data: null, error: null, loading: false, at: null };
const noop = () => () => {};

/** A connection's models (catalog-merged), loaded when first asked for. Null id: nothing. */
export function useConnectionModels(id: string | null) {
  const r = id ? modelsFor(id) : null;
  const s = useSyncExternalStore(r?.subscribe ?? noop, r?.get ?? (() => EMPTY));
  return { models: s.data, error: s.error, loading: s.loading || (!!r && s.at === null && !s.error) };
}

/** Starts loading a connection's models unless they're loaded or loading. */
export function ensureModels(id: string): void {
  const r = modelsFor(id);
  const s = r.get();
  if (s.at === null && !s.loading && !s.error) void r.refresh();
}

/** What's loaded so far for a connection, without subscribing to it alone. */
export const peekModels = (id: string): Snapshot<Model[]> => modelRes.get(id)?.get() ?? EMPTY;

/** Re-renders whenever any connection's models change (read them with peekModels). */
export const useModelsVersion = () =>
  useSyncExternalStore(
    (fn) => {
      modelSubs.add(fn);
      return () => void modelSubs.delete(fn);
    },
    () => modelsVersion,
  );

// ---------------------------------------------------------------- roles and the catalog

const roleRes = new Map<string, Resource<EffectiveRole[]>>();

function rolesFor(projectId: string | null): Resource<EffectiveRole[]> {
  const key = projectId ?? "";
  let r = roleRes.get(key);
  if (!r) {
    r = resource(async () => (await api.roles(projectId)).roles);
    roleRes.set(key, r);
  }
  return r;
}

export function useRoles(projectId: string | null = null) {
  const r = rolesFor(projectId);
  const s = useResource(r);
  return { roles: s.data, error: s.error, loading: s.loading, refresh: r.refresh, replace: (role: EffectiveRole) => r.set((d) => (d ? d.map((x) => (x.role === role.role ? role : x)) : d)) };
}

/** Every role view refetches (a connection was added or removed: default chains change). */
export const refreshRoles = () => Promise.all([...roleRes.values()].map((r) => r.refresh()));

const catalogRes = resource<Catalog>(() => api.catalog());

export function useCatalog() {
  const s = useResource(catalogRes);
  return { catalog: s.data, error: s.error };
}

// ---------------------------------------------------------------- apps (Marketplace)

export type AppId = "openrouter" | "anthropic" | "openai" | "xai" | "litellm" | "google" | "supabase" | "github" | "agents" | "cloudflare" | "vercel" | "telegram" | "slack" | "terminal";
export type Connection = "on" | "off" | "attention";

/** Which apps are connected, and which need attention. Loaded once per mount; each source fills in as it answers. */
export function useAppConnections(): Partial<Record<AppId, Connection>> {
  const supabase = useStore((s) => s.supabase?.configured);
  const providers = useStore((s) => s.me?.providers);
  const [state, setState] = useState<Partial<Record<AppId, Connection>>>({});
  useEffect(() => {
    let live = true;
    const merge = (p: Partial<Record<AppId, Connection>>) => live && setState((s) => ({ ...s, ...p }));
    const on = (v: boolean | undefined): Connection => (v ? "on" : "off");
    api.openrouterKey().then((s) => merge({ openrouter: !s.last4 ? "off" : s.valid === false ? "attention" : "on" }), () => {});
    api.google().then((s) => merge({ google: on(s.configured) }), () => {});
    api.connectors().then((c) => merge({ telegram: on(c.telegram.configured), slack: on(c.slack.configured) }), () => {});
    api
      .codingSetup()
      .then((c) => merge({ github: on(c.github.installations.length > 0), agents: on(c.runners.length > 0 || !!c.cloudClaude?.signedIn), cloudflare: on(c.cloudflare.connected), vercel: on(c.vercel.connected) }), () => {});
    return () => {
      live = false;
    };
  }, []);
  const direct = (p: "anthropic" | "openai" | "xai" | "litellm"): Connection => (providers?.[p]?.connected ? "on" : "off");
  return { ...state, supabase: supabase ? "on" : "off", anthropic: direct("anthropic"), openai: direct("openai"), xai: direct("xai"), litellm: direct("litellm") };
}
