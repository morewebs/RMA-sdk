/**
 * Complete TypeScript definitions for `window.openremote`, the frozen API
 * injected into every sandboxed RMA JavaScript plugin and Process plugin UI frame.
 */

export type PluginPower =
  | 'run_programs'
  | 'read_chats'
  | 'agent_tools'
  | 'network'
  | 'microphone'
  | 'speech_to_text'
  | 'text_to_speech';

/** The two kinds of voice model a plugin can be given. */
export type VoiceModelKind = 'speech_to_text' | 'text_to_speech';

export type PluginIconName =
  | 'microphone'
  | 'waveform'
  | 'translate'
  | 'sparkle'
  | 'magicwand'
  | 'notepencil'
  | 'notebook'
  | 'bookopen'
  | 'listchecks'
  | 'chatcircle'
  | 'camera'
  | 'image'
  | 'paperclip'
  | 'globe'
  | 'code'
  | 'terminal'
  | 'robot'
  | 'lightning'
  | 'clock'
  | 'calendar'
  | 'chartbar'
  | 'puzzlepiece';

export interface OpenRemotePluginInfo {
  id: string;
  name: string;
  version: string | null;
  powers: PluginPower[];
}

export interface ComposerClickEvent {
  input: string;
  composer: string;
}

export interface ComposerState {
  state?: 'idle' | 'active' | 'busy';
  label?: string | null;
  title?: string | null;
}

export interface PluginChatSummary {
  id: string;
  title: string | null;
  harness: string;
  model: string | null;
  status: string;
  workspace: string | null;
  updated_at: number;
}

export interface PluginSettingsSnapshot {
  values: Record<string, string | number | boolean | null>;
  secrets: Record<string, 'set' | 'unset'>;
}

export interface OpenRemoteFetchInit {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
  headers?: HeadersInit;
  body?: string | BufferSource | Blob | URLSearchParams | FormData | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Where the page stands. Every number is in CSS pixels. */
export interface PluginLayout {
  /** The phone app, or the web console in a phone's width. */
  readonly phone: boolean;
  /** What the system bars cover of this page. 0 unless it asks for the whole screen with `viewport-fit=cover`. */
  readonly safeArea: { readonly top: number; readonly right: number; readonly bottom: number; readonly left: number };
  /** How much of the page the keyboard covers. 0 unless the page asks for the whole screen. */
  readonly keyboard: number;
  /** Ordinary text: 16 on a phone, 13 on a desktop. */
  readonly textSize: number;
}

export type HapticKind = 'tick' | 'confirm' | 'success' | 'warning';

export interface SheetItem {
  id: string;
  label: string;
  hint?: string;
  icon?: PluginIconName;
  /** Marks a choice; `true` is the current one. */
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
}

export interface OpenRemoteBridge {
  readonly version: 1;
  readonly plugin: OpenRemotePluginInfo | null;
  readonly place: 'background' | 'view' | null;
  readonly view: string | null;

  /** Missing in an RMA from before it, like `onLayout`, `haptic` and `sheet`. */
  readonly layout?: PluginLayout;
  /** Called on each change. Answers a function that stops listening. */
  onLayout?(handler: (layout: PluginLayout) => void): () => void;
  /** A small tap in the hand. Nothing happens where the device has none. */
  haptic?(kind?: HapticKind): Promise<void>;
  /** A list of choices: a sheet on a phone, a menu elsewhere. Answers the chosen `id`, or null. */
  sheet?(options: { title?: string; items: SheetItem[] }): Promise<string | null>;

  readonly composer: {
    onClick(handler: (detail: ComposerClickEvent) => void | Promise<void>): () => void;
    insert(text: string, options?: { composer?: string | null }): Promise<void>;
    attach(
      file: Blob | File | ArrayBuffer | ArrayBufferView,
      options?: { composer?: string | null; name?: string; type?: string },
    ): Promise<void>;
    setState(
      inputId: string,
      state: ComposerState,
      options?: { composer?: string | null },
    ): Promise<void>;
  };

  readonly chats: {
    list(): Promise<{ chats: PluginChatSummary[] }>;
    read(id: string): Promise<{ text: string }>;
    start(options: {
      harness: string;
      text?: string;
      workspace?: string | null;
      model?: string | null;
    }): Promise<{ chat: string }>;
    steer(id: string, text: string): Promise<{ queued: true }>;
    stop(id: string): Promise<{ stopped: true }>;
  };

  fetch(input: string | URL | Request, init?: OpenRemoteFetchInit): Promise<Response>;

  readonly program: {
    request<T = unknown>(name: string, params?: Record<string, unknown>): Promise<T>;
  };

  /** The user's voice models. Missing in an RMA from before `voice_models`. */
  readonly models?: {
    transcribe(options: {
      audio: Blob | File | ArrayBuffer | ArrayBufferView;
      mime?: string;
      language?: string;
      prompt?: string;
    }): Promise<{ text: string; model: string }>;
    speak(options: { text: string; voice?: string }): Promise<{ audio: Blob; mime: string; model: string }>;
    chosen(kind: VoiceModelKind): Promise<{ model: string }>;
  };

  readonly settings: {
    get(): Promise<PluginSettingsSnapshot>;
    onChange(handler: (snapshot: PluginSettingsSnapshot) => void): () => void;
  };

  readonly ui: {
    toast(text: string): Promise<void>;
    openView(viewId?: string | null): Promise<void>;
    openSettings(): Promise<void>;
    connectModels?(kind: VoiceModelKind): Promise<void>;
  };

  readonly files: {
    read(path: string, options?: { as?: 'text' }): Promise<string>;
    read(path: string, options: { as: 'arraybuffer' }): Promise<ArrayBuffer>;
    read(path: string, options: { as: 'blob' }): Promise<Blob>;
    read(path: string, options: { as: 'dataurl' }): Promise<string>;
  };
}

declare global {
  interface Window {
    readonly openremote?: OpenRemoteBridge;
  }
}

/** Return the live `window.openremote` bridge or throw a descriptive error. */
export function getOpenRemote(): OpenRemoteBridge;

/** True when reduced motion is active via RMA's `data-reduce-motion` or OS preference. */
export function prefersReducedMotion(): boolean;

/** Safely build a DOM element with text and attributes (never innerHTML). */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | boolean | null | undefined>,
  ...children: Array<Node | string | number | null | undefined | false>
): HTMLElementTagNameMap[K];

/** Wrap a composer button click handler with automatic busy/idle state transitions and toast errors. */
export function bindComposerAction(
  inputId: string,
  handler: (detail: ComposerClickEvent, api: OpenRemoteBridge) => Promise<void>,
  options?: { busyLabel?: string; busyTitle?: string },
): () => void;
