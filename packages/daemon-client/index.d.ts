export interface OpenRemoteClientOptions {
  baseUrl: string;
  token?: string;
  fetch?: typeof globalThis.fetch;
}

export type RmaClientOptions = OpenRemoteClientOptions;

export interface DiscoverDaemonOptions {
  baseUrl?: string;
  token?: string;
  dataDir?: string;
  env?: Record<string, string | undefined>;
}

export interface DiscoveredDaemon {
  baseUrl: string;
  token: string | null;
  dataDir: string;
}

export interface RequestOptions {
  body?: unknown;
  auth?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface HealthResponse {
  ok: boolean;
}

export interface Session {
  id: string;
  harness: string;
  /** The added App account the chat runs on. Absent for the App's existing sign-in. */
  app_account_id?: string | null;
  status: 'starting' | 'working' | 'waiting' | 'idle' | 'stopped' | 'failed';
  title?: string | null;
  workspace?: string | null;
  model?: string | null;
  effort?: string | null;
  permission_mode?: string | null;
  harness_session_ref?: string | null;
  [key: string]: unknown;
}

export interface CreateChatOptions {
  app?: string;
  harness?: string;
  workspace?: string | null;
  model?: string | null;
  effort?: string | null;
  permissionMode?: string | null;
  permission_mode?: string | null;
  botId?: string | null;
  bot_id?: string | null;
  fast?: boolean;
  requestId?: string;
  request_id?: string;
}

export interface RequestIdOptions {
  requestId?: string;
  request_id?: string;
}

export interface SendChatOptions extends RequestIdOptions {
  mentionedChats?: string[];
  mentioned_chats?: string[];
}

export type StopChatOptions = RequestIdOptions;

export interface ChatSettingsPatch {
  model?: string | null;
  effort?: string | null;
  fast?: boolean;
  permission_mode?: string | null;
}

export interface ForkChatOptions extends RequestIdOptions {
  beforeMessageId?: string;
  before_message_id?: string;
  exclusive?: boolean;
}

export interface TurnSnapshot {
  turn_id: string;
  pre_turn_tree_sha: string;
  post_turn_tree_sha?: string | null;
  created_at?: number;
}

export interface RevertTurnOptions extends RequestIdOptions {
  mode?: 'files_only' | 'files_and_rewind';
  force?: boolean;
}

export interface WakeResponse {
  session_id: string;
  state: 'running' | 'busy' | 'waking' | 'sleeping';
  resume_id?: string | null;
}

export interface RecoveryPreflight {
  status: 'ready' | 'empty' | 'missing' | 'unavailable';
  action: 'retry_resume' | 'fork_fresh';
  truncated_tail?: boolean;
}

export interface StreamChatOptions {
  after?: number;
  signal?: AbortSignal;
}

export interface SseEvent<T = unknown> {
  id: string | null;
  event: string | null;
  rawData: string;
  data: T;
}

export interface MachineView {
  id: string;
  name: string;
  status: string;
  [key: string]: unknown;
}

export interface BotSummary {
  id: string;
  name: string;
  harness_id: string;
  /** The added App account the bot runs on. Absent for the App's existing sign-in. */
  app_account_id?: string | null;
  handle?: string | null;
  memory_mode?: 'openremote' | 'harness_native';
  enabled?: boolean;
  [key: string]: unknown;
}

export interface BotListResponse {
  bots: BotSummary[];
}

export interface BotTemplate {
  id: string;
  name: string;
  description: string;
  category?: string;
  [key: string]: unknown;
}

export interface BotTemplateListResponse {
  templates: BotTemplate[];
}

export interface InstalledPlugin {
  id: string;
  name: string;
  marketplace: string;
  enabled: boolean;
  runtime?: string;
  scope?: string;
  powers?: string[];
  [key: string]: unknown;
}

export interface Receipt {
  request_id: string;
  session_id?: string | null;
  status: 'accepted' | 'completed' | 'failed' | 'unknown';
  result?: unknown;
  error?: string | null;
}

export class OpenRemoteError extends Error {
  readonly status: number;
  readonly method: string;
  readonly path: string;
  readonly code: string | null;
  readonly body: unknown;

  constructor(
    message: string,
    detail: {
      status: number;
      method: string;
      path: string;
      code?: string | null;
      body?: unknown;
    },
  );
}

export const RmaError: typeof OpenRemoteError;

export function discoverDaemon(options?: DiscoverDaemonOptions): Promise<DiscoveredDaemon>;

export function parseSseStream<T = unknown>(
  stream: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array | string>,
  options?: { signal?: AbortSignal },
): AsyncGenerator<SseEvent<T>, void, void>;

export class OpenRemoteClient {
  static connect(
    options?: DiscoverDaemonOptions & { fetch?: typeof globalThis.fetch },
  ): Promise<OpenRemoteClient>;

  readonly chats: {
    list(): Promise<Session[]>;
    create(options: CreateChatOptions): Promise<Session>;
    get(id: string): Promise<Session>;
    delete(id: string): Promise<Record<string, unknown>>;
    send(id: string, text: string, options?: SendChatOptions): Promise<Record<string, unknown>>;
    queue(id: string, text: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    steer(id: string, text: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    interrupt(id: string, options?: RequestIdOptions): Promise<Receipt>;
    stop(id: string, options?: StopChatOptions): Promise<Session>;
    resume(id: string, options?: RequestIdOptions): Promise<Session>;
    setSettings(id: string, settings: ChatSettingsPatch, options?: RequestIdOptions): Promise<Session>;
    rename(id: string, title: string, options?: RequestIdOptions): Promise<Session>;
    fork(id: string, options: ForkChatOptions): Promise<Session>;
    snapshots(id: string): Promise<TurnSnapshot[]>;
    revert(
      id: string,
      turnId: string,
      options?: RevertTurnOptions,
    ): Promise<Record<string, unknown>>;
    wake(id: string): Promise<WakeResponse>;
    recovery(id: string): Promise<RecoveryPreflight>;
    decisions(id: string): Promise<Record<string, unknown>[]>;
    answerDecision(
      decisionId: string,
      choice: string,
      options?: RequestIdOptions,
    ): Promise<Record<string, unknown>>;
    stream<T = unknown>(
      id: string,
      options?: StreamChatOptions,
    ): AsyncGenerator<SseEvent<T>, void, void>;
  };

  readonly harnesses: {
    models(id: string): Promise<Record<string, unknown>[]>;
    refreshCatalog(id: string): Promise<Record<string, unknown>>;
  };

  readonly acp: {
    list(): Promise<{ harnesses: Record<string, unknown>[] }>;
    save(harnesses: Record<string, unknown>[]): Promise<Record<string, unknown>>;
  };

  readonly plugins: {
    list(): Promise<InstalledPlugin[]>;
    stage(source: Record<string, unknown>): Promise<Record<string, unknown>>;
    installStaged(stageId: string, options?: Record<string, unknown>): Promise<InstalledPlugin>;
    cancelStaged(stageId: string): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean, options?: RequestIdOptions): Promise<InstalledPlugin>;
    remove(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    getSettings(id: string): Promise<Record<string, unknown>>;
    saveSettings(id: string, values: Record<string, unknown>): Promise<Record<string, unknown>>;
    request(id: string, name: string, params?: Record<string, unknown>): Promise<unknown>;
    readFile(id: string, relPath: string): Promise<string>;
  };

  readonly marketplaces: {
    list(): Promise<Record<string, unknown>[]>;
    add(spec: Record<string, unknown>): Promise<Record<string, unknown>>;
    catalog(): Promise<Record<string, unknown>>;
    refresh(name: string): Promise<Record<string, unknown>>;
    setEnabled(name: string, enabled: boolean): Promise<Record<string, unknown>>;
    remove(name: string): Promise<Record<string, unknown>>;
  };

  readonly mcpServers: {
    list(): Promise<Record<string, unknown>[]>;
    add(server: Record<string, unknown>): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean): Promise<Record<string, unknown>>;
    setKey(id: string, key: string, value: string): Promise<Record<string, unknown>>;
  };

  readonly automations: {
    list(): Promise<Record<string, unknown>[]>;
    /**
     * Creates or edits a rule. `app_account_id` picks an added App account, null
     * the App's existing sign-in; an edit that leaves it out keeps the rule's.
     */
    create(rule: Record<string, unknown>): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    run(id: string, options?: RequestIdOptions): Promise<Session>;
    triggerWebhook(
      hookId: string,
      key: string,
      payload?: Record<string, unknown>,
    ): Promise<Record<string, unknown>>;
  };

  readonly projects: {
    list(): Promise<Record<string, unknown>[]>;
    create(project: Record<string, unknown>): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
  };

  readonly skills: {
    list(): Promise<Record<string, unknown>[]>;
    toggle(name: string, enabled: boolean): Promise<Record<string, unknown>>;
  };

  readonly modelEndpoints: {
    list(): Promise<Record<string, unknown>[]>;
    create(endpoint: Record<string, unknown>): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean): Promise<Record<string, unknown>>;
    setDefault(spec: Record<string, unknown>): Promise<Record<string, unknown>>;
    models(id: string): Promise<Record<string, unknown>>;
  };

  readonly machines: {
    list(): Promise<MachineView[]>;
    get(id: string): Promise<MachineView>;
    create(machine: Record<string, unknown>): Promise<MachineView>;
    remove(id: string): Promise<Record<string, unknown>>;
  };

  readonly bots: {
    list(options?: { include?: 'full' }): Promise<BotListResponse>;
    templates(): Promise<BotTemplateListResponse>;
    get(id: string): Promise<Record<string, unknown>>;
    create(bot: Record<string, unknown>): Promise<Record<string, unknown>>;
    update(id: string, patch: Record<string, unknown>): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
    getSoul(id: string): Promise<{ content: string }>;
    setSoul(id: string, content: string): Promise<Record<string, unknown>>;
    getMemory(id: string): Promise<{ content: string }>;
    setMemory(id: string, content: string): Promise<Record<string, unknown>>;
    memoryHistory(id: string): Promise<Record<string, unknown>>;
    undoMemory(id: string, snapshotId?: string): Promise<Record<string, unknown>>;
    getAcl(id: string): Promise<Record<string, unknown>>;
    setAcl(id: string, acl: Record<string, unknown>): Promise<Record<string, unknown>>;
    checkAcl(id: string, req: Record<string, unknown>): Promise<Record<string, unknown>>;
    getConnectors(id: string): Promise<Record<string, unknown>>;
    setConnectors(id: string, connectors: Record<string, unknown>): Promise<Record<string, unknown>>;
    checkGuard(id: string, req: Record<string, unknown>): Promise<Record<string, unknown>>;
    activity(id: string, options?: { limit?: number }): Promise<Record<string, unknown>>;
    import(options: Record<string, unknown>): Promise<Record<string, unknown>>;
  };

  readonly pairing: {
    phones(): Promise<Record<string, unknown>>;
    mintCode(): Promise<Record<string, unknown>>;
    mintWorkspaceCode(): Promise<Record<string, unknown>>;
    cancel(): Promise<Record<string, unknown>>;
    revoke(phoneId: string): Promise<Record<string, unknown>>;
  };

  readonly receipts: {
    get(requestId: string): Promise<Receipt>;
  };

  constructor(options: OpenRemoteClientOptions);
  health(): Promise<HealthResponse>;
  openapi(): Promise<Record<string, unknown>>;
  capabilities(): Promise<Record<string, unknown>>;
  request<T = unknown>(method: string, path: string, options?: RequestOptions): Promise<T>;
}

export const RmaClient: typeof OpenRemoteClient;
