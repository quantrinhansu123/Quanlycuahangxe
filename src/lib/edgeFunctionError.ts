export async function edgeFunctionErrorMessage(error: unknown, fallback: string): Promise<string> {
  const context = (error as { context?: Response } | null)?.context;
  if (context && typeof context.clone === 'function') {
    try {
      const body = await context.clone().json() as { error?: unknown; message?: unknown } | null;
      if (typeof body?.error === 'string' && body.error) return body.error;
      if (typeof body?.message === 'string' && body.message) return body.message;
    } catch {
      // Some gateway responses are not JSON.
    }
    return `${fallback} (HTTP ${context.status})`;
  }
  return error instanceof Error ? error.message : fallback;
}
