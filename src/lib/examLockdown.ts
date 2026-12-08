/**
 * Client-side examination lockdown helpers.
 *
 * Browser security makes it impossible for a web page to physically prevent a
 * user from leaving a tab, switching applications, or closing the window. What a
 * page *can* do is:
 *   1. Enter JavaScript-initiated fullscreen automatically at exam start.
 *   2. Capture browser/system shortcuts with the Keyboard Lock API (Chromium).
 *   3. Hide and block the examination content whenever fullscreen is lost or the
 *      document becomes hidden, so answering is impossible outside fullscreen.
 *   4. Report every exit to the server, where leaving fullscreen or hiding the
 *      document terminates the attempt immediately (recorded for the invigilator)
 *      and requires a fresh teacher QR authorization to start a new attempt.
 */

export interface ShortcutLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
}

// Ctrl/Cmd + these keys trigger browser chrome (tabs, print, view-source,
// devtools, find, address bar, reload...) and must not be available mid-exam.
const BLOCKED_MODIFIER_KEYS = new Set([
  'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l',
  'n', 'o', 'p', 'r', 's', 't', 'u', 'v', 'w', 'x', 'delete',
]);

/**
 * Returns true when a keydown event should be cancelled during an examination.
 * Alt-only combinations (Alt+Tab, Alt+F4) are OS-level and cannot be cancelled,
 * so they are deliberately allowed through and handled by blur detection.
 */
export function isBlockedExamShortcut(event: ShortcutLike): boolean {
  if (event.key === 'F11' || event.key === 'F12') return true;
  const withCommandModifier = Boolean(event.ctrlKey || event.metaKey);
  if (!withCommandModifier) return false;
  if (event.altKey) return false;
  return BLOCKED_MODIFIER_KEYS.has(event.key.toLowerCase());
}

export type FullscreenRequestResult = 'entered' | 'unsupported' | 'blocked';

interface KeyboardLockApi {
  lock(keys?: string[]): Promise<void>;
  unlock(): void;
}

function getKeyboardApi(): KeyboardLockApi | null {
  if (typeof navigator === 'undefined') return null;
  const candidate = (navigator as Navigator & { keyboard?: KeyboardLockApi }).keyboard;
  return candidate && typeof candidate.lock === 'function' ? candidate : null;
}

export function isFullscreenSupported(): boolean {
  return (
    typeof document !== 'undefined' &&
    typeof document.documentElement?.requestFullscreen === 'function'
  );
}

export function isFullscreenActive(): boolean {
  return typeof document !== 'undefined' && Boolean(document.fullscreenElement);
}

export function isKeyboardLockSupported(): boolean {
  return getKeyboardApi() !== null;
}

/** Must be called from a user gesture (e.g. a click) to succeed. */
export async function enterExamFullscreen(): Promise<FullscreenRequestResult> {
  if (!isFullscreenSupported()) return 'unsupported';
  if (isFullscreenActive()) return 'entered';
  try {
    await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    return 'entered';
  } catch {
    return 'blocked';
  }
}

export async function exitExamFullscreen(): Promise<void> {
  if (typeof document === 'undefined' || !isFullscreenActive()) return;
  try {
    await document.exitFullscreen();
  } catch {
    // Ignore: the document may already have left fullscreen.
  }
}

/**
 * Captures browser and system shortcuts (Ctrl+T, Ctrl+W, Alt+Tab, Esc, F11...)
 * while JavaScript fullscreen is active. Chromium keeps a 2-second Esc escape
 * hatch, which is intentional and cannot be removed.
 */
export async function lockExamKeyboard(): Promise<boolean> {
  const keyboard = getKeyboardApi();
  if (!keyboard || !isFullscreenActive()) return false;
  try {
    await keyboard.lock();
    return true;
  } catch {
    return false;
  }
}

export function unlockExamKeyboard(): void {
  try {
    getKeyboardApi()?.unlock();
  } catch {
    // Ignore: unlocking is best-effort.
  }
}

/**
 * Blocks copying, pasting, dragging, and the context menu while the exam is
 * active, and cancels browser shortcuts that a page is allowed to cancel.
 * Returns a cleanup function.
 */
export function installExamContentGuards(): () => void {
  if (typeof document === 'undefined') return () => undefined;

  const blockEvent = (event: Event) => {
    event.preventDefault();
  };

  const blockShortcut = (event: KeyboardEvent) => {
    if (isBlockedExamShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  document.addEventListener('contextmenu', blockEvent);
  document.addEventListener('copy', blockEvent);
  document.addEventListener('cut', blockEvent);
  document.addEventListener('paste', blockEvent);
  document.addEventListener('dragstart', blockEvent);
  document.addEventListener('keydown', blockShortcut, true);

  return () => {
    document.removeEventListener('contextmenu', blockEvent);
    document.removeEventListener('copy', blockEvent);
    document.removeEventListener('cut', blockEvent);
    document.removeEventListener('paste', blockEvent);
    document.removeEventListener('dragstart', blockEvent);
    document.removeEventListener('keydown', blockShortcut, true);
  };
}
