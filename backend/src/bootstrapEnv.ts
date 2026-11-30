// Imported first by index.ts, before anything loads promptfoo.
//
// This is a headless server: promptfoo must never try to prompt on a TTY. Without CI set,
// redteam generation blocks on an interactive "work email" prompt (and fails outright
// when there's no terminal).
process.env.CI ??= 'true';
process.env.PROMPTFOO_DISABLE_TELEMETRY ??= '1';
process.env.PROMPTFOO_DISABLE_UPDATE_CHECK ??= '1';

export {};
