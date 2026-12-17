/** Tiny bridge so non-React code (state/security.js) can ask the mounted <PinPrompt /> to show itself. */
let handler = null;

export function registerPrompt(fn) {
  handler = fn;
  return () => { if (handler === fn) handler = null; };
}

/** Resolves a token (confirm) or true/false (setup/change/reset). With no prompt mounted it resolves null/false. */
export function requestPrompt(request) {
  return new Promise((resolve) => {
    if (!handler) { resolve(request.kind === 'confirm' ? null : false); return; }
    handler(request, resolve);
  });
}
