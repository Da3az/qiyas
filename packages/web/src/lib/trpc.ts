import { createTRPCClient, httpBatchLink, type TRPCClient } from '@trpc/client';
import type { AppRouter } from '@qiyas/api';

/**
 * The tRPC client.
 *
 * Typed end to end against the server's router with no codegen step, which is
 * the reason tRPC is here: a change to a procedure's input becomes a compile
 * error in this file rather than a runtime surprise in the browser.
 *
 * Only the playground and the run detail page use it. Everything on the eval
 * pages reads the committed evidence files, so the dashboard's numbers are
 * visible with no service running.
 */
// `ImportMetaEnv` is declared with an `any` index signature, so reading a key
// off it directly loses the type. Narrowing the whole object once keeps the
// rest of the file honest.
const env: Record<string, string | undefined> = import.meta.env;
const baseUrl = env['VITE_API_URL'] ?? 'http://127.0.0.1:3001';

// Annotated rather than inferred. The inferred type names internals that live
// in the API package's own `node_modules`, which a declaration emit cannot
// reference portably — the annotation is what keeps the emit self-contained.
export const trpc: TRPCClient<AppRouter> = createTRPCClient<AppRouter>({
  links: [httpBatchLink({ url: `${baseUrl}/trpc` })],
});
