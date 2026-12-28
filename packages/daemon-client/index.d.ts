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

export interface Machine {
  id: string;
  name: string;
  platform: string;
  status: string;
  /** True for the computer the service runs on. */
  this_machine: boolean;
  [key: string]: unknown;
}

/** A machine with its Apps and chats, as the grid shows it. */
export interface MachineView {
  machine: Machine;
  harnesses: Record<string, unknown>[];
  sessions: Session[];
  presence: boolean[];
  installable: Record<string, unknown>[];
  install_command?: string;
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

/** A built-in App, as the plugin list names it. */
export interface BuiltinPlugin {
  id: string;
  name: string;
  kind: string;
  available: boolean;
  enabled: boolean;
  version?: string | null;
}

export interface PluginListResponse {
  builtin: BuiltinPlugin[];
  installed: InstalledPlugin[];
  /** Plugins in a project's repository that wait for this machine's review. */
  found: Record<string, unknown>[];
  /** Plugins from your other devices that wait for this machine's review. */
  global_pending: Record<string, unknown>[];
}

export type PluginSource =
  | { kind: 'folder'; path: string }
  | { kind: 'git'; url: string }
  | { kind: 'archive'; location: string }
  | { kind: 'marketplace'; marketplace: string; plugin: string; approve_command?: string }
  | { kind: 'project'; project: string; name: string }
  | { kind: 'account'; id: string };

export interface InstallStagedOptions extends RequestIdOptions {
  scope?: 'global' | 'machine' | 'project_local' | 'project';
  /** The project's id, for the two project scopes. */
  project?: string;
}

export interface SkillListResponse {
  project: string | null;
  skills: Record<string, unknown>[];
  [key: string]: unknown;
}

/** What became of a change, under its request id. */
export interface Receipt<T = unknown> {
  request_id: string;
  session_id?: string | null;
  status: 'accepted' | 'completed' | 'failed' | 'unknown';
  result?: T;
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
    delete(id: string): Promise<null>;
    send(id: string, text: string, options?: SendChatOptions): Promise<Receipt>;
    queue(id: string, text: string, options?: RequestIdOptions): Promise<Receipt<Session>>;
    steer(id: string, text: string, options?: RequestIdOptions): Promise<Receipt>;
    interrupt(id: string, options?: RequestIdOptions): Promise<Receipt>;
    stop(id: string, options?: StopChatOptions): Promise<Session>;
    resume(id: string, options?: RequestIdOptions): Promise<Session>;
    setSettings(id: string, settings: ChatSettingsPatch, options?: RequestIdOptions): Promise<Session>;
    rename(id: string, title: string, options?: RequestIdOptions): Promise<Receipt<Session>>;
    fork(id: string, options: ForkChatOptions): Promise<Session>;
    snapshots(id: string): Promise<{ session_id: string; snapshots: TurnSnapshot[] }>;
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
    refreshCatalog(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
  };

  readonly acp: {
    list(): Promise<{ harnesses: Record<string, unknown>[] }>;
    save(harnesses: Record<string, unknown>[]): Promise<Record<string, unknown>>;
  };

  readonly plugins: {
    list(): Promise<PluginListResponse>;
    stage(
      source: PluginSource | { request_id?: string; source: PluginSource },
      options?: RequestIdOptions,
    ): Promise<Receipt<{ stage_id: string; manifest: Record<string, unknown>; [key: string]: unknown }>>;
    installStaged(
      stageId: string,
      options?: InstallStagedOptions,
    ): Promise<Receipt<InstalledPlugin>>;
    cancelStaged(stageId: string, options?: RequestIdOptions): Promise<Receipt>;
    setEnabled(
      id: string,
      enabled: boolean,
      options?: RequestIdOptions,
    ): Promise<Receipt<InstalledPlugin>>;
    remove(id: string, options?: RequestIdOptions): Promise<Receipt<{ removed: string }>>;
    getSettings(id: string): Promise<Record<string, unknown>>;
    /** `settings` is `{ values: { key: value } }`. A null puts a value back to its default. */
    saveSettings(
      id: string,
      settings: { values: Record<string, unknown> },
    ): Promise<Record<string, unknown>>;
    request(id: string, name: string, params?: Record<string, unknown>): Promise<unknown>;
    readFile(id: string, relPath: string): Promise<string>;
  };

  readonly marketplaces: {
    list(): Promise<Record<string, unknown>[]>;
    add(spec: { source: string } & RequestIdOptions, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    catalog(): Promise<Record<string, unknown>>;
    refresh(name: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    setEnabled(
      name: string,
      enabled: boolean,
      options?: RequestIdOptions,
    ): Promise<Record<string, unknown>>;
    remove(name: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
  };

  readonly mcpServers: {
    list(): Promise<Record<string, unknown>[]>;
    add(server: Record<string, unknown>, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    remove(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    /** Says that the server's key is in place where the server itself reads it. RMA stores no key. */
    acknowledgeKey(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    /** @deprecated The daemon does not store the key. Use `acknowledgeKey`. */
    setKey(
      id: string,
      key: string,
      value: string,
      options?: RequestIdOptions,
    ): Promise<Record<string, unknown>>;
  };

  readonly automations: {
    list(): Promise<Record<string, unknown>[]>;
    /**
     * Creates or edits a rule. `app_account_id` picks an added App account, null
     * the App's existing sign-in; an edit that leaves it out keeps the rule's.
     */
    create(rule: Record<string, unknown>, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    remove(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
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
    create(project: Record<string, unknown>, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    remove(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
  };

  readonly skills: {
    list(): Promise<SkillListResponse>;
    /** `id` is the skill's id, as `list` gives it. */
    toggle(id: string, enabled: boolean, options?: { project?: string }): Promise<Record<string, unknown>>;
  };

  readonly modelEndpoints: {
    list(): Promise<Record<string, unknown>[]>;
    create(endpoint: Record<string, unknown>, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    remove(id: string): Promise<Record<string, unknown>>;
    setEnabled(id: string, enabled: boolean, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    setDefault(spec: Record<string, unknown>, options?: RequestIdOptions): Promise<Record<string, unknown>>;
    models(id: string): Promise<Record<string, unknown>>;
  };

  readonly machines: {
    list(): Promise<MachineView[]>;
    get(id: string): Promise<MachineView>;
    create(machine: Record<string, unknown>, options?: RequestIdOptions): Promise<Machine>;
    remove(id: string, options?: RequestIdOptions): Promise<Record<string, unknown>>;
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
