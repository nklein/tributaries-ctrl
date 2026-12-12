// Reading errors from component calls without callers needing connect-es.
import { Code, ConnectError } from "@connectrpc/connect";

/** True if a component refused a call because it's at a limit, such as its maximum number of instances. */
export function isResourceExhausted(error: unknown): boolean {
  return error instanceof ConnectError && error.code === Code.ResourceExhausted;
}

/** A component's own message for an error, without the status prefix connect-es adds. */
export function componentMessage(error: unknown): string {
  if (error instanceof ConnectError) return error.rawMessage;
  return error instanceof Error ? error.message : String(error);
}
