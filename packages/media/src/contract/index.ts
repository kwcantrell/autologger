// The media module's web-safe types (no Drizzle, no Node): what other packages and the web app
// import through @autologger/contract.

/** Where a video compilation is: queued or building (running), ready to play, or failed. */
export type CompilationStatus = 'queued' | 'running' | 'ready' | 'failed';
