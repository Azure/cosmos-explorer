import { stringifyError } from "Common/stringifyError";
import { logConsoleError } from "Utils/NotificationConsoleUtils";

// Shows the full error, including codes, request IDs and the stack, in the notification console.
export const reportError = (context: string, error: unknown): void => {
  const message = error instanceof Error ? error.message : String(error);
  const details = typeof error === "object" && error !== null ? `\n${stringifyError(error)}` : "";
  logConsoleError(`${context}: ${message}${details}`);
};
