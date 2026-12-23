export interface ProcessPluginInitParams {
  protocol: 1;
  openremote: string;
  plugin: {
    id: string;
    name: string;
    version: string | null;
    root: string;
    /** This install's own folder. */
    data: string;
    /** One folder for every install of the plugin on this computer. Several programs may use it at once. Absent in an RMA without `plugin_setup`. */
    shared_data?: string;
    scope: 'global' | 'machine' | 'project_local' | 'project';
  };
  powers: string[];
  settings: Record<string, unknown>;
  platform: 'windows' | 'macos' | 'linux';
}

export interface ToolCallParams {
  name: string;
  arguments: Record<string, unknown>;
  chat: {
    /** Plain text, not always a UUID: a terminal chat's begins with `native-`. */
    id: string;
    workspace: string | null;
    harness?: string | null;
    model?: string | null;
    /** A chat in an App's own terminal (`"terminal_chats": true`). */
    terminal?: true;
  };
}

/** The agent that sent a message, when the user did not. */
export interface TurnOrigin {
  kind: 'agent';
  chat: string;
  title: string;
  report?: boolean;
  note?: boolean;
}

/** All but `message` come only to a plugin whose `contributes.hooks` names `turn_command`, `turn_steer` or `turn_answer`. */
export type TurnKind = 'message' | 'command' | 'steer' | 'answer';

export interface TurnStartParams {
  chat: ToolCallParams['chat'];
  turn: number;
  /** What the user wrote, at most 100,000 characters. */
  text: string;
  /** Set when another agent sent the message rather than the user. */
  origin: TurnOrigin | null;
  /** Absent in an RMA without `turn_kinds`: then it is a `message`. */
  kind?: TurnKind;
  /** False when this App cannot take context with this input: what you return is dropped, so skip the work of finding it. */
  can_add_context?: boolean;
  /** Set for a `command`. `name` is without its slash. */
  command?: { name: string; args: string };
  /** Set for an `answer`. A secret one has no `answers`. */
  question?: { tool: string; items: { question: string; answers: string[]; secret?: boolean }[] };
}

/** Names one event RMA keeps until you answer it. */
export interface EventRef {
  /** The same each time the event is sent. */
  id: string;
  /** When it happened, in milliseconds since 1970. It can arrive much later. */
  at: number;
  /** Counts from 1. */
  attempt: number;
}

export interface TurnPart {
  kind: TurnKind;
  /** Empty for a secret answer. */
  text: string;
  /** What an `answer` replies to. */
  question?: string;
  origin?: TurnOrigin | null;
  secret?: boolean;
}

export interface TurnEndParams {
  chat: ToolCallParams['chat'];
  /** Not unique: a chat that is rewound uses its numbers again. */
  turn: number;
  outcome: 'completed' | 'interrupted' | 'failed';
  /** Set when another agent sent what `user` holds. */
  origin: TurnOrigin | null;
  /** The transcript's words, at most 100,000 characters a side. `user` is empty for a turn the App began by itself. */
  user: string;
  assistant: string;
  /** Absent in an RMA that sends each turn end once. */
  event?: EventRef;
  /** What opened the turn. */
  kind?: 'message' | 'command';
  /** What went to the agent, in order. Only for a plugin that declares `turn_command`, `turn_steer` or `turn_answer`. */
  parts?: TurnPart[];
}

export interface ChatDeletedParams {
  /** Its `workspace` may be gone by now. */
  chat: ToolCallParams['chat'];
  deleted_at: number;
  event: EventRef;
}

export interface ChatRewoundParams {
  chat: ToolCallParams['chat'];
  /** The first turn undone. The next turn takes its number, so drop what you kept for turns from it on whose `event.at` is before this event's. */
  from_turn: number;
  event: EventRef;
}

export interface ShutdownParams {
  /** RMA is exiting, the user turned the plugin off, another version replaces it, or the user removed it. */
  reason: 'exit' | 'disabled' | 'updated' | 'removed';
  /** How long the program has in all, its exit included. */
  grace_ms: number;
  /** The user chose to delete what the plugin kept. RMA deletes the `data` folder itself, and `shared_data` with the last install. */
  delete_data: boolean;
}

/** What the plugin's settings page and its row under Plugins show. */
export interface PluginStatus {
  state: 'needs_setup' | 'working' | 'ready' | 'error' | 'off';
  /** Cut at 80 characters. */
  title: string;
  /** Cut at 300 characters. */
  detail?: string;
  /** 0 to 1. */
  progress?: number;
  /** `url` must be https; `code` is a code to type there. */
  link?: { url: string; label?: string; code?: string };
  /** Ids from `contributes.actions` that belong to this moment. */
  actions?: string[];
}

export type TurnStartResult = string | { context?: string } | null | undefined | void;

export interface SessionStartParams {
  chat: ToolCallParams['chat'];
  /** Why the conversation is new to the plugin. */
  source: 'startup' | 'resume' | 'clear' | 'compact';
}

export interface ToolStartParams {
  chat: ToolCallParams['chat'];
  turn: number;
  /** The App's id for the call, the same at both ends. */
  call: string;
  tool: {
    /** The App's own name for the tool. An MCP tool's has two forms, with `_` for `-` in some Apps, listed under "What differs per App" in docs/process-plugins.md. */
    name: string;
    kind: 'shell' | 'read' | 'search' | 'fetch' | 'edit' | 'mcp' | 'other';
    /** The App's own arguments, with `command`, `path`, `url` or `pattern` under those names when the call has one. */
    input: Record<string, unknown>;
    /** Set for a subagent's call in every App that says so. */
    agent?: { id?: string; type?: string };
  };
}

export interface ToolEndParams extends ToolStartParams {
  /** The result's text, `""` when the App gave none. */
  output: string;
  is_error: boolean;
  /**
   * Whether the App takes other words in the output's place. False for a result with more than text, such as a
   * picture, and for the calls listed under "What differs per App" in docs/process-plugins.md. A `context` still works.
   * Grok takes the pictures off some MCP results first: this is then true, and a replacement drops them.
   */
  can_replace: boolean;
}

export type ToolStartResult = { deny?: string } | null | undefined | void;
export type ToolEndResult = { output?: string; context?: string } | null | undefined | void;

export interface McpContentItem {
  type: 'text' | 'image' | string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

export interface ToolCallResult {
  content: McpContentItem[];
  isError?: boolean;
}

export interface ProcessPluginContext {
  readonly init: ProcessPluginInitParams | null;
  readonly settings: Record<string, unknown>;
  log(level: 'debug' | 'info' | 'warn' | 'error', message: string): void;
  /** Show how the plugin is doing. Each one replaces the last. RMA takes at most 4 a second and keeps the newest. */
  status(status: PluginStatus): void;
  callHost<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T>;
  readonly chats: {
    list(): Promise<{ chats: Record<string, unknown>[] }>;
    read(chat: string): Promise<{ text: string }>;
    start(params: {
      harness: string;
      workspace?: string;
      model?: string;
      effort?: string;
      prompt?: string;
    }): Promise<{ chat: string }>;
    prompt(chat: string, text: string): Promise<{ queued: true }>;
    stop(chat: string): Promise<{ stopped: true }>;
  };
}

export type ToolHandler = (
  args: Record<string, unknown>,
  params: ToolCallParams,
  ctx: ProcessPluginContext,
  /** Aborted when nobody waits for the call any more: the user pressed Stop, or it timed out. */
  signal: AbortSignal,
) => Promise<ToolCallResult | string> | ToolCallResult | string;

export type UiRequestHandler = (
  params: Record<string, unknown>,
  ctx: ProcessPluginContext,
) => Promise<unknown> | unknown;

/** What it returns is a line for the user. Return at once and tell of long work with `ctx.status`. */
export type ActionHandler = (
  ctx: ProcessPluginContext,
) => string | { message?: string } | void | Promise<string | { message?: string } | void>;

export interface ProcessPluginOptions {
  tools?: Record<string, ToolHandler>;
  uiRequests?: Record<string, UiRequestHandler>;
  /** The buttons in `contributes.actions`, by id. They wait for no tool, so a Cancel can stop one. */
  actions?: Record<string, ActionHandler>;
  /** Set it if you tell a repeated `onTurnEnd` by its `event.id`. RMA then sends a turn end again when your program stopped before answering. */
  acceptsRedelivery?: boolean;
  /** The program is about to be stopped. RMA closes stdin once this returns. A crash or a power cut calls nothing, so keep what matters on disk. */
  onShutdown?: (params: ShutdownParams, ctx: ProcessPluginContext) => void | Promise<void>;
  /** Needs `"chat_deleted"` in `contributes.hooks`. A throw, or no answer in 60 seconds, has it sent again, so doing it twice must do no harm. */
  onChatDeleted?: (params: ChatDeletedParams, ctx: ProcessPluginContext) => void | Promise<void>;
  /** Needs `"chat_rewound"` in `contributes.hooks`. Repeated like `onChatDeleted`. */
  onChatRewound?: (params: ChatRewoundParams, ctx: ProcessPluginContext) => void | Promise<void>;
  /** Needs `"turn_start"` in `contributes.hooks`. What it returns is added to the message the App gets. */
  onTurnStart?: (params: TurnStartParams, ctx: ProcessPluginContext) => TurnStartResult | Promise<TurnStartResult>;
  /** Needs `"turn_end"` in `contributes.hooks`. Return once you have stored what you need: RMA then does not send it again. */
  onTurnEnd?: (params: TurnEndParams, ctx: ProcessPluginContext) => void | Promise<void>;
  /** Needs `"session_start"` in `contributes.hooks`. What it returns goes with the next message. Asked again after a compaction. */
  onSessionStart?: (params: SessionStartParams, ctx: ProcessPluginContext) => TurnStartResult | Promise<TurnStartResult>;
  /** Needs `"tool_start"` in `contributes.hooks`. The agent waits for it: 6 seconds at most, then the call runs. */
  onToolStart?: (params: ToolStartParams, ctx: ProcessPluginContext) => ToolStartResult | Promise<ToolStartResult>;
  /** Needs `"tool_end"` in `contributes.hooks`. Not every call has one. The agent waits for it: 6 seconds at most. */
  onToolEnd?: (params: ToolEndParams, ctx: ProcessPluginContext) => ToolEndResult | Promise<ToolEndResult>;
  /** Hooks wait for it, denies included: return quickly and do not await slow work. */
  onInitialize?: (params: ProcessPluginInitParams, ctx: ProcessPluginContext) => void | Promise<void>;
  /** Hooks wait for it, denies included: return quickly and do not await slow work. */
  onSettingsChanged?: (settings: Record<string, unknown>, ctx: ProcessPluginContext) => void | Promise<void>;
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export function textResult(text: string, isError?: boolean): ToolCallResult;
export function jsonResult(value: unknown, isError?: boolean): ToolCallResult;
export function startProcessPlugin(options: ProcessPluginOptions): {
  context: ProcessPluginContext;
  done: Promise<void>;
};

export interface HarnessDriverOptions {
  probe: () => Promise<{ available: boolean; version?: string | null; signed_in?: boolean | null; reason?: string | null }> | { available: boolean; version?: string | null; signed_in?: boolean | null; reason?: string | null };
  catalog?: () => Promise<{ captured_at: number; default?: string | null; models: Record<string, unknown>[] }> | { captured_at: number; default?: string | null; models: Record<string, unknown>[] };
  commands?: (workspace: string) => Promise<{ commands?: Record<string, unknown>[]; agents?: Record<string, unknown>[]; reason?: string }> | { commands?: Record<string, unknown>[]; agents?: Record<string, unknown>[]; reason?: string };
  onSpawn: (cmd: Record<string, unknown>, emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  onPrompt: (cmd: { text: string }, emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  onInterrupt?: (emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  onAnswer?: (cmd: { harness_ref: string; choice: string }, emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  onSettings?: (cmd: { model?: string | null; effort?: string | null; fast?: boolean | null }, emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  onShutdown?: (emit: (event: Record<string, unknown>) => void) => void | Promise<void>;
  argv?: string[];
  input?: NodeJS.ReadableStream;
  output?: NodeJS.WritableStream;
}

export function runHarnessDriver(options: HarnessDriverOptions): Promise<void>;
