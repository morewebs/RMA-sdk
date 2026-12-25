export interface ProcessPluginInitParams {
  protocol: 1;
  openremote: string;
  plugin: {
    id: string;
    name: string;
    version: string | null;
    root: string;
    data: string;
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
    id: string;
    workspace: string | null;
    harness?: string | null;
    model?: string | null;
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

export interface TurnStartParams {
  chat: ToolCallParams['chat'];
  turn: number;
  /** What the user wrote, at most 100,000 characters. */
  text: string;
  /** Set when another agent sent the message rather than the user. */
  origin: TurnOrigin | null;
}

export interface TurnEndParams {
  chat: ToolCallParams['chat'];
  turn: number;
  outcome: 'completed' | 'interrupted' | 'failed';
  /** Set when another agent sent what `user` holds. */
  origin: TurnOrigin | null;
  /** The transcript's words, at most 100,000 characters a side. */
  user: string;
  assistant: string;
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

export interface ProcessPluginOptions {
  tools?: Record<string, ToolHandler>;
  uiRequests?: Record<string, UiRequestHandler>;
  /** Needs `"turn_start"` in `contributes.hooks`. What it returns is added to the message the App gets. */
  onTurnStart?: (params: TurnStartParams, ctx: ProcessPluginContext) => TurnStartResult | Promise<TurnStartResult>;
  /** Needs `"turn_end"` in `contributes.hooks`. */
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
  /** Signs in to the account that `accounts.home_env` names. Write the sign-in page to `output`, never a token. A pasted code is a line of `input`. */
  login?: (io: { input: NodeJS.ReadableStream; output: NodeJS.WritableStream }) => void | Promise<void>;
  /** Who is signed in there. `identity` is always the same word for the same account. */
  status?: () => Promise<{ signed_in: boolean; identity: string | null }> | { signed_in: boolean; identity: string | null };
  /** Removes the login wherever it is kept, and leaves the chats. */
  logout?: () => void | Promise<void>;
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
