if (process.env.SNJ_LOCAL_WORKER_BUILD !== 'true') {
  throw new Error('Default deployment is disabled. Use npm run dev/check locally or the private environment deployment script.');
}
await import('./build-assets.mjs');
